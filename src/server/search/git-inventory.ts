import { isUtf8 } from "node:buffer";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { dependencyFolderNames } from "../../shared/dependency-folders.js";
import {
  contentSearchGitExcludes,
  excludedContentDirectory,
  excludedContentName,
} from "../content-search-scope.js";
import {
  GitDiscoveryUnavailable,
  NoGitWorktree,
  OutsideGitWorktree,
  readGitOutput,
} from "../git/read-command.js";
import { missingPath, nodeErrorCode } from "../node-errors.js";

// Prune untracked install directories before Git walks them. The search still checks
// returned paths, including tracked ones. Trailing slashes leave ordinary files alone.
const untrackedDependencyExcludes = dependencyFolderNames.map(
  ([, leaf, parent]) => `--exclude=${parent ? `**/${parent}/` : ""}${leaf}/`,
);

/** Scope Git's read-only file inventory to the canonical browse directory. */
export async function searchWorktreePaths(
  top: string,
  signal: AbortSignal,
): Promise<{ paths: Iterable<string>; incomplete: boolean } | null> {
  const bounds = { timeout: 750, signal };
  const inventory = (sparse: boolean) =>
    readGitOutput(
      top,
      [
        "ls-files",
        ...(sparse ? ["--sparse"] : []),
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        ...untrackedDependencyExcludes,
        ...contentSearchGitExcludes,
        "--",
        ".",
      ],
      undefined,
      bounds,
      "keep-complete-paths",
    );
  let result: Awaited<ReturnType<typeof inventory>>;
  try {
    // Listing untracked paths already requires a worktree. The inventory is the
    // discovery check; only older Git needs a second command for sparse support.
    result = await inventory(true).catch((error: unknown) => {
      if (
        signal.aborted ||
        nodeErrorCode(error) !== 129 ||
        !(error instanceof Error && /^error: unknown option [`']sparse'$/mu.test(error.message))
      )
        throw error;
      return inventory(false);
    });
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof OutsideGitWorktree) return { paths: [], incomplete: false };
    if (error instanceof NoGitWorktree) return null;
    if (nodeErrorCode(error) === "ENOENT") {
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
  const { stdout, incomplete } = result;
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
