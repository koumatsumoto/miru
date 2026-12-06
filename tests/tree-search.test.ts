import { compareTreeEntries } from "../src/shared/tree-order.js";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  opendir,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listBatch, listTree, treeGit } from "../src/server/tree/operations.js";
import { parseTreeQuery, searchTree as preparedSearchTree } from "../src/server/tree/filter.js";
import { createViewerOperation } from "../src/server/viewer-operations.js";
import { readRegular } from "../src/server/file/read.js";
import { searchInRoot } from "../src/server/search/paths.js";
import { Workspace } from "../src/server/workspace.js";
import { startServer } from "../src/server/server.js";
import type {
  ViewContext,
  ViewerInput,
  ViewerOperation,
  ViewerOutput,
} from "../src/shared/viewer-api.js";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, opendir: vi.fn(fs.opendir), realpath: vi.fn(fs.realpath) };
});

// The fixture setup and Miru's Git subprocesses must see the same plain configuration.
beforeAll(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
});
afterAll(() => vi.unstubAllEnvs());

const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

const searchTree = async (
  workspace: Workspace,
  query: string,
  options: Parameters<typeof preparedSearchTree>[2],
) => preparedSearchTree(workspace, parseTreeQuery(query), options);

const defaultOptions = { repo: null, changes: [], excludeIgnored: false, changedOnly: false };
async function setup() {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-tree-search-")));
  tempRoots.push(home);
  const root = path.join(home, "scope");
  await mkdir(root);
  const workspace = new Workspace(home);
  await workspace.open(root);
  return { home, root, workspace };
}

async function put(root: string, name: string, text = "") {
  const target = path.join(root, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
}

function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-C", root, "-c", "user.name=MIRU test", "-c", "user.email=test@example.test", ...args],
    {
      env: { ...process.env, GIT_CONFIG_COUNT: "0" },
      encoding: "utf8",
    },
  );
}

it.skipIf(process.platform !== "linux").each(["list", "header", "filter"] as const)(
  "%s exposes only round-trippable names when a legacy byte name resembles a real replacement character",
  async (view) => {
    const { root, workspace } = await setup();
    const raw = (suffix: string) =>
      Buffer.concat([Buffer.from(root + "/report-"), Buffer.from([0xff]), Buffer.from(suffix)]);
    const name = "report-�.md";
    const target = path.join(root, name);
    await put(root, name, "readable note");
    const check = async (partial: boolean) => {
      if (view === "list") {
        const { entries: rows } = await listTree(workspace, {
          id: workspace.id(root),
          phase: "plain",
        });
        expect(rows.map(({ name, directory }) => [name, directory])).toEqual([[name, false]]);
        expect(await readRegular(await workspace.resolve(rows[0].id), root)).toEqual(
          Buffer.from("readable note"),
        );
      } else if (view === "header") {
        const result = await searchInRoot(workspace, "report-");
        expect(result.results.map(({ displayPath }) => displayPath)).toEqual([name]);
        expect(workspace.searchPath(root, result.results[0].id)).toBe(target);
        expect(result.truncated).toBe(partial);
      } else {
        const result = await searchTree(workspace, "report-", defaultOptions);
        expect(result.entries.map(({ path }) => path)).toEqual([target]);
        expect(result.truncated).toBe(partial);
      }
    };
    await check(false); // U+FFFD is itself a valid filename character.
    await writeFile(raw(".md"), "unrepresentable sibling");
    await writeFile(raw("-legacy.txt"), "no representable counterpart");
    await mkdir(raw("-archive"));
    await check(true);
  },
);

it("signs only ignored folder markers when the visible folder has no Git changes", async () => {
  const { root, workspace } = await setup();
  await put(root, ".gitignore", "cache/\n");
  git(root, "init", "-q");
  git(root, "add", ".gitignore");
  git(root, "commit", "-qm", "ignore cache");
  await put(root, "cache/temporary.txt");
  await Promise.all(Array.from({ length: 128 }, (_, i) => mkdir(path.join(root, `empty-${i}`))));
  const top = workspace.id(root);
  const cachePath = path.join(root, "cache");
  const cache = workspace.id(cachePath);
  const issued = vi.spyOn(workspace, "id");
  try {
    const result = await treeGit(workspace, { ids: [top], excludeGit: true });
    expect(result.folders[top]).toEqual({ changedIds: [], deleted: [], ignoredIds: [cache] });
    expect(issued.mock.calls).toEqual([[cachePath]]);
  } finally {
    issued.mockRestore();
  }
});

