import { missingPath } from "./node-errors.js";
import {
  treeBatchLimit,
  expansionRowLimit,
  type DeletedTreeEntry,
  type SelectedFile,
  type ReceivedInput,
  type TreeBatch,
  type TreeFilters,
  type TreeFilterState,
  type TreeGit,
  type TreeGitFolder,
  type TreeListing,
  type TreeSearch,
} from "../shared/viewer-api.js";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { changedChildren, inspectSelection, isGitDeletion, listDirectory } from "./files.js";
import { type GitChange, ignoredNames, repositoryState } from "./git.js";
import { parseTreeQuery, searchTree } from "./tree-search.js";
import { UserError, type Workspace } from "./workspace.js";

function requestedFilters(
  body: { [K in keyof TreeFilters]?: unknown },
  search = false,
): TreeFilters {
  const { excludeGit, excludeIgnored, changedOnly } = body;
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
  const gitRequired = gitMessage ?? "このフォルダではGitを利用できません。";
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

type Snapshot = Awaited<ReturnType<typeof repositoryState>>;
type CompleteTree = { filters: TreeFilterState; git: TreeGit["git"]; gitMessage?: string };

function gitMetadata(
  requested: TreeFilters,
  { repo, gitMessage, incomplete }: Snapshot,
): CompleteTree {
  const message =
    gitMessage ??
    (incomplete ? "Gitの変更を一部確認できませんでした。アクセス権を確認してください。" : null);
  return {
    filters: effectiveFilters(requested, repo, gitMessage),
    git: gitMessage ? "error" : repo ? "ready" : "unavailable",
    ...(message ? { gitMessage: message } : {}),
  };
}

function plainPhase(phase: unknown, filters: TreeFilters) {
  if (phase === undefined) return false;
  if (phase !== "plain" || filters.changedOnly || filters.excludeIgnored)
    throw new UserError("Gitが必要な絞り込みには通常の一覧を指定してください。");
  return true;
}

function folderIds(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > treeBatchLimit ||
    !value.every((id) => typeof id === "string")
  )
    throw new UserError("展開するフォルダの指定が不正です。");
  return value;
}

async function statIfPresent(target: string) {
  try {
    return await lstat(target);
  } catch (error) {
    if (missingPath(error)) return null;
    throw error;
  }
}

async function resolveFolder(workspace: Workspace, id: unknown, allowMissing = true) {
  const target = await workspace.resolve(id, allowMissing);
  const info = await statIfPresent(target);
  // Only the complete listing accepts a previously listed Git-deleted folder.
  if (info ? !info.isDirectory() : !allowMissing)
    throw new UserError("表示できるフォルダを選んでください。");
  return target;
}

function folderError(error: unknown) {
  return {
    error:
      error instanceof UserError
        ? error.message
        : "フォルダを読み込めません。アクセス権を確認してください。",
  };
}

async function settleSelection(
  workspace: Workspace,
  selected: string | null | undefined,
  snapshot: Snapshot,
): Promise<{ selected?: SelectedFile | null }> {
  if (!selected) return {};
  const checked = await inspectSelection(workspace, selected);
  // A file recreated while Git was pending is a normal filesystem selection.
  if (checked && "file" in checked) return { selected: checked.file };
  if (!snapshot.repo || snapshot.gitMessage) return {};
  if (
    checked &&
    "missing" in checked &&
    snapshot.changes.some(
      (change) => isGitDeletion(change) && path.relative(change.path, checked.missing) === "",
    )
  )
    return { selected: { id: checked.id, name: checked.name, externalKind: null, deleted: true } };
  return snapshot.incomplete ? {} : { selected: null };
}

