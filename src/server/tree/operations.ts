import { compareTreeEntries } from "../../shared/tree-order.js";
import { missingPath, missingPathComponent, nodeErrorCode } from "../node-errors.js";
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
  type TreeStatus,
} from "../../shared/viewer-api.js";
import { directoryName, openDirectory } from "../directory-names.js";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { inspectSelection } from "../file/read.js";
import { changedChildren, listDirectory, type DirectoryEntry } from "./directory.js";
import {
  type GitChange,
  ignoredNames,
  incompleteGitStatus,
  isGitDeletion,
  repositoryState,
} from "../git/worktree.js";
import { parseTreeQuery, searchTree } from "./filter.js";
import { UserError, type Workspace } from "../workspace.js";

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
type TreeMetadata = { filters: TreeFilterState; git: TreeGit["git"]; gitMessage?: string };

function provisionalTree(requested: TreeFilters, git: "pending" | "error"): TreeStatus {
  return { filters: { applied: requested, unavailable: {} }, git };
}

function gitMetadata(
  requested: TreeFilters,
  { repo, gitMessage, incomplete }: Snapshot,
): TreeMetadata {
  const message = gitMessage ?? (incomplete ? incompleteGitStatus : null);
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

async function treeSnapshot(root: string, signal?: AbortSignal): Promise<Snapshot> {
  const changed = () => new UserError("フォルダが変わりました。ページを再読み込みしてください。");
  async function rootDirectory() {
    signal?.throwIfAborted();
    try {
      const info = await lstat(root, { bigint: true });
      if (!info.isDirectory()) throw changed();
      return info;
    } catch (error) {
      if (missingPathComponent(error)) throw changed();
      throw error;
    }
  }
  const before = await rootDirectory();
  const snapshot = await repositoryState(root, signal);
  const after = await rootDirectory();
  // The same pathname can now refer to another working copy. Do not overlay
  // the previous top's Git status onto its replacement.
  if (before.dev !== after.dev || before.ino !== after.ino) throw changed();
  return snapshot;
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
  if ((checked && "inaccessible" in checked) || !snapshot.repo || snapshot.gitMessage) return {};
  if (
    checked &&
    "missing" in checked &&
    snapshot.changes.some(
      (change) => isGitDeletion(change) && path.relative(change.path, checked.missing) === "",
    )
  )
    return {
      selected: {
        id: checked.id,
        name: checked.name,
        path: checked.path,
        externalKind: null,
        deleted: true,
      },
    };
  return snapshot.incomplete ? {} : { selected: null };
}

// Only sort and sign the rows admitted to a viewer response, not a filtered or over-budget folder.
function viewerEntries(workspace: Workspace, folder: string, entries: DirectoryEntry[]) {
  return entries.sort(compareTreeEntries).map((entry) => {
    const target = path.join(folder, entry.name);
    return { ...entry, id: workspace.id(target), path: target };
  });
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
  const checked = await resolveFolder(workspace, body.id, !plain);
  const snapshot = plain ? null : await treeSnapshot(workspace.root!, signal);
  const meta = snapshot ? gitMetadata(requested, snapshot) : provisionalTree(requested, "pending");
  // Git can run long enough for the checked folder to change on disk.
  const current = snapshot ? await resolveFolder(workspace, body.id) : checked;
  const entries = await filteredEntries(
    workspace,
    current,
    snapshot?.repo ?? null,
    snapshot?.changes ?? [],
    meta.filters.applied,
    !plain,
    signal,
  );
  signal?.throwIfAborted();
  return {
    entries: viewerEntries(workspace, current, entries),
    ...meta,
    ...(snapshot && (await settleSelection(workspace, selected, snapshot))),
  };
}

class BatchDeadline extends Error {}

export async function listBatch(
  workspace: Workspace,
  body: ReceivedInput<"list-batch">,
  signal?: AbortSignal,
): Promise<TreeBatch> {
  const ids = [...new Set(folderIds(body.ids))];
  const requested = requestedFilters(body);
  const plain = plainPhase(body.phase, requested);
  const folders: TreeBatch["folders"] = {};
  Object.setPrototypeOf(folders, null);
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

  const snapshot = !plain && walkIds.length ? await treeSnapshot(workspace.root!, signal) : null;
  const meta = snapshot
    ? gitMetadata(requested, snapshot)
    : provisionalTree(requested, plain ? "pending" : "error");
  let remaining = expansionRowLimit;
  const deadline = performance.now() + 5000;
  for (const id of walkIds) {
    signal?.throwIfAborted();
    if (!remaining || performance.now() >= deadline) {
      folders[id] = { limited: true };
      continue;
    }
    try {
      const target = await resolveFolder(workspace, id, !plain);
      if (performance.now() >= deadline) {
        folders[id] = { limited: true };
        continue;
      }
      const entries = await filteredEntries(
        workspace,
        target,
        snapshot?.repo ?? null,
        snapshot?.changes ?? [],
        meta.filters.applied,
        !plain,
        signal,
        deadline,
      );
      if (entries.length > remaining) folders[id] = { limited: true };
      else {
        folders[id] = { entries: viewerEntries(workspace, target, entries) };
        remaining -= entries.length;
      }
    } catch (error) {
      folders[id] = error instanceof BatchDeadline ? { limited: true } : folderError(error);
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

async function projectIgnoredFolders(
  workspace: Workspace,
  id: string,
  repo: string,
  excludeGit: boolean,
  changedIds: string[],
  deadline: number,
  signal?: AbortSignal,
): Promise<string[]> {
  // Reopen only the requested directory. The existing folder IDs keep the
  // request bounded even when a visible directory has many children.
  try {
    const folder = await resolveFolder(workspace, id, false);
    const timeout = AbortSignal.timeout(Math.max(0, Math.floor(deadline - performance.now())));
    const pending = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const directories: string[] = [];
    let candidates = 0;
    const changed = new Set(changedIds);
    for await (const entry of await openDirectory(folder)) {
      signal?.throwIfAborted();
      if (timeout.aborted || performance.now() >= deadline) return [];
      if (!entry.isDirectory()) continue;
      const name = directoryName(entry.name);
      if (
        name !== null &&
        ((excludeGit && name === ".git") ||
          (changed.size > 0 && changed.has(workspace.id(path.join(folder, name)))))
      )
        continue;
      if (++candidates > 10_000) return [];
      if (name !== null) directories.push(name);
    }
    const ignored = await ignoredNames(repo, folder, directories, new Set(directories), pending);
    return [...ignored].map((name) => workspace.id(path.join(folder, name)));
  } catch (error) {
    signal?.throwIfAborted();
    const code = nodeErrorCode(error);
    if (
      error instanceof UserError ||
      (error instanceof Error && error.name === "TimeoutError") ||
      code === "ENOENT" ||
      code === "ENOTDIR" ||
      code === "EACCES" ||
      code === "EPERM"
    )
      return [];
    throw error;
  }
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
  const folders: TreeGit["folders"] = {};
  Object.setPrototypeOf(folders, null);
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

  const snapshot = await treeSnapshot(workspace.root!, signal);
  const meta = gitMetadata(requested, snapshot);
  let remaining = expansionRowLimit;
  const deadline = performance.now() + 5000;
  for (const id of live) {
    signal?.throwIfAborted();
    if (meta.git !== "ready" || !snapshot.repo) break;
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
  // Spend the shared time budget on change markers before optional ignore colors.
  if (snapshot.repo && meta.git === "ready") {
    for (const id of live) {
      signal?.throwIfAborted();
      if (performance.now() >= deadline) break;
      const delta = folders[id];
      if (!delta || !("changedIds" in delta)) continue;
      const ignoredIds = await projectIgnoredFolders(
        workspace,
        id,
        snapshot.repo,
        requested.excludeGit,
        delta.changedIds,
        deadline,
        signal,
      );
      if (ignoredIds.length) delta.ignoredIds = ignoredIds;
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
  batchDeadline?: number,
) {
  signal?.throwIfAborted();
  let entries = (await listDirectory(workspace, target, changes, allowMissing, signal)).filter(
    (entry) => (!excludeGit || entry.name !== ".git") && (!changedOnly || entry.changed),
  );
  signal?.throwIfAborted();
  if (repo && !changedOnly) {
    const candidates = entries.filter(
      (entry) => !entry.changed && (excludeIgnored || (entry.directory && !entry.symlink)),
    );
    // An already-started listing may finish. Only start a new Git check within budget.
    // Decoration can be skipped; a requested filter cannot expose unchecked files.
    if (!candidates.length) return entries;
    if (batchDeadline !== undefined && performance.now() >= batchDeadline) {
      if (excludeIgnored) throw new BatchDeadline();
      return entries;
    }
    const ignored = await ignoreCandidates(
      repo,
      target,
      candidates.map((entry) => entry.name),
      new Set(
        candidates.filter((entry) => entry.directory && !entry.symlink).map((entry) => entry.name),
      ),
      excludeIgnored,
      signal,
    );
    if (excludeIgnored) entries = entries.filter((entry) => !ignored.has(entry.name));
    else {
      for (const entry of candidates) if (ignored.has(entry.name)) entry.ignored = true;
    }
  }
  return entries;
}

async function ignoreCandidates(
  repo: string,
  folder: string,
  names: string[],
  directories: ReadonlySet<string>,
  required: boolean,
  signal?: AbortSignal,
) {
  try {
    return await ignoredNames(repo, folder, names, directories, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (required || !(error instanceof UserError)) throw error;
    // Git ignore metadata is optional for an unfiltered listing.
    return new Set<string>();
  }
}

export async function filterTree(
  workspace: Workspace,
  body: ReceivedInput<"tree-search">,
  selected?: string | null,
  signal?: AbortSignal,
): Promise<TreeSearch> {
  const query = parseTreeQuery(body.query);
  const requested = requestedFilters(body, true);
  const snapshot = await treeSnapshot(workspace.root!, signal);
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
      result.truncated ||
      (snapshot.incomplete === true &&
        (meta.filters.applied.changedOnly || meta.filters.applied.excludeIgnored)),
    ...meta,
    ...(await settleSelection(workspace, selected, snapshot)),
  };
}