it.skipIf(process.platform !== "linux")(
  "marks ignored folders without graying a tracked file whose name resembles a legacy folder",
  async () => {
    const { root, workspace } = await setup();
    const name = "report-�";
    await put(root, name, "tracked file");
    await put(root, ".gitignore", "report-*/\n");
    git(root, "init", "-q");
    git(root, "add", "--", ".gitignore", name);
    git(root, "commit", "-qm", "tracked reports");
    await put(root, "report-cache/temporary.txt", "ignored");
    await mkdir(Buffer.concat([Buffer.from(root + "/report-"), Buffer.from([0xff])]));
    const id = workspace.id(root);
    const overlay = await treeGit(workspace, { ids: [id], excludeGit: true });
    expect(overlay.git).toBe("ready");
    expect(overlay.folders[id]).toMatchObject({
      changedIds: [],
      deleted: [],
      ignoredIds: [workspace.id(path.join(root, "report-cache"))],
    });
  },
);

it.skipIf(process.platform !== "linux")(
  "keeps ignore decoration within ten thousand candidate folders even when some names cannot be displayed",
  async () => {
    const { root, workspace } = await setup();
    await put(root, ".gitignore", "cache-*/\n");
    git(root, "init", "-q");
    git(root, "add", ".gitignore");
    git(root, "commit", "-qm", "ignore caches");
    const visible = path.join(root, "cache-visible");
    await mkdir(visible);
    const prefix = Buffer.concat([Buffer.from(root + "/cache-"), Buffer.from([0xff])]);
    const legacy = (number: number) => Buffer.concat([prefix, Buffer.from(String(number))]);
    for (let start = 0; start < 9999; start += 128) {
      const count = Math.min(128, 9999 - start);
      await Promise.all(Array.from({ length: count }, (_, index) => mkdir(legacy(start + index))));
    }
    const id = workspace.id(root);
    const overlay = async () => {
      const result = await treeGit(workspace, { ids: [id], excludeGit: true });
      expect(result.git).toBe("ready");
      return result.folders[id];
    };
    expect(await overlay()).toMatchObject({ ignoredIds: [workspace.id(visible)] });
    await mkdir(legacy(9999));
    expect(await overlay()).toEqual({ changedIds: [], deleted: [] });
  },
  30_000,
);

it("matches file names and relative paths recursively without reading content or changing scope", async () => {
  const { home, root, workspace } = await setup();
  await put(root, "src/NESTED/資料.md");
  await put(root, "top.txt", "nested/資料");
  await put(home, "src/NESTED/資料-外側.md");
  await mkdir(path.join(root, "src", "NESTED", "empty"));
  const result = await searchTree(workspace, " nested\\資 ", defaultOptions);
  expect(result).toEqual({
    entries: [
      {
        id: workspace.id(path.join(root, "src", "NESTED", "資料.md")),
        name: "資料.md",
        path: path.join(root, "src", "NESTED", "資料.md"),
        displayPath: "src/NESTED/資料.md",
        directory: false,
        deleted: false,
        symlink: false,
        externalKind: null,
        changed: false,
      },
    ],
    truncated: false,
  });
  expect(await workspace.resolve(result.entries[0].id)).toBe(
    path.join(root, "src", "NESTED", "資料.md"),
  );
  expect(workspace.root).toBe(root);
  expect((await searchTree(workspace, "資", defaultOptions)).entries).toEqual(result.entries);
  expect(await searchTree(workspace, "資", { ...defaultOptions, excludeIgnored: true })).toEqual(
    result,
  );
  expect(await searchTree(workspace, " \t ", defaultOptions)).toEqual({
    entries: [],
    truncated: false,
  });
  await expect(searchTree(workspace, "x".repeat(257), defaultOptions)).rejects.toThrow("長すぎ");
});

it("does not start a new folder read when resolving its path used the remaining filter time", async () => {
  const { root, workspace } = await setup();
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  let elapsed = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  vi.mocked(opendir).mockClear();
  vi.mocked(realpath).mockImplementationOnce(async (target) => {
    const canonical = await fs.realpath(target);
    elapsed = 1800;
    return canonical;
  });
  try {
    expect(await searchTree(workspace, "note", defaultOptions)).toEqual({
      entries: [],
      truncated: true,
    });
    expect(opendir).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    vi.mocked(realpath).mockReset();
  }
  await put(root, "daily-note.txt");
  expect(await searchTree(workspace, "note", defaultOptions)).toMatchObject({
    entries: [{ name: "daily-note.txt" }],
    truncated: false,
  });
});

