import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { repositoryState } from "../src/server/git";
import { createViewerOperation } from "../src/server/viewer-operations";
import type { ViewContext, ViewerOperation, ViewerOutput } from "../src/shared/viewer-api";

vi.mock("../src/server/git", async (original) => ({
  ...(await original<typeof import("../src/server/git")>()),
  repositoryState: vi.fn(),
}));

const git = vi.mocked(repositoryState);
const temporary: string[] = [];
beforeEach(() => git.mockReset());
afterEach(async () => {
  for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true });
});

const filters = { excludeGit: true, excludeIgnored: false, changedOnly: false };

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "miru-tree-phase-"));
  temporary.push(home);
  const root = path.join(home, "project");
  await mkdir(root);
  await mkdir(path.join(root, ".git"));
  await mkdir(path.join(root, "folder"));
  await writeFile(path.join(root, "note.txt"), "read before Git");
  await writeFile(path.join(root, "folder", "moved.txt"), "old file");
  const handle = createViewerOperation({ home }, Buffer.alloc(32, 3));
  async function api<K extends ViewerOperation>(
    op: K,
    body: Record<string, unknown> = {},
    context?: ViewContext | null,
  ) {
    return (await handle({ op, ...body, context })) as ViewerOutput<K>;
  }
  git.mockResolvedValue({ repo: root, changes: [], gitMessage: null });
  const state = await api("state", { target: path.join(root, "note.txt") });
  const context = { root: state.root!.displayPath, selected: state.selected!.id, diffMode: false };
  return { home, root: context.root, state, context, api };
}

it("makes the ordinary path operable while the one delayed Git snapshot is unresolved", async () => {
  const { root, state, context, api } = await setup();
  expect(git).not.toHaveBeenCalled();
  const id = state.root!.id;
  const plain = await api("list", { id, ...filters, phase: "plain" }, context);
  expect(plain.git).toBe("pending");
  expect(plain.entries.map(({ name }) => name)).toEqual(["folder", "note.txt"]);
  expect(plain.entries.every(({ changed, deleted }) => !changed && !deleted)).toBe(true);
  const folder = plain.entries[0].id;
  const batched = await api("list-batch", { ids: [folder], ...filters, phase: "plain" }, context);
  expect(batched.git).toBe("pending");
  expect(batched.folders[folder]).toMatchObject({ entries: [{ name: "moved.txt" }] });
  expect(git).not.toHaveBeenCalled();

  let release!: (value: Awaited<ReturnType<typeof repositoryState>>) => void;
  git.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const waiting = api("tree-git", { ids: [folder], excludeGit: true }, context);
  await vi.waitFor(() => expect(git).toHaveBeenCalledTimes(1));
  expect(await api("read", { id: context.selected }, context)).toMatchObject({
    text: "read before Git",
  });
  expect(git).toHaveBeenCalledTimes(1);
  release({ repo: root, changes: [], gitMessage: null });
  expect(await waiting).toMatchObject({
    git: "ready",
    folders: { [id]: { changedIds: [] }, [folder]: { changedIds: [] } },
  });
});

it("rejects a plain request with a Git filter and validates folder IDs before starting Git", async () => {
  const { home, state, context, api } = await setup();
  const id = state.root!.id;
  await expect(
    api("list", { id, ...filters, changedOnly: true, phase: "plain" }, context),
  ).rejects.toThrow("絞り込み");
  await expect(
    api("list-batch", { ids: [id], ...filters, excludeIgnored: true, phase: "plain" }, context),
  ).rejects.toThrow("絞り込み");
  const other = await api("state", { target: home });
  for (const forbidden of ["forged-id", other.root!.id, context.selected]) {
    await expect(
      api("tree-git", { ids: [forbidden], excludeGit: true }, context),
    ).rejects.toThrow();
  }
  await expect(
    api("tree-git", { ids: Array(33).fill(id), excludeGit: true }, context),
  ).rejects.toThrow("フォルダ");
  expect(git).not.toHaveBeenCalled();
});

