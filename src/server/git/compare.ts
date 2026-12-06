import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { diffStages, type DiffStages, type GitDiff, type Stage } from "../../shared/viewer-api.js";
import {
  FileReadLimitExceeded,
  isBinaryMediaPath,
  isTextContent,
  readRegular,
} from "../file/read.js";
import { missingPathComponent, nodeErrorCode } from "../node-errors.js";
import { inside, UserError } from "../workspace.js";
import { gitOutputByteLimit, readGit, type GitBounds } from "./read-command.js";
import { incompleteGitStatus, repositoryState, type GitChange } from "./worktree.js";

async function hasHead(repo: string, bounds?: GitBounds): Promise<boolean> {
  try {
    await readGit(repo, ["rev-parse", "--verify", "--quiet", "HEAD"], undefined, bounds);
    return true;
  } catch (error) {
    if (nodeErrorCode(error) !== 1) throw error;
    // Only a symbolic HEAD whose branch ref does not exist is an unborn branch.
    // A damaged/missing referenced object is not an empty side of the diff.
    // Git allows Unicode spaces in ref names; remove only the output record terminator.
    const ref = (await readGit(repo, ["symbolic-ref", "--quiet", "HEAD"], undefined, bounds))
      .toString("utf8")
      .replace(/\r?\n$/u, "");
    try {
      await readGit(repo, ["show-ref", "--verify", "--quiet", ref], undefined, bounds);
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
    await readGit(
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
    return await readGit(repo, ["cat-file", "blob", oid], undefined, bounds);
  } catch (error) {
    const code = nodeErrorCode(error);
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new UserError(
        `Gitの${side}が大きすぎるため差分表示できません（上限 ${gitOutputByteLimit / 1024 / 1024} MiB）。`,
      );
    if (code === 128 || code === 1)
      throw new UserError(
        "Gitオブジェクトがローカルにないか破損しています。自動取得はしません。通常のファイル閲覧を利用してください。",
      );
    throw error;
  }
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

async function changesForFile(file: string, changes: GitChange[]) {
  const matching = (name: string) =>
    changes.filter((item) => item.path === name || item.originalPath === name);
  const exact = { gitFile: file, relevant: matching(file) };
  if (process.platform !== "win32" || exact.relevant.length) return exact;

  // Explorer may use the new on-disk spelling while status and the index retain the old one.
  // Only one recorded spelling that still names this regular file may supply the Git sides.
  const folded = file.toLowerCase();
  let gitFile: string | undefined;
  for (const change of changes) {
    for (const name of [change.path, change.originalPath]) {
      if (!name || name.toLowerCase() !== folded) continue;
      if (gitFile && gitFile !== name) return exact;
      gitFile = name;
    }
  }
  if (gitFile) {
    try {
      if ((await lstat(gitFile)).isFile() && (await realpath(gitFile)) === file)
        return { gitFile, relevant: matching(gitFile) };
    } catch (error) {
      if (!missingPathComponent(error)) throw error;
    }
  }
  return exact;
}

function stageCandidates(file: string, changes: GitChange[]) {
  return diffStages.filter((stage) => diffChange(file, stage, changes).changed);
}

export function unavailableDiff(message: string, binary = false): GitDiff {
  return { before: "", after: "", binary, message };
}

export async function readDiffStages(
  root: string,
  file: string,
  signal?: AbortSignal,
): Promise<DiffStages> {
  signal?.throwIfAborted();
  if (isBinaryMediaPath(file)) return { stages: [] };
  const { repo, changes, gitMessage, incomplete } = await repositoryState(root, signal, file);
  if (gitMessage) return { stages: [], message: gitMessage };
  if (!repo) return { stages: [] };
  const { gitFile, relevant } = await changesForFile(file, changes);
  const stages: Stage[] = [];
  let message: string | undefined;
  const candidates = stageCandidates(gitFile, relevant);
  for (const stage of candidates) {
    try {
      const diff = await readDiff(repo, file, stage, relevant, root, signal, gitFile);
      if (!diff.binary && !diff.message && (diff.notice || diff.before !== diff.after))
        stages.push(stage);
      else message ??= diff.message;
    } catch (error) {
      // One unreadable comparison does not prevent reading the other stage.
      signal?.throwIfAborted();
      message ??= error instanceof UserError ? error.message : "Gitの比較対象を読み込めません。";
    }
  }
  if (incomplete) message ??= incompleteGitStatus;
  return {
    stages,
    ...(stages.length > 0 && stages.length !== candidates.length && { candidates }),
    ...(!stages.length && message ? { message } : {}),
  };
}

export async function readSelectedDiff(
  root: string,
  file: string,
  stage: Stage,
  signal?: AbortSignal,
  knownCandidates?: Stage[],
): Promise<GitDiff> {
  const { repo, changes, gitMessage, incomplete } = await repositoryState(root, signal, file);
  if (!repo || gitMessage)
    return unavailableDiff(gitMessage ?? "表示中のフォルダはGit管理外です。");
  const { gitFile, relevant } = await changesForFile(file, changes);
  // An incomplete inventory may prove a recorded change, but not the absence of one.
  if (incomplete && !diffChange(gitFile, stage, relevant).changed)
    return unavailableDiff(incompleteGitStatus);
  let result: GitDiff;
  try {
    result = await readDiff(repo, file, stage, relevant, root, signal, gitFile);
  } catch (error) {
    if (incomplete || knownCandidates === undefined || !(error instanceof FileReadLimitExceeded))
      throw error;
    // A save can make this side too large without changing its porcelain status.
    signal?.throwIfAborted();
    return {
      ...unavailableDiff(error.message),
      notice: `未ステージの差分：${error.message}`,
      recheckStages: true,
    };
  }
  if (
    !incomplete &&
    knownCandidates &&
    stageCandidates(gitFile, relevant).join() !== knownCandidates.join()
  )
    return { ...result, recheckStages: true };
  return result;
}

export async function readDiff(
  repo: string,
  file: string,
  stage: Stage,
  changes: GitChange[],
  root?: string,
  signal?: AbortSignal,
  gitFile = file,
): Promise<GitDiff> {
  signal?.throwIfAborted();
  const bounds = signal ? { signal } : undefined;
  const boundary = root ?? repo;
  if (!inside(boundary, file)) throw new UserError("比較対象が表示範囲外です。");
  const staged = stage === "staged";
  const { change, status, changed } = diffChange(gitFile, stage, changes);
  if (
    change &&
    (change.indexStatus === "U" ||
      change.worktreeStatus === "U" ||
      ["AA", "DD"].includes(change.indexStatus + change.worktreeStatus))
  )
    return unavailableDiff("競合が未解決です。Miruの外で解決してください。");
  if (staged && status === "?")
    return unavailableDiff(
      "未追跡のファイルにはステージ済みの差分がありません。「未ステージ」で確認できます。",
    );
  const original = change?.originalPath;
  const source = status === "R" || status === "C" ? (original ?? gitFile) : gitFile;
  if (
    isBinaryMediaPath(file) ||
    (original &&
      (source === original || !changed) &&
      inside(boundary, original) &&
      isBinaryMediaPath(original))
  ) {
    return changed
      ? unavailableDiff("バイナリの差分はテキスト表示できません。", true)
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
    if (status !== "D") after = await blob(repo, "", gitFile, "変更後", bounds);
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
      if (!replacedByDirectory)
        after = await readRegular(file, boundary, gitOutputByteLimit, false, signal);
    } catch (error) {
      // A regular file replacing an ancestor also leaves no working-tree side.
      if (!missingPathComponent(error)) throw error;
      // An absent working side is a deletion only when Git recorded it. This also
      // covers sparse checkouts and a newly created file vanishing after status.
      if (!deleted) {
        signal?.throwIfAborted();
        return unavailableDiff(
          "作業ツリーに比較対象が見つかりません。Gitで削除は確認されていません。",
        );
      }
    }
  }
  signal?.throwIfAborted();
  // An untracked file omitted by Git status (for example, ignored source)
  // is not a new addition. A tracked empty file still has a blob.
  if (!change && before === undefined && after === undefined)
    return unavailableDiff(
      "このファイルはGitの比較対象ではありません。通常のファイル表示で確認できます。",
    );
  if (
    !notice &&
    source !== gitFile &&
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
    return unavailableDiff("バイナリまたはUTF-8以外のテキストの差分は表示できません。", true);
  }
  return {
    before: before.toString("utf8"),
    after: after.toString("utf8"),
    binary: false,
    ...(notice ? { notice } : {}),
  };
}
