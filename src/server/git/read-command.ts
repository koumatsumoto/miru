import { execFile } from "node:child_process";
import { checkoutEnvironment, DISABLE_GIT_FSMONITOR } from "../git-environment.js";
import { UserError } from "../workspace.js";

export const gitOutputByteLimit = 2 * 1024 * 1024;
export const gitCommandTimeoutMs = 6000;
export type GitBounds = { timeout?: number; signal?: AbortSignal };
type GitOptions = GitBounds & { explicitPathspecs?: true };

export class NoGitWorktree extends Error {}
export class OutsideGitWorktree extends NoGitWorktree {}
export class GitStatusTooLarge extends Error {}

function worktreeDiagnostic(stderr: string) {
  const line = stderr.split(/\r?\n/u, 1)[0] ?? "";
  if (line === "fatal: this operation must be run in a work tree") return new OutsideGitWorktree();
  if (
    line === "fatal: not a git repository" ||
    line.startsWith("fatal: not a git repository (or any of the parent directories): ") ||
    line.startsWith("fatal: not a git repository (or any parent up to mount point ")
  )
    return new NoGitWorktree();
  return;
}

export async function readGitOutput(
  repo: string,
  args: string[],
  input?: Buffer,
  bounds?: GitOptions,
  overflow?: "keep-complete-paths" | "status-too-large",
): Promise<{ stdout: Buffer; incomplete: boolean }> {
  bounds?.signal?.throwIfAborted();
  const checkIgnore = args[0] === "check-ignore";
  const discovering =
    (args[0] === "rev-parse" && args[1] === "--show-toplevel") ||
    (args[0] === "ls-files" && overflow === "keep-complete-paths");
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
        maxBuffer: gitOutputByteLimit,
        timeout: bounds?.timeout ?? gitCommandTimeoutMs,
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
        const noWorktree = discoveryMessage && worktreeDiagnostic(discoveryMessage);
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
        } else if (noWorktree) {
          reject(noWorktree);
        } else if (
          overflow &&
          error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
          stdout.length === gitOutputByteLimit &&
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
export async function readGit(
  repo: string,
  args: string[],
  input?: Buffer,
  bounds?: GitOptions,
): Promise<Buffer> {
  return (await readGitOutput(repo, args, input, bounds)).stdout;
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
