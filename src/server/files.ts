import { missingPath, nodeErrorCode } from "./node-errors.js";
import {
  hasTwoSearchCharacters,
  isRasterMime,
  type Content,
  type Entry,
  type ExternalKind,
  type HeaderSearch,
  type SelectedFile,
} from "../shared/viewer-api.js";
import { dependencyFolderKind } from "../shared/dependency-folders.js";
import { directoryName, openDirectory } from "./directory-names.js";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import { isUtf8 } from "node:buffer";
import { readFilePrefix } from "./bounded-read.js";
import { foldSearchText } from "../shared/search-case.js";
import { inside, UserError, type Workspace } from "./workspace.js";
import type { GitChange } from "./git.js";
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
      if (missingPath(error) || nodeErrorCode(error) === "ENOTDIR")
        return { ...selection, missing: target };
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
      if (missingPath(error) || nodeErrorCode(error) === "ENOTDIR") throw changed();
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
      position: "current",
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
export const isGitDeletion = (change: GitChange) =>
  change.indexStatus === "D" || change.worktreeStatus === "D";

export function* changedChildren(folder: string, changes: readonly GitChange[]) {
  // Both inputs are canonical absolute paths (realpath folder, path.resolve Git change).
  // A cheap negative avoids native relative-path work for every unrelated expanded sibling.
  const folded = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const prefix = folded(folder.endsWith(path.sep) ? folder : folder + path.sep);
  for (const change of changes) {
    if (!folded(change.path).startsWith(prefix) || !inside(folder, change.path)) continue;
    const relative = path.relative(folder, change.path);
    if (!relative) continue;
    const separator = relative.indexOf(path.sep);
    yield {
      name: separator === -1 ? relative : relative.slice(0, separator),
      directory: separator !== -1,
      removed: isGitDeletion(change),
    };
  }
}

export type DirectoryEntry = Omit<Entry, "id" | "path">;

