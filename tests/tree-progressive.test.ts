import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as files from "../src/server/tree/directory";
import { repositoryState } from "../src/server/git/worktree";
import { Workspace } from "../src/server/workspace";
import { startServer } from "../src/server/server";
import { createViewerOperation } from "../src/server/viewer-operations";
import {
  expansionRowLimit,
  type ViewContext,
  type ViewerInput,
  type ViewerOperation,
  type ViewerOutput,
} from "../src/shared/viewer-api";

vi.mock("../src/server/git/worktree", async (original) => ({
  ...(await original<typeof import("../src/server/git/worktree")>()),
  repositoryState: vi.fn(),
}));

const git = vi.mocked(repositoryState);
const temporary: string[] = [];
// Fixture Git commands and the real status subprocess must see the same plain
// configuration. An ambient Git LFS filter intentionally disables Miru status.
beforeAll(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
});
afterAll(() => vi.unstubAllEnvs());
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
    body: ViewerInput<NoInfer<K>>,
    context?: ViewContext | null,
    signal?: AbortSignal,
  ) {
    return (await handle({ op, ...body, context }, signal)) as ViewerOutput<K>;
  }
  git.mockResolvedValue({ repo: root, changes: [], gitMessage: null });
  const state = await api("state", { target: path.join(root, "note.txt") });
  const context = { root: state.root!.displayPath, selected: state.selected!.id, diffMode: false };
  return { home, root: context.root, state, context, api };
}

it.each(["list", "list-batch", "tree-git", "tree-search"] as const)(
  "does not apply the previous repository's snapshot after the displayed top was replaced (%s)",
  async (op) => {
    const { home, root, state, context, api } = await setup();
    const top = state.root!.id;
    const name = "moved-note.txt";
    const target = path.join(root, name);
    await writeFile(target, "only in the first repository");
    const run = (...args: string[]) =>
      execFileSync(
        "git",
        ["-C", root, "-c", "user.name=Miru test", "-c", "user.email=test@example.test", ...args],
        { env: { ...process.env, GIT_CONFIG_COUNT: "0" } },
      );
    run("init", "--quiet");
    run("add", "--", name);
    run("commit", "--quiet", "-m", "initial note");
    await unlink(target);

    const replacement = path.join(home, "replacement");
    await mkdir(replacement);
    await writeFile(path.join(replacement, "new-note.txt"), "only in the replacement");
    const saved = { ...context, selected: null };
    const request = () => {
      if (op === "list") return api(op, { id: top, ...filters }, saved);
      if (op === "list-batch") return api(op, { ids: [top], ...filters }, saved);
      if (op === "tree-git") return api(op, { ids: [top], excludeGit: true }, saved);
      return api(op, { ...filters, query: "note" }, saved);
    };
    const { repositoryState: actual } = await vi.importActual<
      typeof import("../src/server/git/worktree")
    >("../src/server/git/worktree");
    git.mockImplementation(actual);
    git.mockImplementationOnce(async (...args) => {
      const snapshot = await actual(...args);
      expect(snapshot).toMatchObject({ repo: root, gitMessage: null });
      expect(snapshot.changes).toContainEqual(
        expect.objectContaining({ path: target, worktreeStatus: "D" }),
      );
      await rename(root, path.join(home, "archive"));
      await rename(replacement, root);
      return snapshot;
    });

    await expect(request()).rejects.toThrow("フォルダが変わりました");

    const listing = await api("list", { id: top, ...filters }, saved);
    expect(listing.git).toBe("unavailable");
    expect(listing.entries).toMatchObject([
      { name: "new-note.txt", changed: false, deleted: false },
    ]);
  },
);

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
  const waiting = api("tree-git", { ids: [id, folder], excludeGit: true }, context);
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

it("distinguishes a folder moved just before listing from a permissions failure", async () => {
  const { home, root, state, context, api } = await setup();
  const top = state.root!.id;
  const target = path.join(root, "folder");
  const moved = path.join(home, "temporarily-moved");
  const plain = await api("list", { id: top, ...filters, phase: "plain" }, context);
  const folder = plain.entries.find(({ name }) => name === "folder")!.id;
  const listDirectory = files.listDirectory;
  const listing = vi.spyOn(files, "listDirectory").mockImplementationOnce(async (...args) => {
    expect(args[1]).toBe(target);
    await rename(target, moved);
    return listDirectory(...args);
  });
  try {
    const response = await api(
      "list-batch",
      { ids: [folder, top], ...filters, phase: "plain" },
      context,
    );
    expect(response.folders[folder]).toEqual({
      error: "フォルダが変わりました。ページを再読み込みしてください。",
    });
    expect(response.folders[top]).toMatchObject({ entries: [{ name: "note.txt" }] });
    await rename(moved, target);
    const again = await api("list", { id: folder, ...filters, phase: "plain" }, context);
    expect(again.entries).toMatchObject([{ name: "moved.txt" }]);
  } finally {
    listing.mockRestore();
  }
});

