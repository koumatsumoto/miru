import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { dependencyFolderKind } from "../../shared/dependency-folders.js";
import { foldSearchText } from "../../shared/search-case.js";
import { hasTwoSearchCharacters, type HeaderSearch } from "../../shared/viewer-api.js";
import { directoryName, openDirectory } from "../directory-names.js";
import { missingPathComponent } from "../node-errors.js";
import { UserError, type Workspace } from "../workspace.js";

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
      if (directory === root || !missingPathComponent(error)) interrupted = true;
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
    if (missingPathComponent(error)) throw changed();
    throw error;
  }
}
