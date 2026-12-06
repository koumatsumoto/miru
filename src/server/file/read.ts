import { missingPathComponent, nodeErrorCode } from "../node-errors.js";
import {
  isRasterMime,
  type Content,
  type ExternalKind,
  type SelectedFile,
} from "../../shared/viewer-api.js";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import { isUtf8 } from "node:buffer";
import { readFilePrefix } from "../bounded-read.js";
import { inside, UserError, type Workspace } from "../workspace.js";

export const MAX_BYTES = 2 * 1024 * 1024;
export const mediaType = (target: string): string =>
  ({
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".css": "text/css",
    ".html": "text/html",
    ".htm": "text/html",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".mdown": "text/markdown",
  })[path.extname(target).toLowerCase()] ?? "text/plain";

/** PDF and raster files have no source text, regardless of the bytes they contain. */
export function isBinaryMediaPath(target: string): boolean {
  const mime = mediaType(target);
  return mime === "application/pdf" || isRasterMime(mime);
}

export function externalKind(target: string): ExternalKind | null {
  const mime = mediaType(target);
  return mime === "application/pdf" ? "pdf" : mime === "text/html" ? "html" : null;
}

type Selection =
  | { file: SelectedFile }
  | { inaccessible: true; id: string }
  | { missing: string; id: string; name: string; path: string };
export async function inspectSelection(
  workspace: Workspace,
  id?: string | null,
): Promise<Selection | null> {
  if (!id) return null;
  try {
    const target = await workspace.resolveGitFile(id);
    const entryPath = workspace.entryPath(id);
    const selection = { id, name: path.basename(entryPath), path: entryPath };
    try {
      if (!(await lstat(target)).isFile()) return null;
      return { file: { ...selection, externalKind: externalKind(target) } };
    } catch (error) {
      if (missingPathComponent(error)) return { ...selection, missing: target };
      throw error;
    }
  } catch (error) {
    // The ID is authenticated against this root before filesystem access. Keep only the ID while
    // permissions prevent inspection, not a path, readable file, or Git deletion.
    const code = nodeErrorCode(error);
    if (code === "EACCES" || code === "EPERM") return { inaccessible: true, id };
    // Malformed, stale, or escaping selections do not prevent the rest of the tab from opening.
    return null;
  }
}

export class FileReadLimitExceeded extends UserError {}

export async function readRegular(
  target: string,
  limit = MAX_BYTES,
  root?: string,
  exactPath = false,
  signal?: AbortSignal,
  budget?: { allowance: number; onRead: (bytes: number) => void },
): Promise<Buffer> {
  signal?.throwIfAborted();
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    signal?.throwIfAborted();
    if (!info.isFile()) throw new UserError("通常のファイルではありません。");
    const changed = () => new UserError("ファイルが変わりました。更新して再度選んでください。");
    const changedIfMissing = (error: unknown): never => {
      if (missingPathComponent(error)) throw changed();
      throw error;
    };
    async function verifyName() {
      const current = await lstat(target).catch(changedIfMissing);
      if (current.ino !== info.ino || current.dev !== info.dev) throw changed();
      return current;
    }
    if (root) {
      const actual = await realpath(
        process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : target,
      ).catch(changedIfMissing);
      // A save or folder move can keep the opened inode alive at another path.
      await verifyName();
      if (!inside(root, actual) || (exactPath && path.relative(target, actual) !== ""))
        throw new UserError("ファイルが表示範囲外です。");
    }
    if (info.size > limit)
      throw new FileReadLimitExceeded(
        `大きすぎるため表示できません（上限 ${Math.round(limit / 1024 / 1024)} MiB）。`,
      );
    const capacity = budget ? Math.min(limit + 1, budget.allowance) : limit + 1;
    const bytes = await readFilePrefix(handle, capacity, info.size, {
      signal,
      onRead: budget?.onRead,
    });
    // A batch that has exactly enough bytes left cannot spend an extra byte probing EOF.
    // In that case recheck size on this same open file, not its potentially changed path.
    const oversized =
      bytes.length > limit ||
      (capacity === limit && bytes.length === limit && (await handle.stat()).size > limit);
    // An atomic replacement is never the version associated with the open handle.
    const current = root ? await verifyName() : undefined;
    const exceeds = () =>
      new FileReadLimitExceeded("読み込み中にファイルが上限サイズを超えました。");
    if (oversized || (current && current.size > limit)) throw exceeds();
    if (current && (current.size !== info.size || current.mtimeMs !== info.mtimeMs)) {
      // A larger save is not necessarily an append. Take one fresh bounded snapshot
      // so even a short-read prefix is from the new version. Never exceed a batch reservation.
      if (current.size <= info.size || (budget && bytes.length + current.size > budget.allowance))
        throw changed();
      const fresh = await readFilePrefix(handle, current.size, current.size, {
        signal,
        onRead: budget?.onRead,
      });
      const after = await verifyName();
      if (after.size > limit) throw exceeds();
      if (
        fresh.length !== current.size ||
        after.size !== current.size ||
        after.mtimeMs !== current.mtimeMs
      )
        throw changed();
      return fresh;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}
export function isTextContent(bytes: Buffer): boolean {
  return !bytes.includes(0) && isUtf8(bytes);
}

export async function readContent(
  target: string,
  root?: string,
  signal?: AbortSignal,
): Promise<Content> {
  signal?.throwIfAborted();
  const mime = mediaType(target);
  if (mime === "application/pdf") {
    const [info, actual] = await Promise.all([lstat(target), realpath(target)]);
    if (!info.isFile() || path.relative(target, actual) !== "" || (root && !inside(root, actual)))
      throw new UserError("通常のファイルを選んでください。");
    return { mime, binary: true, text: "", data: "" };
  }
  const bytes = await readRegular(target, MAX_BYTES, root, false, signal);
  signal?.throwIfAborted();
  const raster = isRasterMime(mime);
  const image = raster || mime === "image/svg+xml";
  const binary = !raster && !isTextContent(bytes);
  return {
    mime,
    binary,
    text: binary || image ? "" : bytes.toString("utf8"),
    data: image && !binary ? bytes.toString("base64") : "",
  };
}