it.each(["list-batch", "tree-git"] as const)(
  "uses elapsed rather than calendar time to limit %s",
  async (operation) => {
    const { root, state, context, api } = await setup();
    const top = state.root!.id;
    const listing = await api("list", { id: top, ...filters, phase: "plain" }, context);
    const folder = listing.entries.find((entry) => entry.directory)!.id;
    await mkdir(path.join(root, "folder", "nested"));
    const changedPath = path.join(root, "folder", "moved.txt");
    git.mockResolvedValue({
      repo: root,
      gitMessage: null,
      changes: [{ path: changedPath, indexStatus: "M", worktreeStatus: " " }],
    });
    for (const elapsed of [0, 5_000]) {
      const signed = vi.spyOn(Workspace.prototype, "id");
      const firstFolderVisited = () => signed.mock.calls.some(([file]) => file === changedPath);
      const clock = vi
        .spyOn(performance, "now")
        .mockImplementation(() => (firstFolderVisited() ? elapsed : 0));
      const wall = vi
        .spyOn(Date, "now")
        .mockImplementation(() => (firstFolderVisited() ? (elapsed ? 0 : 120_000) : 60_000));
      try {
        const ids = [folder, top];
        const result =
          operation === "list-batch"
            ? await api(operation, { ids, ...filters, phase: "plain" }, context)
            : await api(operation, { ids, excludeGit: true }, context);
        expect(firstFolderVisited()).toBe(true);
        const key = operation === "list-batch" ? "entries" : "changedIds";
        expect(result.folders[folder]).toHaveProperty(key);
        if (elapsed) expect(result.folders[top]).toEqual({ limited: true });
        else expect(result.folders[top]).toHaveProperty(key);
      } finally {
        wall.mockRestore();
        clock.mockRestore();
        signed.mockRestore();
      }
    }
  },
);

