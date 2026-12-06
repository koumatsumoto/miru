import { compareTreeNames } from "../../shared/tree-order.js";
import { missingPath, nodeErrorCode } from "../node-errors.js";
import { directoryName, openDirectory } from "../directory-names.js";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToIo } from "node:timers/promises";
import { detectRepository, ignoredNames, isGitDeletion, type GitChange } from "../git/worktree.js";
import { externalKind } from "../file/read.js";
import { dependencyFolderKind } from "../../shared/dependency-folders.js";
import type { ExternalKind } from "../../shared/viewer-api.js";
import { foldSearchText } from "../../shared/search-case.js";
import { inside, UserError, type Workspace } from "../workspace.js";

interface SearchOptions {
  repo: string | null;
  changes: readonly GitChange[];
  excludeGit?: boolean;
  excludeIgnored: boolean;
  changedOnly: boolean;
}

interface SearchEntry {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  directory: false;
  deleted: boolean;
  symlink: false;
  changed: boolean;
  externalKind: ExternalKind | null;
}

interface Folder {
  target: string;
  prefix: string;
  repo: string | null;
}

const entryLimit = 30_000;
const resultLimit = 150;
const searchTime = 1800;
const changesPerTurn = 512;
const pathKey = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
const slash = (value: string) => value.split(path.sep).join("/");
const samePath = (a: string, b: string) => path.relative(a, b) === "";

async function checkChange(
  root: string,
  change: GitChange,
  signal?: AbortSignal,
): Promise<"file" | "deleted" | "unavailable" | null> {
  try {
    if ((await lstat(change.path)).isFile() && samePath(change.path, await realpath(change.path)))
      return "file";
  } catch (error) {
    let blockedByFile = nodeErrorCode(error) === "ENOTDIR";
    if (!missingPath(error) && !blockedByFile) return "unavailable";
    if (!isGitDeletion(change)) return null;
    // Deleted paths may have several missing ancestors, but never issue an ID
    // for a path under a replaced or broken link.
    for (
      let parent = path.dirname(change.path);
      inside(root, parent);
      parent = path.dirname(parent)
    ) {
      signal?.throwIfAborted();
      try {
        const info = await lstat(parent);
        // A tracked child can be deleted because a regular file replaced its directory.
        // If that blocker has since become a directory, don't project a stale deletion.
        const validAncestor = info.isFile() || (!blockedByFile && info.isDirectory());
        return validAncestor && samePath(parent, await realpath(parent)) ? "deleted" : null;
      } catch (parentError) {
        if (nodeErrorCode(parentError) === "ENOTDIR") blockedByFile = true;
        else if (!missingPath(parentError)) return "unavailable";
        if (samePath(parent, root)) return null;
      }
    }
  }
  return null;
}

export function parseTreeQuery(value: unknown) {
  if (typeof value !== "string") throw new UserError("絞り込みの指定が不正です。");
  const trimmed = value.trim();
  if (trimmed.length > 256) throw new UserError("検索文字列が長すぎます。");
  const needle = foldSearchText(trimmed);
  return { needle, portableNeedle: needle.replaceAll("\\", "/") };
}