it("does not report an empty completed filter if the displayed top moves before enumeration", async () => {
  const { home, root } = await setup();
  await put(root, "release-note.md");
  const archived = path.join(home, "archived");
  const handle = createViewerOperation({ home, target: root }, Buffer.alloc(32));
  const search = () =>
    handle({
      op: "tree-search",
      context: { root, selected: null, diffMode: false },
      query: "note",
      excludeGit: true,
      excludeIgnored: false,
      changedOnly: false,
    });
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const baseline = await search();
  expect(baseline).toMatchObject({ entries: [{ name: "release-note.md" }], truncated: false });

  vi.mocked(opendir).mockImplementationOnce(async (...args) => {
    expect(args[0]).toBe(root);
    // The request already restored its root, but the folder moved before the first listing.
    await rename(root, archived);
    return fs.opendir(...args);
  });
  const interrupted = await search();
  expect(interrupted).toMatchObject({ entries: [], truncated: true });
  await rename(archived, root);
  expect(await search()).toEqual(baseline);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0).each([
  ["loses read permission", "EACCES", true],
  ["is moved away", "ENOENT", false],
] as const)(
  "keeps ordinary filename results and reports completeness when a queued folder %s",
  async (scenario, expectedError, truncated) => {
    const { home, root } = await setup();
    const denied = path.join(root, "archive");
    const moved = path.join(home, "moved-archive");
    await put(root, "archive/private-note.txt", "Stored notes");
    await put(root, "sibling/reports/open-note.txt", "Shared notes");
    await put(root, "top-note.txt", "Top notes");
    const server = await startServer({
      home,
      target: root,
      loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
    });
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let changed = false;
    try {
      const session = await (await fetch(server.url)).text();
      const search = async (query: string) => {
        const response = await fetch(`${server.url}/api`, {
          method: "POST",
          headers: {
            Origin: server.url,
            "X-EV-Session": session,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            op: "tree-search",
            query,
            context: { root, selected: null, diffMode: false },
            excludeGit: true,
            excludeIgnored: false,
            changedOnly: false,
          }),
        });
        expect(response.status).toBe(200);
        return (await response.json()) as ViewerOutput<"tree-search">;
      };
      const baseline = await search("note");
      expect(baseline.truncated).toBe(false);
      expect(baseline.entries.map((entry) => entry.displayPath)).toEqual([
        "archive/private-note.txt",
        "sibling/reports/open-note.txt",
        "top-note.txt",
      ]);

      vi.mocked(opendir).mockImplementation(async (...args) => {
        if (args[0] === denied && !changed) {
          // The parent listed the folder and the walk resolved it before this call.
          if (scenario === "loses read permission") await chmod(denied, 0o100);
          else await rename(denied, moved);
          changed = true;
        }
        return fs.opendir(...args);
      });
      const remaining = await search("note");
      expect(changed).toBe(true);
      await expect(fs.opendir(denied)).rejects.toMatchObject({ code: expectedError });
      expect(remaining.entries).toEqual(baseline.entries.slice(1));
      expect(remaining.truncated).toBe(truncated);
      expect(await search("private-note")).toMatchObject({ entries: [], truncated });

      if (scenario === "loses read permission") await chmod(denied, 0o500);
      else await rename(moved, denied);
      vi.mocked(opendir).mockReset();
      expect(await search("note")).toEqual(baseline);
    } finally {
      vi.mocked(opendir).mockReset();
      try {
        await server.close();
      } finally {
        if (scenario === "loses read permission") await chmod(denied, 0o700);
      }
    }
  },
);

it.skipIf(process.platform === "win32")(
  "does not visit symlinks or expose changed paths outside the scope",
  async () => {
    const { home, root, workspace } = await setup();
    await put(home, "elsewhere/hit.md");
    await put(root, "inside/hit.md");
    await symlink(path.join(home, "elsewhere"), path.join(root, "escape"));
    await symlink(path.join(root, "inside"), path.join(root, "alias"));
    await symlink(path.join(root, "inside", "hit.md"), path.join(root, "hit-alias.md"));
    await symlink(path.join(home, "missing"), path.join(root, "broken"));
    const change = (target: string, worktreeStatus: string) => ({
      path: path.join(root, target),
      indexStatus: " ",
      worktreeStatus,
    });
    const changes = [
      change("../elsewhere/hit.md", "M"),
      change("escape/hit.md", "M"),
      change("alias/hit.md", "M"),
      change("hit-alias.md", "M"),
      change("broken/deep/hit.md", "D"),
      change("removed/deep/hit.md", "D"),
      change("inside/hit.md", "M"),
    ];
    for (const changedOnly of [false, true]) {
      const options = { ...defaultOptions, changes, changedOnly };
      const result = await searchTree(workspace, "hit", options);
      expect(
        result.entries.map((entry) => [entry.displayPath, entry.changed, entry.deleted]),
      ).toEqual([
        ["inside/hit.md", true, false],
        ["removed/deep/hit.md", true, true],
      ]);
    }
  },
);