it("stops an obsolete plain expansion after its already-started folder, without blocking a new listing", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  const rootList = await api("list", { id, ...filters, phase: "plain" }, context);
  const folder = rootList.entries.find((entry) => entry.directory);
  if (!folder) throw new Error("missing fixture folder");
  const cancel = new AbortController();
  const read = files.listDirectory;
  const listing = vi.spyOn(files, "listDirectory").mockImplementationOnce(async (...args) => {
    cancel.abort();
    return read(...args);
  });
  try {
    await expect(
      api(
        "list-batch",
        { ids: [folder.id, id], ...filters, phase: "plain" },
        context,
        cancel.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(listing.mock.calls.map(([, target]) => target)).toEqual([path.join(root, "folder")]);
    const next = await api("list-batch", { ids: [id], ...filters, phase: "plain" }, context);
    expect(next.folders[id]).toMatchObject({ entries: [{ name: "folder" }, { name: "note.txt" }] });
    expect(git).not.toHaveBeenCalled();
  } finally {
    listing.mockRestore();
  }
});

const interruptible = ["tree-git", "tree-search", "list-batch", "list"] as const;
it.each(interruptible)("isolates tab disconnects for %s", async (op) => {
  const { home, root } = await setup();
  const server = await startServer({
    home,
    loadedAssets: {
      index: '<meta name="ev-session" content="__EV_SESSION__">',
      assets: new Map(),
    },
  });
  const first = new AbortController();
  let releaseOld!: () => void;
  let releaseOther!: () => void;
  const held = new Promise<void>((resolve) => (releaseOld = resolve));
  const other = new Promise<void>((resolve) => (releaseOther = resolve));
  try {
    const token = (await (await fetch(server.url)).text()).match(/content="([a-f0-9]{64})"/u)?.[1];
    if (!token) throw new Error("missing fixture session");
    const post = (body: object, signal?: AbortSignal) =>
      fetch(server.url + "/api", {
        method: "POST",
        headers: {
          Origin: server.url,
          "X-EV-Session": token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    const state = (await (
      await post({ op: "state", target: root })
    ).json()) as ViewerOutput<"state">;
    const body = {
      op,
      ...filters,
      ...(op === "list"
        ? { id: state.root!.id }
        : op === "tree-search"
          ? { query: "note" }
          : { ids: [state.root!.id] }),
      context: { root, selected: null, diffMode: false },
    };
    git.mockClear();
    git.mockImplementationOnce(async (_top, signal) => {
      await held;
      signal?.throwIfAborted();
      return { repo: root, changes: [], gitMessage: null };
    });
    git.mockImplementationOnce(async (_top, signal) => {
      await other;
      signal?.throwIfAborted();
      return { repo: root, changes: [], gitMessage: null };
    });
    const old = post(body, first.signal).then(
      () => false,
      () => true,
    );
    await vi.waitFor(() => expect(git).toHaveBeenCalledTimes(1));
    const oldSignal = git.mock.calls[0]?.[1];
    const fresh = post(body);
    await vi.waitFor(() => expect(git).toHaveBeenCalledTimes(2));
    const freshSignal = git.mock.calls[1]?.[1];
    // The request bodies were received; both responses are still pending.
    expect(oldSignal?.aborted).toBe(false);
    expect(freshSignal?.aborted).toBe(false);
    expect(freshSignal).not.toBe(oldSignal);
    first.abort();
    expect(await old).toBe(true);
    await vi.waitFor(() => expect(oldSignal?.aborted).toBe(true));
    expect(freshSignal?.aborted).toBe(false);
    releaseOther();
    expect(await (await fresh).json()).toMatchObject({
      git: "ready",
      ...(op === "tree-git"
        ? { folders: { [state.root!.id]: { changedIds: [] } } }
        : op === "list-batch"
          ? {
              folders: {
                [state.root!.id]: { entries: [{ name: "folder" }, { name: "note.txt" }] },
              },
            }
          : op === "list"
            ? { entries: [{ name: "folder" }, { name: "note.txt" }] }
            : { entries: [{ displayPath: "note.txt" }], truncated: false }),
    });
  } finally {
    first.abort();
    releaseOld();
    releaseOther();
    await server.close();
  }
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
  for (const ids of [[], Array(33).fill(id)])
    await expect(api("tree-git", { ids, excludeGit: true }, context)).rejects.toThrow("フォルダ");
  expect(git).not.toHaveBeenCalled();
});

it("rejects an overlong tree query before Git and accepts the same query after trimming", async () => {
  const { context, api } = await setup();
  await expect(api("tree-search", { ...filters, query: "x".repeat(257) }, context)).rejects.toThrow(
    "検索文字列が長すぎます",
  );
  expect(git).not.toHaveBeenCalled();

  const result = await api(
    "tree-search",
    { ...filters, query: " ".repeat(257) + " NOTE.TXT " },
    context,
  );
  expect(result.entries.map(({ name }) => name)).toEqual(["note.txt"]);
  expect(git).toHaveBeenCalledTimes(1);
});

it("does not show an absent modification or addition as a Git deletion", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [
      ["changed-absent.txt", "M", " "],
      ["added-absent.txt", "A", " "],
      ["removed.txt", " ", "D"],
      ["note.txt", "M", " "],
    ].map(([name, indexStatus, worktreeStatus]) => ({
      path: path.join(root, name),
      indexStatus,
      worktreeStatus,
    })),
  });

  const normalize = (entries: { name: string; changed: boolean; deleted: boolean }[]) =>
    entries.map(({ name, changed, deleted }) => ({ name, changed, deleted }));
  const scopes = { ...filters, changedOnly: true };
  const expected = [
    { name: "note.txt", deleted: false, changed: true },
    { name: "removed.txt", deleted: true, changed: true },
  ];
  expect(normalize((await api("list", { id, ...scopes }, context)).entries)).toEqual(expected);
  const batch = await api("list-batch", { ids: [id], ...scopes }, context);
  const folder = batch.folders[id];
  expect(folder).toHaveProperty("entries");
  if (!("entries" in folder)) throw Error("Expected a complete folder listing");
  expect(normalize(folder.entries)).toEqual(expected);
  const search = await api("tree-search", { ...scopes, query: ".txt" }, context);
  expect(normalize(search.entries)).toEqual(expected);
  const overlay = await api("tree-git", { ids: [id], excludeGit: true }, context);
  expect(overlay.folders[id]).toHaveProperty("deleted", [
    expect.objectContaining({ name: "removed.txt" }),
  ]);
});

it.each([
  { from: "file", direct: "D ", child: "AD" },
  { from: "directory", direct: "AD", child: "D " },
])("exposes deleted children after a staged $from replacement disappears", async (shape) => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  const pivot = path.join(root, "pivot");
  const status = (file: string, xy: string) => ({
    path: file,
    indexStatus: xy[0]!,
    worktreeStatus: xy[1]!,
  });
  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [status(pivot, shape.direct), status(path.join(pivot, "child.txt"), shape.child)],
  });

  const changed = { ...filters, changedOnly: true };
  const complete = await api("list", { id, ...changed }, context);
  expect(complete.entries).toMatchObject([{ name: "pivot", directory: true, deleted: true }]);
  const folderId = complete.entries[0]!.id;
  const overlay = await api("tree-git", { ids: [id], ...filters }, context);
  expect(overlay.folders[id]).toMatchObject({
    deleted: [{ id: folderId, name: "pivot", directory: true }],
  });
  const restored = await api("list-batch", { ids: [id, folderId], ...changed }, context);
  expect(restored.folders[id]).toEqual({ entries: complete.entries });
  expect(restored.folders[folderId]).toMatchObject({
    entries: [{ name: "child.txt", directory: false, deleted: true }],
  });

  await writeFile(pivot, "restored as a real file");
  const live = await api("list", { id, ...changed }, context);
  expect(live.entries).toMatchObject([{ id: folderId, directory: false, deleted: false }]);
});

