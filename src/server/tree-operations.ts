import type {
  TreeFilters,
  TreeFilterState,
  TreeListing,
  TreeSearch,
} from "../shared/viewer-api.js";
import { listDirectory } from "./files.js";
import { ignoredNames, repositoryState } from "./git.js";
import { searchTree } from "./tree-search.js";
import { UserError, type Workspace } from "./workspace.js";

function requestedFilters(body: Record<string, unknown>): TreeFilters {
  const { excludeGit, excludeIgnored, changedOnly } = body;
  const search = body.op === "tree-search";
  if (
    (excludeGit !== undefined && typeof excludeGit !== "boolean") ||
    ((search || excludeIgnored !== undefined) && typeof excludeIgnored !== "boolean") ||
    ((search || changedOnly !== undefined) && typeof changedOnly !== "boolean")
  )
    throw new UserError(search ? "絞り込みの指定が不正です。" : "除外フィルターの指定が不正です。");
  // Older browser tabs send only excludeIgnored and apply the remaining filters locally.
  return {
    excludeGit: excludeGit === true,
    excludeIgnored: excludeIgnored === true,
    changedOnly: changedOnly === true,
  };
}

function effectiveFilters(
  requested: TreeFilters,
  repo: string | null,
  gitMessage: string | null,
): TreeFilterState {
  const gitRequired = "Git管理のフォルダで使えます。";
  const unavailable = !repo
    ? { excludeIgnored: gitRequired, changedOnly: gitRequired }
    : gitMessage
      ? { changedOnly: gitMessage }
      : {};
  return {
    applied: {
      excludeGit: requested.excludeGit,
      excludeIgnored: requested.excludeIgnored && !unavailable.excludeIgnored,
      changedOnly: requested.changedOnly && !unavailable.changedOnly,
    },
    unavailable,
  };
}

export async function listTree(
  workspace: Workspace,
  body: Record<string, unknown>,
): Promise<TreeListing> {
  const requested = requestedFilters(body);
  const target = await workspace.resolve(body.id, true);
  const { repo, changes, gitMessage } = await repositoryState(workspace.root!);
  const filters = effectiveFilters(requested, repo, gitMessage);
  const { excludeGit, excludeIgnored, changedOnly } = filters.applied;
  let entries = (await listDirectory(workspace, target, changes)).filter(
    (entry) => (!excludeGit || entry.name !== ".git") && (!changedOnly || entry.changed),
  );
  if (excludeIgnored && repo && !changedOnly) {
    // Changed paths include deleted files and their parent directories.
    const candidates = entries.filter((entry) => !entry.changed);
    const ignored = await ignoredNames(
      repo,
      target,
      candidates.map((entry) => entry.name),
      new Set(
        candidates.filter((entry) => entry.directory && !entry.symlink).map((entry) => entry.name),
      ),
    );
    entries = entries.filter((entry) => !ignored.has(entry.name));
  }
  return { entries, filters, ...(gitMessage ? { gitMessage } : {}) };
}

export async function filterTree(
  workspace: Workspace,
  body: Record<string, unknown>,
): Promise<TreeSearch> {
  if (typeof body.query !== "string") throw new UserError("絞り込みの指定が不正です。");
  const requested = requestedFilters(body);
  const { repo, changes, gitMessage } = await repositoryState(workspace.root!);
  const filters = effectiveFilters(requested, repo, gitMessage);
  const result = await searchTree(workspace, body.query, { repo, changes, ...filters.applied });
  return { ...result, filters, ...(gitMessage ? { gitMessage } : {}) };
}