export async function searchTree(
  workspace: Workspace,
  { needle, portableNeedle }: ReturnType<typeof parseTreeQuery>,
  options: SearchOptions,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const entries: SearchEntry[] = [];
  if (!needle) return { entries, truncated: false };
  const root = workspace.root;
  if (!root) throw new UserError("先にフォルダを開いてください。");
  const format = (target: string) => slash(path.relative(root, target));
  const matches = (displayPath: string) => {
    const folded = foldSearchText(displayPath);
    return (
      folded.includes(needle) || (portableNeedle !== needle && folded.includes(portableNeedle))
    );
  };
  function insideDependency(target: string) {
    for (
      let folder = path.dirname(target);
      !samePath(folder, root!);
      folder = path.dirname(folder)
    ) {
      if (dependencyFolderKind(folder)) return true;
    }
    return false;
  }
  const changes = new Set<string>();
  const changedParents = new Set<string>();
  const seen = new Set<string>();
  const deadline = performance.now() + searchTime;
  // The same walk budget also applies while Git is checking nested repositories and ignore rules.
  const gitDeadline =
    options.excludeIgnored && options.repo && !options.changedOnly
      ? AbortSignal.timeout(searchTime)
      : undefined;
  const gitSignal =
    gitDeadline && signal ? AbortSignal.any([gitDeadline, signal]) : (gitDeadline ?? signal);
  let visited = 0;
  let truncated = false;
  function stopAtLimit(entryLimitReached = false) {
    signal?.throwIfAborted();
    if (
      entryLimitReached ||
      gitDeadline?.aborted ||
      performance.now() >= deadline ||
      entries.length >= resultLimit
    ) {
      truncated = true;
      return true;
    }
    return false;
  }
  function add(target: string, displayPath: string, deleted: boolean) {
    if (seen.has(target)) return;
    if (entries.length >= resultLimit) {
      truncated = true;
      return;
    }
    seen.add(target);
    entries.push({
      id: workspace.id(target),
      name: path.basename(target),
      path: target,
      displayPath,
      directory: false,
      deleted,
      symlink: false,
      changed: changes.has(pathKey(target)),
      externalKind: deleted ? null : externalKind(target),
    });
  }

  // Git status already provides the changed-only candidate paths. In the
  // ordinary mode it supplements the on-disk scan only for removed files.
  for (const [index, change] of options.changes.entries()) {
    // Nonmatching status entries require no filesystem I/O. Let other requests
    // and HTTP disconnects run during a large in-memory inventory as well.
    if (index > 0 && index % changesPerTurn === 0) await yieldToIo();
    if (stopAtLimit(index >= entryLimit)) break;
    if (!inside(root, change.path) || samePath(root, change.path)) continue;
    const gitPath = options.excludeGit ? format(change.path) : undefined;
    if (gitPath?.split("/").includes(".git")) continue;
    const key = pathKey(change.path);
    changes.add(key);
    if (!options.changedOnly && options.excludeIgnored) {
      // Keep a folder with changed descendants even if a rule now ignores it.
      changedParents.add(key);
      for (
        let parent = path.dirname(change.path);
        !samePath(parent, root);
        parent = path.dirname(parent)
      ) {
        const parentKey = pathKey(parent);
        if (changedParents.has(parentKey)) break;
        changedParents.add(parentKey);
      }
    }
    // The ordinary walk matches live names on disk; only missing Git entries supplement it.
    if (!options.changedOnly && !isGitDeletion(change)) continue;
    const displayPath = gitPath ?? format(change.path);
    if (!matches(displayPath) || (!options.changedOnly && insideDependency(change.path))) continue;
    const kind = await checkChange(root, change, signal);
    if (stopAtLimit()) break;
    if (kind === "unavailable") truncated = true;
    else if (kind === "deleted" || (options.changedOnly && kind === "file"))
      add(change.path, displayPath, kind === "deleted");
  }

  const repo = options.excludeIgnored && options.repo ? path.resolve(options.repo) : null;
  const queue: Folder[] = [{ target: root, prefix: "", repo }];
  // Group checks across nearby folders to avoid a Git process per folder or
  // per file. Prune an ignored directory before traversing its children.
  for (let cursor = 0; !options.changedOnly && cursor < queue.length;) {
    if (stopAtLimit(visited >= entryLimit)) break;
    const folders = queue.slice(cursor, cursor + 48);
    const groups = new Map<
      string,
      { repo: string; candidates: Map<string, () => void>; directories: Set<string> }
    >();
    for (const folder of folders) {
      if (stopAtLimit(visited >= entryLimit)) break;
      cursor++;
      let { repo: owner } = folder;
      try {
        // Do not follow a symlink, even if the directory changed after it was
        // queued or if a link points elsewhere within this same scope.
        if (!samePath(folder.target, await realpath(folder.target))) continue;
        if (stopAtLimit()) break;
        if (
          owner &&
          !samePath(owner, folder.target) &&
          !path.relative(owner, folder.target).split(path.sep).includes(".git")
        ) {
          const metadata = await lstat(path.join(folder.target, ".git")).catch(() => null);
          if (metadata?.isDirectory() || metadata?.isFile()) {
            if (stopAtLimit()) break;
            const detected = await detectRepository(folder.target, gitSignal);
            if (detected && samePath(folder.target, detected)) owner = path.resolve(detected);
          }
          if (stopAtLimit()) break;
        }
        for await (const dirent of await openDirectory(folder.target)) {
          if (stopAtLimit(++visited > entryLimit)) break;
          const directory = dirent.isDirectory();
          if (!directory && !dirent.isFile()) continue;
          const name = directoryName(dirent.name);
          if (name === null) {
            truncated = true;
            continue;
          }
          if (options.excludeGit && name === ".git") continue;
          // Form absolute paths only for folders and matching files.
          const displayPath = folder.prefix + name;
          if (!directory && !matches(displayPath)) continue;
          const target = path.join(folder.target, name);
          if (directory && dependencyFolderKind(target)) continue;
          const include = () => {
            if (directory) queue.push({ target, prefix: displayPath + "/", repo: owner });
            else add(target, displayPath, false);
          };
          if (!owner || (directory ? changedParents : changes).has(pathKey(target))) {
            include();
            continue;
          }
          const relative = slash(path.relative(owner, target));
          // The shared helper's literal index fallback expects immediate
          // names; wildcard/pathspec filenames are checked from their parent.
          const literal = /[?*[\\]/u.test(relative);
          const base = literal ? folder.target : owner;
          const candidate = literal ? name : relative;
          let group = groups.get(base);
          if (!group) {
            group = { repo: owner, candidates: new Map(), directories: new Set() };
            groups.set(base, group);
          }
          group.candidates.set(candidate, include);
          if (directory) group.directories.add(candidate);
        }
      } catch (error) {
        signal?.throwIfAborted();
        // A vanished child has no remaining matches. Without the top itself nothing was verified.
        if (folder.target === root || !missingPath(error)) truncated = true;
      }
    }
    for (const [base, { repo: owner, candidates, directories }] of groups) {
      if (stopAtLimit()) break;
      try {
        const ignored = await ignoredNames(
          owner,
          base,
          [...candidates.keys()],
          directories,
          gitSignal,
        );
        for (const [name, include] of candidates) {
          if (ignored.has(name)) continue;
          if (stopAtLimit()) break;
          include();
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (!gitDeadline?.aborted || error !== gitDeadline.reason) throw error;
        // Do not include candidates whose ignore check was interrupted.
        truncated = true;
        break;
      }
    }
  }
  signal?.throwIfAborted();
  entries.sort((a, b) => compareTreeNames(a.displayPath, b.displayPath));
  return { entries, truncated };
}
