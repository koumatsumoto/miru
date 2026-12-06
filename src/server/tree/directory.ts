import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { Entry } from "../../shared/viewer-api.js";
import { directoryName, openDirectory } from "../directory-names.js";
import { externalKind } from "../file/read.js";
import { isGitDeletion, type GitChange } from "../git/worktree.js";
import { missingPath, nodeErrorCode } from "../node-errors.js";
import { inside, UserError, type Workspace } from "../workspace.js";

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
    if (nodeErrorCode(error) === "ENOTDIR") throw changed();
    if (!missingPath(error)) throw error;
    if (!allowMissing || openedDirectory) throw changed();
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
