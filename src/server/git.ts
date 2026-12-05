import { missingPath, nodeErrorCode } from "./node-errors.js";
import { isRasterMime, type DiffStages, type GitDiff, type Stage } from "../shared/viewer-api.js";
import { execFile } from "node:child_process";
import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import {
  contentSearchGitExcludes,
  excludedContentDirectory,
  excludedContentName,
} from "./content-search-scope.js";
import { isTextContent, mediaType, readRegular } from "./files.js";
import { inside, UserError } from "./workspace.js";
export interface GitChange {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
}
const LIMIT = 2 * 1024 * 1024;
const GIT_TIMEOUT_MS = 6000;
const INCOMPLETE_STATUS = "Gitの変更を一部確認できませんでした。アクセス権を確認してください。";
import { checkoutEnvironment, DISABLE_GIT_FSMONITOR } from "./git-environment.js";
type GitBounds = { timeout?: number; signal?: AbortSignal };
type GitOptions = GitBounds & { explicitPathspecs?: true };

class NoGitWorktree extends Error {}
class GitStatusTooLarge extends Error {}

function noWorktreeDiagnostic(stderr: string) {
  const line = stderr.split(/\r?\n/u, 1)[0] ?? "";
  return (
    line === "fatal: not a git repository" ||
    line === "fatal: this operation must be run in a work tree" ||
    line.startsWith("fatal: not a git repository (or any of the parent directories): ") ||
    line.startsWith("fatal: not a git repository (or any parent up to mount point ")
  );
}

async function gitOutput(
  repo: string,
  args: string[],
  input?: Buffer,
  bounds?: GitOptions,
  overflow?: "keep-complete-paths" | "status-too-large",
): Promise<{ stdout: Buffer; incomplete: boolean }> {
  bounds?.signal?.throwIfAborted();
  const checkIgnore = args[0] === "check-ignore";
  const findingRoot = args[0] === "rev-parse" && args[1] === "--show-toplevel";
  const discovering =
    findingRoot || (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree");
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [
        "--no-optional-locks",
        // check-ignore rejects even plain names under --literal-pathspecs.
        // Its caller passes ./-prefixed, NUL-delimited names via stdin instead.
        ...(checkIgnore || bounds?.explicitPathspecs ? [] : ["--literal-pathspecs"]),
        "-c",
        DISABLE_GIT_FSMONITOR,
        "-c",
        "submodule.recurse=false",
        "-c",
        "status.submoduleSummary=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "diff.external=",
        "-c",
        "core.pager=cat",
        "-C",
        repo,
        ...args,
      ],
      {
        encoding: "buffer",
        maxBuffer: LIMIT,
        timeout: bounds?.timeout ?? GIT_TIMEOUT_MS,
        signal: bounds?.signal,
        windowsHide: true,
        env: {
          ...checkoutEnvironment(),
          ...(discovering || bounds?.timeout !== undefined ? { LC_ALL: "C", LANG: "C" } : {}),
          GIT_OPTIONAL_LOCKS: "0",
          GIT_NO_LAZY_FETCH: "1",
          // Defense in depth for Git versions/configuration that still attempt a fetch.
          GIT_ALLOW_PROTOCOL: "",
          GIT_TERMINAL_PROMPT: "0",
          GIT_PAGER: "cat",
          GIT_EXTERNAL_DIFF: "",
          GIT_CONFIG_COUNT: "0",
          GIT_LITERAL_PATHSPECS: "0",
          GIT_GLOB_PATHSPECS: "0",
          GIT_NOGLOB_PATHSPECS: "0",
          GIT_ICASE_PATHSPECS: "0",
        },
      },
      (error, stdout, stderr) => {
        const discoveryMessage =
          discovering && error?.code === 128 ? stderr?.toString("utf8") : undefined;
        if (!error || (checkIgnore && error.code === 1)) {
          resolve({ stdout, incomplete: (stderr?.length ?? 0) > 0 });
        } else if (
          discoveryMessage &&
          /^fatal: (?:not a git repository|gitfile does not point to a valid repository): /mu.test(
            discoveryMessage,
          )
        ) {
          // A reported gitdir path is not Git's ordinary "no repository in parent directories".
          reject(new GitDiscoveryUnavailable("metadata"));
        } else if (findingRoot && discoveryMessage && noWorktreeDiagnostic(discoveryMessage)) {
          reject(new NoGitWorktree());
        } else if (
          overflow &&
          error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
          stdout.length === LIMIT &&
          stderr?.length === 0 &&
          !bounds?.signal?.aborted
        ) {
          if (overflow === "status-too-large") reject(new GitStatusTooLarge());
          else {
            // execFile retains the byte prefix. A partial UTF-8 character or path is never a record.
            resolve({ stdout: stdout.subarray(0, stdout.lastIndexOf(0) + 1), incomplete: true });
          }
        } else reject(error);
      },
    );
    if (input !== undefined) {
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    }
  });
}
async function git(
  repo: string,
  args: string[],
  input?: Buffer,
  bounds?: GitOptions,
): Promise<Buffer> {
  return (await gitOutput(repo, args, input, bounds)).stdout;
}
export class GitDiscoveryUnavailable extends UserError {
  constructor(reason: "executable" | "metadata") {
    super(
      reason === "metadata"
        ? "Gitの管理情報が見つかりません。リポジトリや作業ツリーの移動先を確認してください。通常のファイル閲覧は利用できます。"
        : "Gitコマンドが見つかりません。Gitをインストールし、PATHを確認してください。通常のファイル閲覧は利用できます。",
    );
  }
}