export async function listTree(
  workspace: Workspace,
  body: ReceivedInput<"list">,
  selected?: string | null,
  signal?: AbortSignal,
): Promise<TreeListing> {
  const requested = requestedFilters(body);
  const plain = plainPhase(body.phase, requested);
  signal?.throwIfAborted();
  const target = await resolveFolder(workspace, body.id, !plain);
  if (plain)
    return {
      entries: await filteredEntries(workspace, target, null, [], requested, false, signal),
      filters: { applied: requested, unavailable: {} },
      git: "pending",
    };

  const snapshot = await repositoryState(workspace.root!, signal);
  const meta = gitMetadata(requested, snapshot);
  const entries = await filteredEntries(
    workspace,
    await resolveFolder(workspace, body.id),
    snapshot.repo,
    snapshot.changes,
    meta.filters.applied,
    true,
    signal,
  );
  signal?.throwIfAborted();
  return { entries, ...meta, ...(await settleSelection(workspace, selected, snapshot)) };
}

export async function listBatch(
  workspace: Workspace,
  body: ReceivedInput<"list-batch">,
  signal?: AbortSignal,
): Promise<TreeBatch> {
  const ids = [...new Set(folderIds(body.ids))];
  const requested = requestedFilters(body);
  const plain = plainPhase(body.phase, requested);
  const folders: TreeBatch["folders"] = Object.create(null);
  const walkIds = plain ? ids : [];
  // The plain batch has no Git wait; resolve each folder only when it is walked.
  if (!plain) {
    for (const id of ids) {
      signal?.throwIfAborted();
      try {
        await resolveFolder(workspace, id);
        walkIds.push(id);
      } catch (error) {
        folders[id] = folderError(error);
      }
    }
  }

  const snapshot = !plain && walkIds.length ? await repositoryState(workspace.root!, signal) : null;
  const meta = snapshot
    ? gitMetadata(requested, snapshot)
    : {
        filters: { applied: requested, unavailable: {} },
        git: plain ? ("pending" as const) : ("error" as const),
      };
  let remaining = expansionRowLimit;
  const deadline = performance.now() + 5000;
  for (const id of walkIds) {
    signal?.throwIfAborted();
    if (!remaining || performance.now() >= deadline) {
      folders[id] = { limited: true };
      continue;
    }
    try {
      const entries = await filteredEntries(
        workspace,
        await resolveFolder(workspace, id, !plain),
        snapshot?.repo ?? null,
        snapshot?.changes ?? [],
        meta.filters.applied,
        !plain,
        signal,
      );
      if (entries.length > remaining) folders[id] = { limited: true };
      else {
        folders[id] = { entries };
        remaining -= entries.length;
      }
    } catch (error) {
      folders[id] = folderError(error);
    }
  }
  signal?.throwIfAborted();
  return { folders, ...meta };
}

async function projectFolderGit(
  workspace: Workspace,
  folder: string,
  changes: readonly GitChange[],
  excludeGit: boolean,
  maxRows: number,
  deadline: number,
  signal?: AbortSignal,
): Promise<TreeGitFolder> {
  const candidates = new Map<string, { name: string; directory: boolean; removed: boolean }>();
  for (const child of changedChildren(folder, changes)) {
    if (performance.now() >= deadline) return { limited: true };
    if (excludeGit && child.name === ".git") continue;
    const key = process.platform === "win32" ? child.name.toLowerCase() : child.name;
    const candidate = candidates.get(key);
    if (candidate) {
      candidate.directory ||= child.directory;
      candidate.removed ||= child.removed;
    } else {
      if (candidates.size >= maxRows) return { limited: true };
      candidates.set(key, child);
    }
  }
  const changedIds: string[] = [];
  const deleted: DeletedTreeEntry[] = [];
  for (const { name, directory, removed } of candidates.values()) {
    signal?.throwIfAborted();
    if (performance.now() >= deadline) return { limited: true };
    let target = path.join(folder, name);
    const windows = process.platform === "win32";
    const info = removed || windows ? await statIfPresent(target) : null;
    if (windows && info && !info.isSymbolicLink()) {
      // Git can retain the old case spelling of a live entry. Match its on-disk entry ID.
      const actual = await realpath(target);
      if (path.relative(path.dirname(actual), folder) === "") target = actual;
    }
    const id = workspace.id(target);
    if (!removed || info) {
      changedIds.push(id);
      continue;
    }
    try {
      await workspace.resolve(id, true);
      if (!(await statIfPresent(target))) deleted.push({ id, name, directory });
      else changedIds.push(id);
    } catch (error) {
      // An ancestor may have become a link outside the displayed tree while Git ran.
      if (!(error instanceof UserError)) throw error;
    }
  }
  return { changedIds, deleted };
}

