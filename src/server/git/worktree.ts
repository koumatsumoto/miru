import { isUtf8 } from "node:buffer";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { missingPath, nodeErrorCode } from "../node-errors.js";
import { inside, UserError } from "../workspace.js";
import {
  gitCommandTimeoutMs,
  GitDiscoveryUnavailable,
  GitStatusTooLarge,
  NoGitWorktree,
  readGit,
  readGitOutput,
  type GitBounds,
} from "./read-command.js";

export interface GitChange {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
}
export const isGitDeletion = (change: GitChange) =>
  change.indexStatus === "D" || change.worktreeStatus === "D";
export const incompleteGitStatus =
  "Gitの変更を一部確認できませんでした。アクセス権を確認してください。";
// Without the executable, missing metadata distinguishes an ordinary folder from a checkout.
// Unknown filesystem errors are not evidence that Git ignore rules can be skipped.
export async function confirmOutsideWorktreeWithoutGit(
  top: string,
  signal?: AbortSignal,
): Promise<null> {
  signal?.throwIfAborted();
  for (let parent = top; ; parent = path.dirname(parent)) {
    const metadata = await lstat(path.join(parent, ".git")).catch((error: unknown) => {
      if (!missingPath(error)) throw error;
      return null;
    });
    signal?.throwIfAborted();
    if (metadata) throw new GitDiscoveryUnavailable("executable");
    if (parent === path.dirname(parent)) return null;
  }
}

export async function detectRepository(top: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const output = await readGit(
      top,
      ["rev-parse", "--show-toplevel"],
      undefined,
      signal ? { signal } : undefined,
    );
    // On POSIX a CR before the final LF can be part of the actual directory name.
    return output.toString("utf8").replace(process.platform === "win32" ? /\r?\n$/u : /\n$/u, "");
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof NoGitWorktree) return null;
    if (nodeErrorCode(error) === "ENOENT") return confirmOutsideWorktreeWithoutGit(top, signal);
    throw error;
  }
}

// Never pass directory contents as a shell command or one unbounded argument
// list. Each input and its possible check-ignore output fit under gitOutputByteLimit.
function* nameBatches(names: Iterable<string>, byteLimit: number) {
  let batch: string[] = [];
  let bytes = 0;
  for (const name of names) {
    const size = Buffer.byteLength(name) + 1;
    if (batch.length && bytes + size > byteLimit) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(name);
    bytes += size;
  }
  if (batch.length) yield batch;
}