export async function detectRepository(top: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const output = await git(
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
    if (nodeErrorCode(error) === "ENOENT") throw new GitDiscoveryUnavailable("executable");
    throw error;
  }
}

/** Scope Git's read-only file inventory to the canonical browse directory. */
export async function searchWorktreePaths(
  top: string,
  signal: AbortSignal,
): Promise<{ paths: Iterable<string>; incomplete: boolean } | null> {
  const bounds = { timeout: 750, signal };
  try {
    const insideWorktree = await git(
      top,
      ["rev-parse", "--is-inside-work-tree"],
      undefined,
      bounds,
    );
    if (insideWorktree.toString("utf8").trim() !== "true") return { paths: [], incomplete: false };
  } catch (error) {
    // A non-repository or unavailable Git permits a normal filesystem browse,
    // but don't treat timing out or cancelling Git as permission to scan its ignored files.
    if (signal.aborted || typeof error !== "object" || error === null) throw error;
    const code = nodeErrorCode(error);
    if (("killed" in error && error.killed) || code === "ABORT_ERR") throw error;
    if (
      Number(code) === 128 &&
      "message" in error &&
      typeof error.message === "string" &&
      /not a git repository/iu.test(error.message)
    )
      return null;
    if (code === "ENOENT") {
      // No Git binary: only a genuinely ordinary folder may skip Git ignore rules.
      for (let parent = top; !signal.aborted; parent = path.dirname(parent)) {
        const metadata = await lstat(path.join(parent, ".git")).catch((problem: unknown) => {
          if (!missingPath(problem)) throw problem;
          return null;
        });
        if (metadata) throw new GitDiscoveryUnavailable("executable");
        if (parent === path.dirname(parent)) return null;
      }
    }
    throw error;
  }
  const inventory = (sparse: boolean) =>
    gitOutput(
      top,
      [
        "ls-files",
        ...(sparse ? ["--sparse"] : []),
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        // Prune ordinary untracked dependencies before Git lists their contents.
        "--exclude=node_modules/",
        "--exclude=.venv/",
        "--exclude=**/.nuget/packages/",
        ...contentSearchGitExcludes,
        "--",
        ".",
      ],
      undefined,
      bounds,
      "keep-complete-paths",
    );
  // Keep absent sparse directories as single entries instead of spending the search budget
  // expanding their tracked files. Older Git does not know this ls-files option.
  const { stdout, incomplete } = await inventory(true).catch((error: unknown) => {
    if (
      signal.aborted ||
      nodeErrorCode(error) !== 129 ||
      !(error instanceof Error && /^error: unknown option [`']sparse'$/mu.test(error.message))
    )
      throw error;
    return inventory(false);
  });
  // Validate the bounded byte inventory even if a hit limit stops iteration early.
  // Decode a filename only as the search consumes it, not every name in a large index.
  const valid = isUtf8(stdout);
  return { paths: names(), incomplete: incomplete || (!valid && hasUnusableSearchPath()) };

  function* records() {
    for (let start = 0; start < stdout.length;) {
      const end = stdout.indexOf(0, start);
      if (end < 0) return;
      if (end > start) yield [start, end] as const;
      start = end + 1;
    }
  }
  function* names() {
    for (const [start, end] of records()) {
      if (valid || isUtf8(stdout.subarray(start, end))) yield stdout.toString("utf8", start, end);
    }
  }
  function hasUnusableSearchPath(): boolean {
    for (const [start, end] of records()) {
      const bytes = stdout.subarray(start, end);
      if (isUtf8(bytes)) continue;
      // Replacement characters cannot create an ASCII exclusion name. This spelling is
      // only for identifying excluded components; it is never yielded as a file to open.
      const target = path.resolve(top, bytes.toString("utf8"));
      if (
        !excludedContentName(path.basename(target)) &&
        !excludedContentDirectory(top, path.dirname(target))
      )
        return true;
    }
    return false;
  }
}

// Never pass directory contents as a shell command or one unbounded argument
// list. Each input and its possible check-ignore output fit under LIMIT.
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
        const result = await git(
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
      const visible = await git(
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
      const tracked = await git(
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
    const filters = await git(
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
  const deadline = performance.now() + GIT_TIMEOUT_MS;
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
  const { stdout, incomplete } = await gitOutput(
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

async function hasHead(repo: string, bounds?: GitBounds): Promise<boolean> {
  try {
    await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD"], undefined, bounds);
    return true;
  } catch (error) {
    if (nodeErrorCode(error) !== 1) throw error;
    // Only a symbolic HEAD whose branch ref does not exist is an unborn branch.
    // A damaged/missing referenced object is not an empty side of the diff.
    // Git allows Unicode spaces in ref names; remove only the output record terminator.
    const ref = (await git(repo, ["symbolic-ref", "--quiet", "HEAD"], undefined, bounds))
      .toString("utf8")
      .replace(/\r?\n$/u, "");
    try {
      await git(repo, ["show-ref", "--verify", "--quiet", ref], undefined, bounds);
    } catch (refError) {
      if (nodeErrorCode(refError) === 1) return false;
      throw refError;
    }
    throw error;
  }
}
async function blob(
  repo: string,
  rev: string,
  target: string,
  side: "変更前" | "変更後",
  bounds?: GitBounds,
  stagedAddition = false,
): Promise<Buffer | undefined> {
  const relative = path.relative(repo, target).split(path.sep).join("/");
  if (!inside(repo, target)) throw new Error("Path outside repository.");
  if (rev && !(await hasHead(repo, bounds))) return;
  const records = (
    await git(
      repo,
      rev
        ? ["ls-tree", "-z", "HEAD", "--", relative]
        : [
            "ls-files",
            "--stage",
            "-z",
            "--",
            // A plain pathspec also lists every indexed child if a directory replaced the file.
            `:(literal)${relative}`,
            `:(exclude,literal)${relative}/`,
          ],
      undefined,
      rev ? bounds : { ...bounds, explicitPathspecs: true },
    )
  )
    .toString("utf8")
    .split("\0");
  const record = records.find((entry) => entry.slice(entry.indexOf("\t") + 1) === relative);
  if (!record) return; // A genuinely absent path, not an empty file or missing blob.
  const metadata = record.slice(0, record.indexOf("\t")).split(" ");
  const [mode, second, third] = metadata;
  if (mode === "160000") throw new UserError("サブモジュールの内容は差分表示できません。");
  // A staged file replacing a directory has no old file at this path.
  if (rev && stagedAddition && mode === "040000" && second === "tree") return;
  if ((!rev && third !== "0") || (rev && second !== "blob"))
    throw new UserError("このGitエントリは通常のファイルではありません。");
  const oid = rev ? third : second;
  if (!oid || !/^[a-f0-9]{40,64}$/u.test(oid))
    throw new UserError("Gitオブジェクトを確認できません。");
  try {
    return await git(repo, ["cat-file", "blob", oid], undefined, bounds);
  } catch (error) {
    const code = nodeErrorCode(error);
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new UserError(
        `Gitの${side}が大きすぎるため差分表示できません（上限 ${LIMIT / 1024 / 1024} MiB）。`,
      );
    if (code === 128 || code === 1)
      throw new UserError(
        "Gitオブジェクトがローカルにないか破損しています。自動取得はしません。通常のファイル閲覧を利用してください。",
      );
    throw error;
  }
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

function diffChange(file: string, stage: Stage, changes: GitChange[]) {
  const staged = stage === "staged";
  const statusAt = (item?: GitChange) => (staged ? item?.indexStatus : item?.worktreeStatus) ?? " ";
  const hasChange = (status: string) =>
    status !== " " && status !== "." && !(staged && status === "?");
  // A staged removal and untracked recreation can have separate rows for one path.
  const selectedChange = changes.find((item) => item.path === file && hasChange(statusAt(item)));
  const change = selectedChange ?? changes.find((item) => item.path === file);
  // Git records a rename at the destination. Its source can still be
  // selectable, for example when the working copy was recreated.
  const sourceRemoved =
    !selectedChange && changes.some((item) => item.originalPath === file && statusAt(item) === "R");
  const status = sourceRemoved ? "D" : statusAt(change);
  return { change, status, changed: hasChange(status) };
}

function binaryDiffPath(target: string) {
  const mime = mediaType(target);
  return mime === "application/pdf" || isRasterMime(mime);
}

export async function readDiffStages(
  root: string,
  file: string,
  signal?: AbortSignal,
): Promise<DiffStages> {
  signal?.throwIfAborted();
  if (binaryDiffPath(file)) return { stages: [] };
  const { repo, changes, gitMessage, incomplete } = await repositoryState(root, signal, file);
  if (gitMessage) return { stages: [], message: gitMessage };
  if (!repo) return { stages: [] };
  const relevant = changes.filter((item) => item.path === file || item.originalPath === file);
  const stages: Stage[] = [];
  let message: string | undefined;
  for (const stage of ["unstaged", "staged"] as const) {
    if (!diffChange(file, stage, relevant).changed) continue;
    try {
      const diff = await readDiff(repo, file, stage, relevant, root, signal);
      if (!diff.binary && !diff.message && (diff.notice || diff.before !== diff.after))
        stages.push(stage);
      else message ??= diff.message;
    } catch (error) {
      // One unreadable comparison does not prevent reading the other stage.
      signal?.throwIfAborted();
      message ??= error instanceof UserError ? error.message : "Gitの比較対象を読み込めません。";
    }
  }
  if (incomplete) message ??= INCOMPLETE_STATUS;
  return { stages, ...(!stages.length && message ? { message } : {}) };
}

export async function readSelectedDiff(
  root: string,
  file: string,
  stage: Stage,
  signal?: AbortSignal,
): Promise<GitDiff> {
  const { repo, changes, gitMessage, incomplete } = await repositoryState(root, signal, file);
  if (!repo || gitMessage)
    return {
      before: "",
      after: "",
      binary: false,
      message: gitMessage ?? "表示中のフォルダはGit管理外です。",
    };
  // An incomplete inventory may prove a recorded change, but not the absence of one.
  if (incomplete && !diffChange(file, stage, changes).changed)
    return { before: "", after: "", binary: false, message: INCOMPLETE_STATUS };
  return readDiff(repo, file, stage, changes, root, signal);
}

export async function readDiff(
  repo: string,
  file: string,
  stage: Stage,
  changes: GitChange[],
  root?: string,
  signal?: AbortSignal,
): Promise<GitDiff> {
  signal?.throwIfAborted();
  const bounds = signal ? { signal } : undefined;
  const boundary = root ?? repo;
  if (!inside(boundary, file)) throw new UserError("比較対象が表示範囲外です。");
  const staged = stage === "staged";
  const { change, status, changed } = diffChange(file, stage, changes);
  if (
    change &&
    (change.indexStatus === "U" ||
      change.worktreeStatus === "U" ||
      ["AA", "DD"].includes(change.indexStatus + change.worktreeStatus))
  )
    return {
      before: "",
      after: "",
      binary: false,
      message: "競合が未解決です。Miruの外で解決してください。",
    };
  if (staged && status === "?")
    return {
      before: "",
      after: "",
      binary: false,
      message: "未追跡のファイルにはステージ済みの差分がありません。「未ステージ」で確認できます。",
    };
  const original = change?.originalPath;
  const source = status === "R" || status === "C" ? (original ?? file) : file;
  if (
    binaryDiffPath(file) ||
    (original &&
      (source === original || !changed) &&
      inside(boundary, original) &&
      binaryDiffPath(original))
  ) {
    return changed
      ? { before: "", after: "", binary: true, message: "バイナリの差分はテキスト表示できません。" }
      : { before: "", after: "", binary: false };
  }
  let before: Buffer | undefined, after: Buffer | undefined;
  let notice: string | undefined;
  if (!inside(boundary, source)) {
    notice = "移動元が表示範囲外のため、変更前は読み込まず追加として表示します。";
  } else if (staged || change?.indexStatus !== "?") {
    before = await blob(
      repo,
      staged ? "HEAD" : "",
      source,
      "変更前",
      bounds,
      staged && status === "A",
    );
  }
  if (staged) {
    // A file added with intent after a staged deletion has an empty index
    // placeholder, but it is still absent from the staged comparison.
    if (status !== "D") after = await blob(repo, "", file, "変更後", bounds);
  }
  // Without an index blob, only a change in this stage makes the working file comparable.
  else if (changed || before !== undefined) {
    const deleted = status === "D" || change?.indexStatus === "D";
    try {
      signal?.throwIfAborted();
      // A directory at a deleted file's path has no working-tree file contents.
      const replacedByDirectory =
        deleted &&
        (await lstat(file)).isDirectory() &&
        path.relative(file, await realpath(file)) === "";
      if (!replacedByDirectory) after = await readRegular(file, LIMIT, root, false, signal);
    } catch (error) {
      // A regular file replacing an ancestor also leaves no working-tree side.
      if (!missingPath(error) && nodeErrorCode(error) !== "ENOTDIR") throw error;
      // An absent working side is a deletion only when Git recorded it. This also
      // covers sparse checkouts and a newly created file vanishing after status.
      if (!deleted) {
        signal?.throwIfAborted();
        return {
          before: "",
          after: "",
          binary: false,
          message: "作業ツリーに比較対象が見つかりません。Gitで削除は確認されていません。",
        };
      }
    }
  }
  signal?.throwIfAborted();
  // An untracked file omitted by Git status (for example, ignored source)
  // is not a new addition. A tracked empty file still has a blob.
  if (!change && before === undefined && after === undefined)
    return {
      before: "",
      after: "",
      binary: false,
      message: "このファイルはGitの比較対象ではありません。通常のファイル表示で確認できます。",
    };
  if (
    !notice &&
    source !== file &&
    (status === "R" || status === "C") &&
    before !== undefined &&
    after !== undefined &&
    before.equals(after)
  ) {
    const action = status === "R" ? "移動・名前変更" : "コピー";
    const relative = (target: string) => path.relative(boundary, target).split(path.sep).join("/");
    notice = `${action}: ${relative(source)} → ${relative(file)}（本文の変更なし）`;
  }
  if (!notice && !before?.length && !after?.length) {
    if ((status === "A" || status === "?") && after !== undefined)
      notice = "空のファイルを追加（本文の変更なし）";
    else if (status === "D" && before !== undefined && after === undefined)
      notice = "空のファイルを削除（本文の変更なし）";
  }
  if (!notice && (status === "M" || status === "T") && before && after && before.equals(after))
    notice = "Gitの変更あり（本文の変更なし）";
  before ??= Buffer.alloc(0);
  after ??= Buffer.alloc(0);
  if (!isTextContent(before) || !isTextContent(after)) {
    if (!changed && before.equals(after)) return { before: "", after: "", binary: false };
    return {
      before: "",
      after: "",
      binary: true,
      message: "バイナリまたはUTF-8以外のテキストの差分は表示できません。",
    };
  }
  return {
    before: before.toString("utf8"),
    after: after.toString("utf8"),
    binary: false,
    ...(notice ? { notice } : {}),
  };
}