it("settles only missing Git-deleted selections and does not send change paths", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  const folder = (await api("list", { id, ...filters, phase: "plain" }, context)).entries[0].id;
  const oldFile = (await api("list", { id: folder, ...filters, phase: "plain" }, context))
    .entries[0];
  const target = path.join(root, "folder", oldFile.name);
  await rm(target);
  const saved = { ...context, selected: oldFile.id, diffMode: true };
  expect(await api("refresh", {}, saved)).toMatchObject({
    selected: null,
    pendingSelection: oldFile.id,
  });
  expect(git).not.toHaveBeenCalled();

  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [
      { path: target, indexStatus: "D", worktreeStatus: " " },
      {
        path: path.join(root, "note.txt"),
        originalPath: path.join(path.dirname(root), "unrelated-source"),
        indexStatus: "R",
        worktreeStatus: " ",
      },
    ],
  });
  const settled = await api("tree-git", { ids: [folder], excludeGit: true }, saved);
  expect(settled.selected).toEqual({ id: oldFile.id, name: oldFile.name, externalKind: null });
  expect(settled.folders[id]).toEqual({ changedIds: [folder, context.selected], deleted: [] });
  expect(settled.folders[folder]).toEqual({
    changedIds: [],
    deleted: [{ id: oldFile.id, name: oldFile.name, directory: false }],
  });
  expect(JSON.stringify(settled)).not.toContain(root);
  expect(JSON.stringify(settled)).not.toContain("unrelated-source");
  expect(git).toHaveBeenCalledTimes(1);
  const complete = await api("list", { id, ...filters, changedOnly: true }, saved);
  expect(complete.selected).toEqual(settled.selected);
  expect(git).toHaveBeenCalledTimes(2);
  const narrowed = await api(
    "tree-search",
    { ...filters, changedOnly: true, query: oldFile.name },
    saved,
  );
  expect(narrowed.selected).toEqual(settled.selected);
  expect(narrowed.entries).toMatchObject([{ id: oldFile.id, changed: true, deleted: true }]);
  expect(git).toHaveBeenCalledTimes(3);

  await writeFile(target, "recreated");
  const recreated = await api("tree-git", { ids: [folder], excludeGit: true }, saved);
  expect(recreated.selected).toBeNull();
  expect(recreated.folders[folder]).toEqual({ changedIds: [oldFile.id], deleted: [] });
});

it("never restores a missing path whose former parent was replaced with a link", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  const folder = (await api("list", { id, ...filters, phase: "plain" }, context)).entries[0].id;
  const old = (await api("list", { id: folder, ...filters, phase: "plain" }, context)).entries[0];
  const target = path.join(root, "folder");
  await mkdir(path.join(root, "replacement"));
  await rm(target, { recursive: true });
  await symlink(path.join(root, "replacement"), target, "dir");
  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [{ path: path.join(target, old.name), indexStatus: "D", worktreeStatus: " " }],
  });
  const saved = { ...context, selected: old.id };
  expect(await api("refresh", {}, saved)).not.toHaveProperty("pendingSelection");
  const result = await api("tree-git", { ids: [folder], excludeGit: true }, saved);
  expect(result.selected).toBeNull();
  expect(result.folders[folder]).toEqual({ changedIds: [], deleted: [] });
});

it("distinguishes a confirmed Git failure and unavailability from a pending ordinary listing", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  expect((await api("list", { id, ...filters, phase: "plain" }, context)).git).toBe("pending");
  git.mockResolvedValueOnce({ repo: root, changes: [], gitMessage: "外部Gitフィルターを停止" });
  const failed = await api("tree-git", { ids: [], excludeGit: true }, context);
  expect(failed).toMatchObject({
    git: "error",
    gitMessage: "外部Gitフィルターを停止",
    folders: {},
  });
  expect(failed).not.toHaveProperty("selected");

  git.mockResolvedValueOnce({ repo: null, changes: [], gitMessage: null });
  const unavailable = await api("tree-git", { ids: [], excludeGit: true }, context);
  expect(unavailable).toMatchObject({ git: "unavailable", folders: {} });
  expect(unavailable.filters.unavailable.changedOnly).toContain("Gitを利用できません");
  expect(await api("read", { id: context.selected }, context)).toMatchObject({
    text: "read before Git",
  });
});