it("settles saved selections against the filesystem before projecting Git deletions", async () => {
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
  const settled = await api("tree-git", { ids: [id, folder], excludeGit: true }, saved);
  expect(settled.selected).toEqual({
    id: oldFile.id,
    name: oldFile.name,
    path: target,
    externalKind: null,
    deleted: true,
  });
  expect(settled.folders[id]).toEqual({ changedIds: [folder, context.selected], deleted: [] });
  expect(settled.folders[folder]).toEqual({
    changedIds: [],
    deleted: [{ id: oldFile.id, name: oldFile.name, directory: false }],
  });
  expect(JSON.stringify(settled.folders)).not.toContain(root);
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
  const live = { id: oldFile.id, name: oldFile.name, path: target, externalKind: null };
  expect(recreated.selected).toEqual(live);
  expect(recreated.folders[folder]).toEqual({ changedIds: [oldFile.id], deleted: [] });
  expect(recreated.folders).not.toHaveProperty(id);
  const completeAfterRecreation = await api("list", { id, ...filters, changedOnly: true }, saved);
  expect(completeAfterRecreation.selected).toEqual(live);
  git.mockResolvedValueOnce({ repo: root, changes: [], gitMessage: null });
  expect((await api("tree-git", { ids: [folder], excludeGit: true }, saved)).selected).toEqual(
    live,
  );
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
  const treeContext = { ...context, selected: null };
  const failed = await api("tree-git", { ids: [id], excludeGit: true }, treeContext);
  expect(failed).toMatchObject({
    git: "error",
    gitMessage: "外部Gitフィルターを停止",
    folders: {},
  });
  expect(failed).not.toHaveProperty("selected");

  git.mockResolvedValueOnce({ repo: null, changes: [], gitMessage: null });
  const unavailable = await api("tree-git", { ids: [id], excludeGit: true }, treeContext);
  expect(unavailable).toMatchObject({ git: "unavailable", folders: {} });
  expect(unavailable.filters.unavailable.changedOnly).toContain("Gitを利用できません");
  expect(await api("read", { id: context.selected }, context)).toMatchObject({
    text: "read before Git",
  });
});

it("projects only requested folders and reports when their shared metadata limit is reached", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  await mkdir(path.join(root, "unchanged"));
  const entries = (await api("list", { id, ...filters, phase: "plain" }, context)).entries;
  const folder = entries.find(({ name }) => name === "folder")!.id;
  const unchanged = entries.find(({ name }) => name === "unchanged")!.id;
  const file = (await api("list", { id: folder, ...filters, phase: "plain" }, context)).entries[0]
    .id;
  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [
      ...Array.from({ length: expansionRowLimit - 1 }, (_, i) => ({
        path: path.join(root, "modified-" + i),
        indexStatus: "M",
        worktreeStatus: " ",
      })),
      { path: path.join(root, "folder", "moved.txt"), indexStatus: "M", worktreeStatus: " " },
    ],
  });
  const whole = await api("tree-git", { ids: [id, folder, unchanged], excludeGit: true }, context);
  expect(whole.folders[id]).toHaveProperty("changedIds", expect.any(Array));
  expect(whole.folders[folder]).toEqual({ limited: true });
  expect(whole.folders[unchanged]).toEqual({ changedIds: [], deleted: [] });
  const later = await api("tree-git", { ids: [folder], excludeGit: true }, context);
  expect(later.folders).toEqual({ [folder]: { changedIds: [file], deleted: [] } });
});