// Candidates are literal paths relative to this canonical directory.
// Running inside it lets Git select the correct nested repository/submodule.
export async function ignoredNames(
  repo: string,
  directory: string,
  names: string[],
  directories: ReadonlySet<string> = new Set(),
  signal?: AbortSignal,
) {
  const bounds = signal ? { signal } : undefined;
  const ignored = new Set<string>();
  if (!names.length) return ignored;
  const parts = path.relative(repo, directory).split(path.sep);
  const metadata = parts.indexOf(".git");
  // It is legal to browse .git, but Git commands run *inside* it do not have
  // a work tree. Ask from its parent without hiding metadata automatically.
  const cwd = metadata < 0 ? directory : path.join(repo, ...parts.slice(0, metadata));
  const relative = path.relative(cwd, directory).split(path.sep).join("/");
  const prefix = relative ? `${relative}/` : "";
  function* coveringNames(value: string) {
    if (!value.startsWith(prefix)) return;
    // A batched candidate can be at any depth below cwd. Protect that
    // directory as well as its parents when Git returns a visible descendant.
    let end = value.length - Number(value.endsWith("/"));
    while (end > prefix.length) {
      yield value.slice(prefix.length, end);
      end = value.lastIndexOf("/", end - 1);
    }
  }
  const literalIndexChecks: string[] = [];
  const ignoredContents = new Set<string>();
  const ordinary: string[] = [];
  const wild: string[] = [];
  for (const name of names) {
    const value = `./${prefix}${name}`;
    // check-ignore normally consults the index, including tracked descendants.
    // With wildcard characters Git's index check is a pathspec match, not an
    // exact filename match. Resolve just these unusual paths literally below.
    const group = /[?*[\\]/u.test(prefix + name) ? wild : ordinary;
    group.push(value);
    if (directories.has(name)) group.push(value + "/");
  }
  try {
    for (const [paths, noIndex] of [
      [ordinary, false],
      [wild, true],
    ] as const) {
      for (const batch of nameBatches(paths, 256 * 1024)) {
        const result = await readGit(
          cwd,
          ["check-ignore", "-z", "--stdin", ...(noIndex ? ["--no-index"] : [])],
          Buffer.from(batch.join("\0") + "\0"),
          bounds,
        );
        for (const value of result.toString("utf8").split("\0")) {
          if (!value) continue;
          if (value.endsWith("/")) ignoredContents.add(value.slice(2 + prefix.length, -1));
          else {
            ignored.add(value.slice(2 + prefix.length));
            if (noIndex) literalIndexChecks.push(value);
          }
        }
      }
    }
    // A pattern such as dist/* can match the slash form but not the folder
    // itself. Hide that folder only if no tracked or unignored entry remains.
    const contentsCandidates = [...ignoredContents].filter((name) => !ignored.has(name));
    const contentsPaths = contentsCandidates.map((name) => "./" + prefix + name + "/");
    for (const batch of nameBatches(contentsPaths, 12 * 1024)) {
      const visible = await readGit(
        cwd,
        [
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "--directory",
          "--no-empty-directory",
          "-z",
          "--",
          ...batch,
        ],
        undefined,
        bounds,
      );
      for (const value of visible.toString("utf8").split("\0"))
        for (const name of coveringNames(value)) ignoredContents.delete(name);
    }
    // Keep tracked files and directories with any tracked descendants, even
    // when an ignore rule now matches them. Keep argv below Windows' limit.
    for (const batch of nameBatches(literalIndexChecks, 12 * 1024)) {
      const tracked = await readGit(
        cwd,
        ["ls-files", "--cached", "-z", "--", ...batch],
        undefined,
        bounds,
      );
      for (const value of tracked.toString("utf8").split("\0"))
        for (const name of coveringNames(value)) {
          ignored.delete(name);
          ignoredContents.delete(name);
        }
    }
  } catch {
    signal?.throwIfAborted();
    throw new UserError("Gitの除外設定を読み込めません。除外フィルターをオフにして表示できます。");
  }
  for (const name of ignoredContents) ignored.add(name);
  return ignored;
}
async function readStatus(repo: string, top: string, signal?: AbortSignal, file?: string) {
  const bounds = signal ? { signal } : undefined;
  // status can run clean/process filters merely to compare working files, including
  // filters inherited from user/system config. Do not execute status in such repos.
  // Inspecting config reads values only; no filter commands are ever evaluated here.
  try {
    const filters = await readGit(
      repo,
      ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$"],
      undefined,
      bounds,
    );
    if (filters.length)
      throw new UserError(
        "外部Gitフィルターが設定されているため、Git状態の取得を停止しました。通常のファイル閲覧は利用できます。",
      );
  } catch (error) {
    if (nodeErrorCode(error) !== 1) throw error;
  }
  const deadline = performance.now() + gitCommandTimeoutMs;
  const recovery =
    file !== undefined &&
    inside(top, file) &&
    inside(repo, file) &&
    path.relative(file, top) !== "";
  try {
    return await statusAt(repo, top, top, bounds, recovery);
  } catch (error) {
    signal?.throwIfAborted();
    // A large list of unrelated changes should not erase a verified modification,
    // but a scoped status cannot establish the source of a rename or copy.
    const remaining = Math.floor(deadline - performance.now());
    if (!recovery || !(error instanceof GitStatusTooLarge) || remaining <= 0) throw error;
    try {
      const selected = await statusAt(repo, top, file, { ...bounds, timeout: remaining });
      signal?.throwIfAborted();
      const [change] = selected.changes;
      const code = change && change.indexStatus + change.worktreeStatus;
      if (
        !selected.incomplete &&
        selected.changes.length === 1 &&
        change &&
        path.relative(file, change.path) === "" &&
        code &&
        /^[ MT]{2}$/u.test(code) &&
        code !== "  "
      )
        return selected;
    } catch {
      signal?.throwIfAborted();
    }
    throw error;
  }
}

async function statusAt(
  repo: string,
  top: string,
  scope: string,
  bounds?: GitBounds,
  recoverOverflow = false,
) {
  const relative = path.relative(repo, scope).split(path.sep).join("/") || ".";
  const { stdout, incomplete } = await readGitOutput(
    repo,
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=all",
      "--",
      relative,
    ],
    undefined,
    bounds,
    recoverOverflow ? "status-too-large" : undefined,
  );
  if (!isUtf8(stdout))
    throw new UserError("UTF-8でないファイル名があるため、Gitの変更一覧を取得できません。");
  const records = stdout.toString("utf8").split("\0").values();
  const result: GitChange[] = [];
  const stagedMoves = new Set<string>(),
    worktreeMoves = new Set<string>();
  for (const record of records) {
    if (!record) continue;
    if (record.length < 4 || record[2] !== " ")
      throw new UserError("Gitの状態データを読み取れません。");
    const target = path.resolve(repo, record.slice(3));
    const indexStatus = record.charAt(0),
      worktreeStatus = record.charAt(1);
    const change: GitChange = { path: target, indexStatus, worktreeStatus };
    if ("RC".includes(indexStatus) || "RC".includes(worktreeStatus)) {
      const original = records.next().value;
      if (!original) throw new UserError("Gitの変更元パスを読み取れません。");
      change.originalPath = path.resolve(repo, original);
      if (indexStatus === "R") stagedMoves.add(change.originalPath);
      if (worktreeStatus === "R") worktreeMoves.add(change.originalPath);
    }
    if (inside(top, target)) result.push(change);
    // A rename leaving the subtree still needs a deleted source entry.
    if (change.originalPath && inside(top, change.originalPath) && !inside(top, target))
      result.push({ ...change, path: change.originalPath, indexStatus: "D" });
  }
  // Renames are reported at their destinations. A source that also has an
  // independent change in the other stage must stay selectable at its old path.
  if (stagedMoves.size || worktreeMoves.size) {
    for (const change of result) {
      if (change.indexStatus === " " && stagedMoves.has(change.path)) change.indexStatus = "D";
      if (change.worktreeStatus === " " && worktreeMoves.has(change.path))
        change.worktreeStatus = "D";
    }
  }
  // Git may omit unreadable directories while still returning a usable status.
  return { changes: result, incomplete };
}

export async function getStatus(
  repo: string,
  top: string,
  signal?: AbortSignal,
): Promise<GitChange[]> {
  return (await readStatus(repo, top, signal)).changes;
}

export async function repositoryState(root: string, signal?: AbortSignal, selectedFile?: string) {
  let repo: string | null = null;
  let changes: GitChange[] = [];
  let gitMessage: string | null = null;
  let incomplete = false;
  try {
    repo = await detectRepository(root, signal);
    if (repo) ({ changes, incomplete } = await readStatus(repo, root, signal, selectedFile));
  } catch (error) {
    signal?.throwIfAborted();
    gitMessage =
      error instanceof UserError
        ? error.message
        : "Git状態を取得できません。ファイル閲覧は利用できます。";
  }
  return { repo, changes, gitMessage, ...(incomplete ? { incomplete } : {}) };
}
