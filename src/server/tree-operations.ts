import {
  treeBatchLimit,
  expansionRowLimit,
  type TreeBatch,
  type TreeFilters,
  type TreeFilterState,
  type TreeListing,
  type TreeSearch,
} from "../shared/viewer-api.js";
import { listDirectory } from "./files.js";
import { type GitChange, ignoredNames, repositoryState } from "./git.js";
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
  const { repo, changes, gitMessage } = await repositoryState(workspace.root!);
  const filters = effectiveFilters(requested, repo, gitMessage);
  const entries = await filteredEntries(workspace, body.id, repo, changes, filters.applied);
  return { entries, filters, ...(gitMessage ? { gitMessage } : {}) };
}

export async function listBatch(
  workspace: Workspace,
  body: Record<string, unknown>,
): Promise<TreeBatch> {
  const ids = body.ids;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > treeBatchLimit ||
    !ids.every((id) => typeof id === "string")
  )
    throw new UserError("展開するフォルダの指定が不正です。");
  const requested = requestedFilters(body);
  const { repo, changes, gitMessage } = await repositoryState(workspace.root!);
  const filters = effectiveFilters(requested, repo, gitMessage);
  const folders: TreeBatch["folders"] = Object.create(null);
  let remaining = expansionRowLimit;
  const deadline = Date.now() + 5000;
  for (const id of new Set<string>(ids)) {
    if (!remaining || Date.now() >= deadline) {
      folders[id] = { limited: true };
      continue;
    }
    try {
      const entries = await filteredEntries(workspace, id, repo, changes, filters.applied);
      if (entries.length > remaining) folders[id] = { limited: true };
      else {
        folders[id] = { entries };
        remaining -= entries.length;
      }
    } catch (error) {
      folders[id] = {
        error:
          error instanceof UserError
            ? error.message
            : "フォルダを読み込めません。アクセス権を確認してください。",
      };
    }
  }
  return { folders, filters, ...(gitMessage ? { gitMessage } : {}) };
}

async function filteredEntries(
  workspace: Workspace,
  id: unknown,
  repo: string | null,
  changes: GitChange[],
  { excludeGit, excludeIgnored, changedOnly }: TreeFilters,
) {
  const target = await workspace.resolve(id, true);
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
  return entries;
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