it("discards a missing overlay directory while a valid folder and complete virtual listing remain usable", async () => {
  const { root, state, context, api } = await setup();
  const id = state.root!.id;
  const folder = (await api("list", { id, ...filters, phase: "plain" }, context)).entries[0].id;
  await rm(path.join(root, "folder"), { recursive: true });
  git.mockResolvedValue({
    repo: root,
    gitMessage: null,
    changes: [
      { path: path.join(root, "folder", "moved.txt"), indexStatus: "D", worktreeStatus: " " },
    ],
  });
  await expect(api("tree-git", { ids: [folder], excludeGit: true }, context)).rejects.toThrow();
  await expect(api("list", { id: folder, ...filters, phase: "plain" }, context)).rejects.toThrow(
    "見つかりません",
  );
  const plain = await api("list-batch", { ids: [folder, id], ...filters, phase: "plain" }, context);
  expect(plain.folders[folder]).toHaveProperty("error");
  expect(plain.folders[id]).toMatchObject({
    entries: expect.arrayContaining([expect.objectContaining({ name: "note.txt" })]),
  });
  expect(git).not.toHaveBeenCalled();

  const mixed = await api("tree-git", { ids: [folder, id], excludeGit: true }, context);
  expect(mixed.folders[folder]).toHaveProperty("error");
  expect(mixed.folders[id]).toEqual({
    changedIds: [],
    deleted: [{ id: folder, name: "folder", directory: true }],
  });
  expect(git).toHaveBeenCalledTimes(1);
  const finished = await api("list", { id: folder, ...filters, changedOnly: true }, context);
  expect(finished.entries).toMatchObject([{ name: "moved.txt", deleted: true }]);
  const batch = await api(
    "list-batch",
    { ids: [folder, id], ...filters, changedOnly: true },
    context,
  );
  expect(batch.folders[folder]).toMatchObject({ entries: [{ name: "moved.txt", deleted: true }] });
});

it("reports a moved untracked folder instead of treating it as empty", async () => {
  const { root, state, context, api } = await setup();
  await mkdir(path.join(root, "empty"));
  const id = state.root?.id;
  if (!id) throw new Error("Missing fixture workspace");
  const initial = await api("list", { id, ...filters, phase: "plain" }, context);
  const folder = initial.entries.find(({ name }) => name === "folder")?.id;
  const empty = initial.entries.find(({ name }) => name === "empty")?.id;
  if (!folder || !empty) throw new Error("Missing fixture directories");

  const original = await api("list", { id: folder, ...filters, phase: "plain" }, context);
  const file = original.entries.find(({ name }) => name === "moved.txt")?.id;
  if (!file) throw new Error("Missing fixture file: moved.txt");
  expect(await api("read", { id: file }, context)).toMatchObject({ text: "old file" });

  const snapshot = {
    repo: root,
    gitMessage: null,
    changes: [{ path: path.join(root, "note.txt"), indexStatus: "?", worktreeStatus: "?" }],
  };
  let release!: (resolved: typeof snapshot) => void;
  git.mockResolvedValue(snapshot);
  git.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const scoped = { ...filters, changedOnly: true };
  const pending = api("list", { id: folder, ...scoped }, context);
  await vi.waitFor(() => expect(git).toHaveBeenCalledTimes(1));
  await rename(path.join(root, "folder"), path.join(root, "moved notes"));
  release(snapshot);

  const [single, batch, stillEmpty] = await Promise.all([
    pending.then(
      () => "listed",
      (error: unknown) => (error instanceof Error ? error.message : ""),
    ),
    api("list-batch", { ids: [folder, id], ...scoped }, context),
    api("list", { id: empty, ...filters }, context),
  ]);
  const missing = "このフォルダは見つかりません。ページを再読み込みしてください。";
  expect({ single, staleFolder: batch.folders[folder] }).toEqual({
    single: missing,
    staleFolder: { error: missing },
  });
  expect(batch.folders[id]).toMatchObject({ entries: [{ name: "note.txt" }] });
  expect(stillEmpty.entries).toEqual([]);
  await expect(api("read", { id: file }, context)).rejects.toThrow("見つかりません");
  const refreshed = await api("list", { id, ...filters, phase: "plain" }, context);
  expect(refreshed.entries.map(({ name }) => name)).toEqual(["empty", "moved notes", "note.txt"]);
});
