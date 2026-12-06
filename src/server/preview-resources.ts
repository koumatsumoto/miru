import { isRasterMime, type Resource } from "../shared/viewer-api.js";
import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { MAX_BYTES, mediaType, readRegular } from "./file/read.js";
import { inside, UserError, type Workspace } from "./workspace.js";
export async function localResource(
  workspace: Workspace,
  id: unknown,
  reference: unknown,
  signal?: AbortSignal,
): Promise<Resource> {
  signal?.throwIfAborted();
  if (
    typeof reference !== "string" ||
    reference.length > 4096 ||
    [...reference].some((char) => char.charCodeAt(0) < 32 || char === "\\")
  )
    throw new UserError("無効なローカル資源です。");
  if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/iu.test(reference))
    throw new UserError("相対パスのローカル資源だけを表示できます。");
  let relative: string;
  try {
    const suffix = reference.search(/[?#]/u);
    relative = decodeURIComponent(suffix < 0 ? reference : reference.slice(0, suffix));
  } catch {
    throw new UserError("無効な資源パスです。");
  }
  if (
    [...relative].some((char) => char.charCodeAt(0) < 32 || char === "\\" || char === ":") ||
    path.isAbsolute(relative)
  )
    throw new UserError("無効な資源パスです。");
  const base = await workspace.resolve(id);
  if (mediaType(base) !== "text/markdown" || !(await lstat(base)).isFile())
    throw new UserError("ローカル資源は通常の Markdown ファイルからだけ読み込めます。");
  const candidate = path.resolve(path.dirname(base), relative);
  if (!workspace.root || !inside(workspace.root, candidate))
    throw new UserError("資源が表示範囲外です。");
  const actual = await realpath(candidate);
  if (!inside(workspace.root, actual)) throw new UserError("資源のリンク先が表示範囲外です。");
  const mime = mediaType(actual);
  if (!isRasterMime(mime)) throw new UserError("この種類の資源はプレビューに読み込めません。");
  const bytes = await readRegular(actual, workspace.root, MAX_BYTES, false, signal);
  signal?.throwIfAborted();
  return { mime, data: bytes.toString("base64") };
}