export async function listDirectory(
  workspace: Workspace,
  target: string,
  changes: readonly GitChange[],
  allowMissing = false,
  signal?: AbortSignal,
): Promise<DirectoryEntry[]> {
  const entries = new Map<string, DirectoryEntry>();
  const key = (name: string) => (process.platform === "win32" ? name.toLowerCase() : name);
  let skipped = 0;
  function checkLimit() {
    if (entries.size + skipped > 10_000)
      throw new UserError(
        "1万件を超えるフォルダは表示できません。小さなフォルダを指定してください。",
      );
  }
  function addEntry(entry: DirectoryEntry) {
    entries.set(key(entry.name), entry);
    checkLimit();
  }
  let missingDirectory = false;
  const changed = () => new UserError("フォルダが変わりました。ページを再読み込みしてください。");
  let openedDirectory: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    signal?.throwIfAborted();
    openedDirectory = await lstat(target);
    if (!openedDirectory.isDirectory()) throw changed();
    for await (const entry of await openDirectory(target)) {
      signal?.throwIfAborted();
      const name = directoryName(entry.name);
      if (name === null) {
        skipped++;
        checkLimit();
        continue;
      }
      const item = {
        name,
        directory: entry.isDirectory(),
        deleted: false,
        symlink: entry.isSymbolicLink(),
        externalKind: entry.isFile() ? externalKind(name) : null,
        changed: false,
      };
      addEntry(item);
      if (entry.isSymbolicLink() && workspace.root) {
        try {
          const actual = await realpath(path.join(target, name));
          if (inside(workspace.root, actual)) {
            const info = await lstat(actual);
            item.directory = info.isDirectory();
            item.externalKind = info.isFile() ? externalKind(actual) : null;
          }
        } catch {
          /* Broken links remain visible but cannot be followed. */
        }
      }
    }
    signal?.throwIfAborted();
    // The open iterator can still enumerate a folder after it was moved.
    // Do not issue child IDs under a pathname that now denotes another folder.
    const current = await lstat(target);
    if (
      !current.isDirectory() ||
      current.dev !== openedDirectory.dev ||
      current.ino !== openedDirectory.ino
    )
      throw changed();
  } catch (error) {
    if (openedDirectory && (missingPath(error) || nodeErrorCode(error) === "ENOTDIR"))
      throw changed();
    if (!allowMissing || !missingPath(error)) throw error;
    missingDirectory = true;
  }
  signal?.throwIfAborted();
  for (const { name, directory, removed } of changedChildren(target, changes)) {
    const child = key(name);
    const item = entries.get(child);
    if (item) {
      item.changed = true;
      // A staged file/directory replacement can leave both the name and its children deleted.
      // Keep those children reachable, but never change the kind of a live filesystem entry.
      if (item.deleted && removed && directory) item.directory = true;
    } else if (removed)
      addEntry({
        name,
        directory,
        deleted: true,
        symlink: false,
        externalKind: null,
        changed: true,
      });
  }
  if (missingDirectory && !entries.size)
    throw new UserError("このフォルダは見つかりません。ページを再読み込みしてください。");
  return [...entries.values()];
}
export async function searchInRoot(
  workspace: Workspace,
  query: string,
  signal?: AbortSignal,
): Promise<HeaderSearch> {
  const root = workspace.root;
  if (!root) throw new UserError("先にフォルダを開いてください。");
  const value = query.trim();
  if (!hasTwoSearchCharacters(value)) return { results: [], truncated: false };
  if (value.length > 256) throw new UserError("検索文字列が長すぎます。");
  const needle = foldSearchText(value);
  const portableNeedle = needle.replaceAll("\\", "/");
  const pending = [{ directory: root, prefix: "" }];
  const results: HeaderSearch["results"] = [];
  const deadline = performance.now() + 1800;
  let visited = 0;
  let interrupted = false;
  const budgetReached = () =>
    signal?.aborted || performance.now() >= deadline || visited >= 30000 || results.length >= 100;
  while (pending.length && !budgetReached()) {
    const { directory, prefix } = pending.shift()!;
    try {
      // A directory discovered on an earlier iteration may have since become a symlink.
      if (path.relative(directory, await realpath(directory)) !== "") continue;
      if (budgetReached()) {
        interrupted = true;
        break;
      }
      for await (const entry of await openDirectory(directory)) {
        // Opening the folder or awaiting its next entry can consume the remaining time.
        if (budgetReached()) {
          interrupted = true;
          break;
        }
        visited++;
        const isDirectory = entry.isDirectory();
        const name = directoryName(entry.name);
        const searchable = !entry.isSymbolicLink() && (isDirectory || entry.isFile());
        if (searchable && name === null) interrupted = true;
        else if (searchable && name !== null && name !== ".git") {
          // The queued prefix is already relative to the search root. Unmatched
          // files never need an absolute path or a second path normalization.
          const relative = prefix + name;
          const folded = foldSearchText(relative);
          const value = path.sep === "/" ? folded : folded.replaceAll(path.sep, "/");
          const matches =
            value.includes(needle) || (portableNeedle !== needle && value.includes(portableNeedle));
          if (isDirectory || matches) {
            const target = path.join(directory, name);
            if (matches) {
              results.push({
                id: workspace.searchId(root, target),
                name,
                displayPath: relative,
                directory: isDirectory,
              });
            }
            if (isDirectory && !dependencyFolderKind(target))
              pending.push({ directory: target, prefix: relative + path.sep });
          }
        }
        if (budgetReached()) {
          interrupted = true;
          break;
        }
      }
    } catch (error) {
      // A vanished child no longer has results; a folder we could not inspect might.
      if (directory === root || (!missingPath(error) && nodeErrorCode(error) !== "ENOTDIR"))
        interrupted = true;
    }
  }
  return {
    results,
    truncated:
      Boolean(signal?.aborted) ||
      interrupted ||
      pending.length > 0 ||
      results.length >= 100 ||
      visited >= 30000,
  };
}
export async function openSearchResult(workspace: Workspace, id: unknown, textLine = false) {
  const root = workspace.root;
  if (!root) throw new UserError("先にフォルダを開いてください。");
  const candidate = workspace.searchPath(root, id);
  const changed = () => new UserError("検索結果のパスが変わりました。もう一度検索してください。");
  try {
    const actual = await realpath(candidate);
    const entry = await lstat(candidate);
    if (
      path.relative(candidate, actual) !== "" ||
      entry.isSymbolicLink() ||
      (textLine && !entry.isFile())
    )
      throw changed();
    await workspace.open(actual, root);
  } catch (error) {
    const code = nodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") throw changed();
    throw error;
  }
}