it("can find a Git-deleted file beneath a former directory that is now a regular file", async () => {
  const { root, workspace } = await setup();
  const target = path.join(root, "module", "previous", "note.txt");
  await put(root, "module", "replaced the directory");
  const status = (file: string, code: string) => ({
    path: file,
    indexStatus: " ",
    worktreeStatus: code,
  });
  const changes = [
    status(target, "D"),
    status(path.join(root, "module", "missing-note.txt"), "M"),
    status(path.join(root, "module", "added-note.txt"), "A"),
  ];
  for (const changedOnly of [false, true]) {
    const result = await searchTree(workspace, "note", { ...defaultOptions, changes, changedOnly });
    expect(result.truncated).toBe(false);
    expect(result.entries).toMatchObject([
      { id: workspace.id(target), displayPath: "module/previous/note.txt", deleted: true },
    ]);
  }
});

it.each(["modified", "deleted"] as const)(
  "marks the final %s Git match as partial if checking the path exhausts the search budget",
  async (kind) => {
    const { root, workspace } = await setup();
    const target = path.join(root, "note.txt");
    if (kind === "modified") await put(root, "note.txt");
    const options = {
      ...defaultOptions,
      changedOnly: true,
      changes: [{ path: target, indexStatus: " ", worktreeStatus: kind === "deleted" ? "D" : "M" }],
    };
    // For a deletion, the last live path check verifies its parent; for a modification, the file.
    const verified = kind === "deleted" ? root : target;
    const canonical = await realpath(verified);
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.mocked(realpath).mockImplementationOnce(async () => {
      now = 1800;
      return canonical;
    });
    try {
      expect(await searchTree(workspace, "note", options)).toEqual({
        entries: [],
        truncated: true,
      });
      expect(realpath).toHaveBeenLastCalledWith(verified);
    } finally {
      clock.mockRestore();
    }
    const retry = await searchTree(workspace, "note", options);
    expect(retry).toMatchObject({
      entries: [{ path: target, deleted: kind === "deleted" }],
      truncated: false,
    });
  },
);

it("composes ignore and changed-only filters, preserving tracked files and removed paths", async () => {
  const { home, root, workspace } = await setup();
  // Current folder is one level below the repository root, not the same root.
  git(home, "init", "-q");
  await put(root, "scoped/keep-hit.log", "original");
  await put(root, "scoped/gone/hit.log", "original");
  await put(root, "scoped/static-hit.log", "original");
  await put(root, "keep/hit.ts", "original");
  git(home, "add", ".");
  git(home, "commit", "-qm", "base");
  await put(home, ".gitignore", "*.log\ncache-deps/\n!keep-hit.log\n");
  await put(root, "scoped/.gitignore", "tmp/\n");
  await put(root, "scoped/temp-hit.log");
  await put(root, "scoped/tmp/hit.ts");
  await put(root, "cache-deps/pkg/hit.ts");
  await put(root, "scoped/work-hit.ts", "new");
  await put(root, "scoped/keep-hit.log", "modified");
  git(home, "rm", "-q", "scope/scoped/gone/hit.log");
  // Explicit synthetic status, so system filters such as CI's Git LFS do not
  // affect this search fixture. Real ignore rules are still read by Git.
  const opts = {
    ...defaultOptions,
    repo: home,
    changes: [
      { path: path.join(root, "scoped/gone/hit.log"), indexStatus: "D", worktreeStatus: " " },
      { path: path.join(root, "scoped/keep-hit.log"), indexStatus: " ", worktreeStatus: "M" },
      { path: path.join(root, "scoped/work-hit.ts"), indexStatus: "?", worktreeStatus: "?" },
    ],
  };
  expect((await searchTree(workspace, "hit", opts)).entries).toHaveLength(8);
  expect(
    (await searchTree(workspace, "hit", { ...opts, excludeIgnored: true })).entries.map((entry) => [
      entry.displayPath,
      entry.changed,
      entry.deleted,
    ]),
  ).toEqual([
    ["keep/hit.ts", false, false],
    ["scoped/gone/hit.log", true, true],
    ["scoped/keep-hit.log", true, false],
    ["scoped/static-hit.log", false, false],
    ["scoped/work-hit.ts", true, false],
  ]);
  const changed = await searchTree(workspace, "hit", {
    ...opts,
    excludeIgnored: true,
    changedOnly: true,
  });
  expect(
    changed.entries.map(({ displayPath, changed, deleted }) => [displayPath, changed, deleted]),
  ).toEqual([
    ["scoped/gone/hit.log", true, true],
    ["scoped/keep-hit.log", true, false],
    ["scoped/work-hit.ts", true, false],
  ]);
  expect(changed.truncated).toBe(false);
});