export async function treeGit(
  workspace: Workspace,
  body: ReceivedInput<"tree-git">,
  selected?: string | null,
  signal?: AbortSignal,
): Promise<TreeGit> {
  const ids = folderIds(body.ids);
  const requested = requestedFilters(body);
  if (requested.changedOnly || requested.excludeIgnored)
    throw new UserError("Gitが必要な絞り込みには通常の一覧を指定してください。");
  const folders: TreeGit["folders"] = Object.create(null);
  const live: string[] = [];
  let firstError: string | undefined;
  for (const id of new Set(ids)) {
    signal?.throwIfAborted();
    try {
      await resolveFolder(workspace, id, false);
      live.push(id);
    } catch (error) {
      const rejected = folderError(error);
      folders[id] = rejected;
      firstError ??= rejected.error;
    }
  }
  if (!live.length) throw new UserError(firstError ?? "表示できるフォルダを選んでください。");

  const snapshot = await repositoryState(workspace.root!, signal);
  const meta = gitMetadata(requested, snapshot);
  let remaining = expansionRowLimit;
  const deadline = performance.now() + 5000;
  for (const id of live) {
    signal?.throwIfAborted();
    if (meta.git !== "ready") break;
    if (performance.now() >= deadline) {
      folders[id] = { limited: true };
      continue;
    }
    try {
      const delta = await projectFolderGit(
        workspace,
        await resolveFolder(workspace, id, false),
        snapshot.changes,
        requested.excludeGit,
        remaining,
        deadline,
        signal,
      );
      folders[id] = delta;
      if ("changedIds" in delta) remaining -= delta.changedIds.length + delta.deleted.length;
    } catch (error) {
      folders[id] = folderError(error);
    }
  }
  signal?.throwIfAborted();
  return { ...meta, folders, ...(await settleSelection(workspace, selected, snapshot)) };
}

async function filteredEntries(
  workspace: Workspace,
  target: string,
  repo: string | null,
  changes: readonly GitChange[],
  { excludeGit, excludeIgnored, changedOnly }: TreeFilters,
  allowMissing = true,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  let entries = (await listDirectory(workspace, target, changes, allowMissing, signal)).filter(
    (entry) => (!excludeGit || entry.name !== ".git") && (!changedOnly || entry.changed),
  );
  signal?.throwIfAborted();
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
      signal,
    );
    entries = entries.filter((entry) => !ignored.has(entry.name));
  }
  return entries;
}

export async function filterTree(
  workspace: Workspace,
  body: ReceivedInput<"tree-search">,
  selected?: string | null,
  signal?: AbortSignal,
): Promise<TreeSearch> {
  const query = parseTreeQuery(body.query);
  const requested = requestedFilters(body, true);
  const snapshot = await repositoryState(workspace.root!, signal);
  const { repo, changes } = snapshot;
  const meta = gitMetadata(requested, snapshot);
  const result = await searchTree(
    workspace,
    query,
    {
      repo,
      changes,
      ...meta.filters.applied,
    },
    signal,
  );
  signal?.throwIfAborted();
  return {
    ...result,
    truncated:
      result.truncated || (meta.filters.applied.changedOnly && snapshot.incomplete === true),
    ...meta,
    ...(await settleSelection(workspace, selected, snapshot)),
  };
}