it.skipIf(process.platform === "win32")(
  "handles paths containing wildcard syntax literally",
  async () => {
    const { root, workspace } = await setup();
    git(root, "init", "-q");
    await put(root, "dir[a]/old.log");
    await put(root, "dir[a]/a.log");
    git(root, "add", ".");
    await put(root, ".gitignore", "*.log\n");
    await put(root, "dir[a]/*.log");
    await put(root, "dira/untracked.log");
    const opts = { ...defaultOptions, repo: root, excludeIgnored: true };
    expect(
      (await searchTree(workspace, ".log", opts)).entries.map((entry) => entry.displayPath),
    ).toEqual(["dir[a]/a.log", "dir[a]/old.log"]);
  },
);

it.each(["elapsed", "closed"] as const)(
  "stops issuing results within a verified Git ignore batch when the search is %s",
  async (stop) => {
    const { root, workspace } = await setup();
    git(root, "init", "-q");
    await put(root, ".gitignore", "hidden-*\n");
    for (const name of ["first-note", "second-note", "hidden-note"]) await put(root, name);
    const options = { ...defaultOptions, repo: root, excludeGit: true, excludeIgnored: true };
    const query = parseTreeQuery("note");
    const expected = ["first-note", "second-note"];
    const search = (signal?: AbortSignal) => preparedSearchTree(workspace, query, options, signal);
    expect((await search()).entries.map(({ name }) => name)).toEqual(expected);

    const controller = new AbortController();
    const id = workspace.id.bind(workspace);
    const issued = vi.spyOn(workspace, "id").mockImplementation((target) => {
      if (stop === "closed") controller.abort();
      return id(target);
    });
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (stop === "elapsed" && issued.mock.calls.length ? 1800 : 0));
    try {
      if (stop === "closed") {
        await expect(search(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
      } else {
        const result = await search();
        expect(result.truncated).toBe(true);
        expect(result.entries).toHaveLength(1);
        expect(expected).toContain(result.entries[0].name);
      }
      expect(issued).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
      issued.mockRestore();
    }
    expect((await search()).entries.map(({ name }) => name)).toEqual(expected);
  },
);

it("batches repository-relative candidates without mixing parent and submodule rules", async () => {
  const { root, workspace } = await setup();
  git(root, "init", "-q");
  await put(root, ".gitignore", "blocked-*.ts\n");
  const inner = path.join(root, "module");
  await mkdir(inner);
  git(inner, "init", "-q");
  await put(inner, ".gitignore", "hidden-*.ts\n");
  await put(inner, "blocked-hit.ts");
  git(inner, "add", ".");
  git(inner, "commit", "-qm", "nested fixture");
  const revision = git(inner, "rev-parse", "HEAD").trim();
  git(root, "update-index", "--add", "--cacheinfo", `160000,${revision},module`);
  await put(inner, "hidden-hit.ts");
  for (let count = 0; count < 70; count++) {
    await put(root, `parent-${count}/blocked-hit.ts`);
  }
  const opts = { ...defaultOptions, repo: root, excludeIgnored: true };
  expect(
    (await searchTree(workspace, "hit", opts)).entries.map((entry) => entry.displayPath),
  ).toEqual(["module/blocked-hit.ts"]);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "marks a changed-path search partial when matching evidence is unavailable, not merely missing",
  async () => {
    const { root, workspace } = await setup();
    await put(root, "shared/hit-note.txt");
    await put(root, "hit-visible.txt");
    const blocked = path.join(root, "shared", "hit-note.txt");
    const visible = path.join(root, "hit-visible.txt");
    const options = {
      ...defaultOptions,
      repo: root,
      changedOnly: true,
      changes: [blocked, visible].map((path) => ({ path, indexStatus: " ", worktreeStatus: "M" })),
    };
    await chmod(path.dirname(blocked), 0);
    try {
      await expect(lstat(blocked)).rejects.toHaveProperty("code", "EACCES");
      const partial = await searchTree(workspace, "hit", options);
      expect(partial.entries.map(({ displayPath }) => displayPath)).toEqual(["hit-visible.txt"]);
      expect(partial.truncated).toBe(true);
    } finally {
      await chmod(path.dirname(blocked), 0o700);
    }
    await unlink(blocked);
    const complete = await searchTree(workspace, "hit", options);
    expect(complete.entries.map(({ displayPath }) => displayPath)).toEqual(["hit-visible.txt"]);
    expect(complete.truncated).toBe(false);
  },
);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "keeps known changes and marks Git status incomplete when a directory cannot be read",
  async () => {
    const { home, root } = await setup();
    await put(root, "visible-note.txt", "ordinary staged edit");
    await put(root, "access/hidden-note.txt", "ordinary untracked note");
    git(root, "init", "-q");
    git(root, "add", "--", "visible-note.txt");

    const handle = createViewerOperation({ home }, Buffer.alloc(32, 7));
    const state = (await handle({ op: "state", target: root })) as ViewerOutput<"state">;
    if (!state.root) throw new Error("Missing fixture root");
    const id = state.root.id;
    const context: ViewContext = { root, selected: null, diffMode: false };
    const filters = { excludeGit: true, excludeIgnored: false, changedOnly: true };
    async function api<K extends ViewerOperation>(op: K, body: ViewerInput<NoInfer<K>>) {
      return (await handle({ op, ...body, context })) as ViewerOutput<K>;
    }

    const initial = await api("tree-search", { query: "note", ...filters });
    expect(initial.truncated).toBe(false);
    const hidden = initial.entries.find(
      ({ displayPath }) => displayPath === "access/hidden-note.txt",
    );
    const visible = initial.entries.find(({ displayPath }) => displayPath === "visible-note.txt");
    if (!hidden || !visible) throw new Error("Missing fixture matches");
    context.selected = hidden.id;

    const denied = path.join(root, "access");
    await chmod(denied, 0);
    try {
      await expect(lstat(path.join(denied, "hidden-note.txt"))).rejects.toHaveProperty(
        "code",
        "EACCES",
      );
      const partial = await api("tree-search", { query: "note", ...filters });
      expect(partial).toMatchObject({
        git: "ready",
        filters: { applied: filters, unavailable: {} },
        truncated: true,
      });
      expect(partial.entries.map(({ id }) => id)).toEqual([visible.id]);
      expect(partial).not.toHaveProperty("selected");
      expect(await api("tree-search", { query: "hidden-note", ...filters })).toMatchObject({
        entries: [],
        truncated: true,
      });
      const overlay = await api("tree-git", { ids: [id], excludeGit: true });
      expect(overlay).toMatchObject({
        git: "ready",
        gitMessage: "Gitの変更を一部確認できませんでした。アクセス権を確認してください。",
        folders: { [id]: { changedIds: [visible.id], deleted: [] } },
      });
      expect(overlay).not.toHaveProperty("selected");
      expect(await api("read", { id: visible.id })).toMatchObject({ text: "ordinary staged edit" });
    } finally {
      await chmod(denied, 0o700);
    }

    const complete = await api("tree-search", { query: "note", ...filters });
    expect(complete.entries.map(({ id }) => id)).toEqual([hidden.id, visible.id]);
    expect(complete).toMatchObject({ truncated: false, selected: { id: hidden.id } });
    expect(complete).not.toHaveProperty("gitMessage");
  },
);

it("sorts equally collated but distinct names by their original spelling after folders", () => {
  const rows = ["café.txt", "cafe\u0301.txt", "z.txt", "a.txt"].map((name) => ({
    name,
    directory: false,
  }));
  const folder = { name: "z-dir", directory: true };
  const expected = ["z-dir", "a.txt", "cafe\u0301.txt", "café.txt", "z.txt"];
  expect([folder, ...rows].sort(compareTreeEntries).map(({ name }) => name)).toEqual(expected);
  expect([...rows.toReversed(), folder].sort(compareTreeEntries).map(({ name }) => name)).toEqual(
    expected,
  );
});

it("keeps the same two Git names in the same order before and after either file is deleted", async ({
  skip,
}) => {
  const { home, root } = await setup();
  const names = ["ab.txt", "a\u00adb.txt"];
  for (const name of names) await put(root, name);
  skip((await readdir(root)).length !== 2, "This filesystem does not preserve both names.");
  git(root, "init", "-q");
  git(root, "add", "--", ".");
  git(root, "commit", "-qm", "two distinct names");
  const handle = createViewerOperation({ home }, Buffer.alloc(32, 7));
  const state = (await handle({ op: "state", target: root })) as ViewerOutput<"state">;
  if (!state.root) throw new Error("Missing fixture root");
  const id = state.root.id;
  const context: ViewContext = { root, selected: null, diffMode: false };
  const filters = { context, excludeGit: true, excludeIgnored: false, changedOnly: false };
  const listing = async () =>
    (await handle({ op: "list", id, ...filters })) as ViewerOutput<"list">;
  const expected = (await listing()).entries;
  expect(new Set(expected.map(({ name }) => name))).toEqual(new Set(names));
  for (const deleted of names) {
    git(root, "restore", "--", ".");
    await unlink(path.join(root, deleted));
    const current = await listing();
    const filtered = (await handle({
      op: "tree-search",
      query: ".txt",
      ...filters,
    })) as ViewerOutput<"tree-search">;
    const expectedIds = expected.map(({ id }) => id);
    expect(current.entries.map(({ id }) => id)).toEqual(expectedIds);
    expect(filtered.entries.map(({ id }) => id)).toEqual(expectedIds);
    expect(filtered.entries.filter((entry) => entry.deleted).map(({ name }) => name)).toEqual([
      deleted,
    ]);
    expect(filtered.truncated).toBe(false);
  }
});

it("limits large results while keeping a complete short result untruncated", async () => {
  const { root, workspace } = await setup();
  for (let i = 0; i < 170; i++) await put(root, `batch/hit-${i}.txt`);
  const large = await searchTree(workspace, "hit", defaultOptions);
  expect(large.truncated).toBe(true);
  expect(large.entries).toHaveLength(150);
  const small = await searchTree(workspace, "hit-42.txt", defaultOptions);
  expect(small.truncated).toBe(false);
  expect(small.entries).toHaveLength(1);
});

it.each([false, true])(
  "stops an abandoned filter walk rather than publishing finished results (changed only: %s)",
  async (changedOnly) => {
    const { root, workspace } = await setup();
    const files = [path.join(root, "one.txt"), path.join(root, "two.txt")];
    for (const file of files) await writeFile(file, "normal text");
    const control = new AbortController();
    const id = workspace.id.bind(workspace);
    // Cancel immediately after the first validated candidate, without relying on filesystem ordering or wall time.
    const issued = vi.spyOn(workspace, "id").mockImplementation((file) => {
      const result = id(file);
      control.abort();
      return result;
    });
    const query = parseTreeQuery(".txt");
    const opts = {
      ...defaultOptions,
      changedOnly,
      changes: files.map((file) => ({ path: file, worktreeStatus: "M", indexStatus: " " })),
    };
    try {
      await expect(
        preparedSearchTree(workspace, query, opts, control.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(issued).toHaveBeenCalledTimes(1);
    } finally {
      issued.mockRestore();
    }
    expect(
      (await preparedSearchTree(workspace, query, opts)).entries.map((entry) => entry.name),
    ).toEqual(["one.txt", "two.txt"]);
  },
);

it("allows another request to cancel a changed-only filter even when none of the paths match", async () => {
  const { root, workspace } = await setup();
  const changes = Array.from({ length: 8_192 }, (_, i) => ({
    path: path.join(root, "src", String(i), "index.ts"),
    worktreeStatus: "M",
    indexStatus: " ",
  }));
  const options = { ...defaultOptions, changes, changedOnly: true };
  const query = parseTreeQuery("not-present");
  const control = new AbortController();
  const turn = setImmediate(() => control.abort());
  try {
    await expect(
      preparedSearchTree(workspace, query, options, control.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
  } finally {
    clearImmediate(turn);
  }
  expect(await preparedSearchTree(workspace, query, options)).toEqual({
    entries: [],
    truncated: false,
  });
});

it("marks ignored directories only after Git is available and preserves tracked descendants", async () => {
  const { home, root } = await setup();
  git(root, "init", "-q");
  await put(root, ".gitignore", "/output/\n/retained/\n/source/cache/\n");
  await put(root, "output/data.txt");
  await put(root, "retained/tracked.txt");
  await put(root, "source/cache/data.txt");
  git(root, "add", ".gitignore");
  git(root, "add", "-f", "retained/tracked.txt");
  git(root, "commit", "-qm", "initial");
  const handle = createViewerOperation({ home }, Buffer.alloc(32, 17));
  async function api<K extends ViewerOperation>(op: K, body: ViewerInput<NoInfer<K>>) {
    return (await handle({
      op,
      ...body,
      context: { root, selected: null, diffMode: false },
    })) as ViewerOutput<K>;
  }
  // Viewer operations use a signed ID codec, so get the browsing IDs from the API.
  const state = await api("state", { target: root });
  const top = state.root!.id;
  const filters = { excludeGit: true, excludeIgnored: false, changedOnly: false };
  const plain = await api("list", { id: top, ...filters, phase: "plain" });
  expect(plain.entries.every(({ ignored }) => !ignored)).toBe(true);
  const source = plain.entries.find(({ name }) => name === "source")!.id;
  const output = plain.entries.find(({ name }) => name === "output")!.id;
  const child = await api("list", { id: source, ...filters, phase: "plain" });
  const overlay = await api("tree-git", { ids: [top, source], excludeGit: true });
  expect(overlay.folders[top]).toMatchObject({ ignoredIds: [output] });
  expect(overlay.folders[source]).toMatchObject({ ignoredIds: [child.entries[0]!.id] });
  const complete = await api("list", { id: top, ...filters });
  expect(complete.entries.filter(({ ignored }) => ignored).map(({ name }) => name)).toEqual([
    "output",
  ]);
  const excluded = await api("list", { id: top, ...filters, excludeIgnored: true });
  expect(excluded.entries.map(({ name }) => name)).toEqual(["retained", "source", ".gitignore"]);
});

it.each([false, true])(
  "does not start an ignore check after listing a batch folder used the time budget (filter: %s)",
  async (excludeIgnored) => {
    const { root, workspace } = await setup();
    git(root, "init", "-q");
    await put(root, ".gitignore", "/cache/\n");
    await put(root, "file.txt", "unchanged text");
    git(root, "add", ".gitignore", "file.txt");
    git(root, "commit", "-qm", "initial files");
    await put(root, "cache/tmp.txt");
    const id = workspace.id(root);
    const body = { ids: [id], excludeGit: true, excludeIgnored };
    let now = 0;
    let enumerated = false;
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(opendir).mockImplementationOnce(async (...args) => {
      const folder = await fs.opendir(...args);
      const entries = folder[Symbol.asyncIterator].bind(folder);
      vi.spyOn(folder, Symbol.asyncIterator).mockImplementation(async function* () {
        yield* entries();
        enumerated = true;
        now = 5_000;
        return undefined;
      });
      return folder;
    });
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const response = await listBatch(workspace, body);
      expect(enumerated).toBe(true);
      expect(response.git).toBe("ready");
      expect(response.filters.applied.excludeIgnored).toBe(excludeIgnored);
      const result = response.folders[id];
      if (excludeIgnored) expect(result).toEqual({ limited: true });
      else {
        expect(result).toMatchObject({
          entries: [{ name: "cache" }, { name: ".gitignore" }, { name: "file.txt" }],
        });
        if (!result || !("entries" in result)) throw new Error("Expected an ordinary listing.");
        expect(result.entries[0].ignored).toBeUndefined();
        expect(await readRegular(await workspace.resolve(result.entries[2].id), root)).toEqual(
          Buffer.from("unchanged text"),
        );
      }
    } finally {
      clock.mockRestore();
    }
    const retry = (await listBatch(workspace, body)).folders[id];
    if (excludeIgnored)
      expect(retry).toMatchObject({ entries: [{ name: ".gitignore" }, { name: "file.txt" }] });
    else expect(retry).toMatchObject({ entries: [{ name: "cache", ignored: true }, {}, {}] });
  },
);

it("reports a folder replaced by a file instead of weakening a batch ignore filter", async () => {
  const { home, root, workspace } = await setup();
  git(root, "init", "-q");
  await put(root, ".gitignore", "*.tmp\n");
  await put(root, "docs/readme.md", "original folder");
  git(root, "add", ".");
  git(root, "commit", "-qm", "initial folder");
  const folder = path.join(root, "docs");
  const id = workspace.id(folder);
  let now = 0;
  let calls = 0;
  const resolve = workspace.resolve.bind(workspace);
  const resolving = vi.spyOn(workspace, "resolve").mockImplementation(async (...args) => {
    const target = await resolve(...args);
    if (++calls === 2) {
      await rename(folder, path.join(home, "moved-docs"));
      await writeFile(folder, "replacement file");
      now = 5_000;
    }
    return target;
  });
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const result = await listBatch(workspace, {
      ids: [id],
      excludeGit: true,
      excludeIgnored: true,
    });
    expect(result.filters.applied.excludeIgnored).toBe(true);
    expect(result.folders[id]).toEqual({ error: "表示できるフォルダを選んでください。" });
  } finally {
    clock.mockRestore();
    resolving.mockRestore();
  }
  expect(await readRegular(await workspace.resolve(id), workspace.root!)).toEqual(
    Buffer.from("replacement file"),
  );
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "marks exclusion results partial until the selected folder's Git ignore rules are readable",
  async () => {
    const { home, root } = await setup();
    const folder = path.join(root, "work");
    const rules = path.join(folder, ".gitignore");
    await put(root, "work/.gitignore", "/generated-note.txt\n");
    await put(root, "work/tracked-note.txt", "source");
    await put(root, "work/generated-note.txt", "local output");
    git(root, "init", "-q");
    git(root, "add", "--", "work/.gitignore", "work/tracked-note.txt");

    const api = createViewerOperation({ home }, Buffer.alloc(32, 18));
    const context: ViewContext = { root: folder, selected: null, diffMode: false };
    const search = async (excludeIgnored: boolean) =>
      (await api({
        op: "tree-search",
        query: "note",
        excludeIgnored,
        excludeGit: true,
        changedOnly: false,
        context,
      })) as ViewerOutput<"tree-search">;
    const complete = async () => {
      expect(await search(true)).toMatchObject({
        entries: [{ displayPath: "tracked-note.txt" }],
        truncated: false,
      });
    };
    await complete();
    await chmod(rules, 0);
    try {
      const partial = await search(true);
      expect(partial.gitMessage).toContain("アクセス権");
      expect(partial.filters.applied.excludeIgnored).toBe(true);
      expect(partial.entries).toEqual(
        expect.arrayContaining([expect.objectContaining({ displayPath: "tracked-note.txt" })]),
      );
      expect(partial.truncated).toBe(true);
      expect((await search(false)).truncated).toBe(false);
    } finally {
      await chmod(rules, 0o644);
    }
    await complete();
  },
);
