import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Dirent } from "node:fs";
import {
  chmod,
  opendir,
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  rm,
  readdir,
  readFile,
  realpath,
  rename,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../src/server/workspace";
import { listBatch, listTree } from "../src/server/tree/operations";
import { listDirectory } from "../src/server/tree/directory";
import { openSearchResult, searchInRoot } from "../src/server/search/paths";
import { readRegular } from "../src/server/file/read";
import { localResource } from "../src/server/preview-resources";
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, realpath: vi.fn(fs.realpath), opendir: vi.fn(fs.opendir) };
});

const dirs: string[] = [];
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ev-scope-")));
  dirs.push(root);
  await mkdir(path.join(root, "visible"));
  await mkdir(path.join(root, "outside"));
  await writeFile(path.join(root, "visible", "file.md"), "hello");
  await writeFile(path.join(root, "outside", "secret"), "private");
  const ws = new Workspace(root);
  await ws.open(path.join(root, "visible"));
  return { root, ws };
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe("explicit scope and bounded files", () => {
  it("rejects guessed IDs, absolute paths, symlink escapes and old IDs after top changes", async () => {
    const { root, ws } = await fixture();
    const old = ws.id(path.join(root, "visible", "file.md"));
    await expect(ws.resolve("/etc/passwd")).rejects.toThrow();
    await expect(ws.resolve(ws.id(path.join(root, "outside", "secret")))).rejects.toThrow();
    await symlink(path.join(root, "outside"), path.join(root, "visible", "escape"));
    await expect(
      ws.resolve(ws.id(path.join(root, "visible", "escape", "secret"))),
    ).rejects.toThrow();
    await ws.parent();
    await expect(ws.resolve(old)).rejects.toThrow();
    expect(ws.root).toBe(root);
  });
  it("round-trips the current root for both folder entries and search results", async () => {
    const { root, ws } = await fixture();
    const top = await realpath(path.join(root, "visible"));
    expect(ws.entryPath(ws.id(top))).toBe(top);
    expect(ws.searchPath(top, ws.searchId(top, top))).toBe(top);
  });
  it("supports file entry, outside-HOME explicit targets, parent and top", async () => {
    const { root } = await fixture();
    const ws = new Workspace(path.join(root, "visible"));
    await ws.openHome();
    await ws.open(path.join(root, "outside", "secret"));
    expect(ws.selected).toBe(path.join(root, "outside", "secret"));
    expect(ws.root).toBe(path.join(root, "outside"));
    await ws.parent();
    await ws.top(ws.id(path.join(root, "visible")));
    expect(ws.root).toBe(path.join(root, "visible"));
  });
  it.skipIf(process.platform === "win32")(
    "does not redirect an explicit parent action through a replacement symlink",
    async () => {
      const { root, ws } = await fixture();
      const parent = path.join(root, "visible");
      const child = path.join(parent, "notes");
      await mkdir(child);
      await ws.open(child);
      await rename(parent, path.join(root, "archive"));
      await symlink(path.join(root, "outside"), parent, "dir");
      await expect(ws.parent()).rejects.toThrow("フォルダが変わりました。");
      expect(ws.root).toBe(child);
    },
  );
  it("search excludes .git and node_modules but directory browsing does not", async () => {
    const { root, ws } = await fixture();
    for (const excluded of [".git", "node_modules"]) {
      await mkdir(path.join(root, "visible", excluded));
      await writeFile(path.join(root, "visible", excluded, "findme"), "hidden");
    }
    await writeFile(path.join(root, "visible", "findme.md"), "found");
    const found = await searchInRoot(ws, "findme");
    expect(found.results.map((result) => result.name)).toEqual(["findme.md"]);
    const entries = await listDirectory(ws, ws.root!, []);
    expect(entries.map((entry) => entry.name)).toContain(".git");
    expect(entries.map((entry) => entry.name)).toContain("node_modules");
    await expect(ws.resolve(found.results[0].id)).rejects.toThrow();
    await openSearchResult(ws, found.results[0].id);
    expect(ws.selected).toBe(path.join(root, "visible", "findme.md"));
  });
  it("limits reads and rejects directories/symlinks outside scope", async () => {
    const { root, ws } = await fixture();
    await expect(readRegular(ws.root!, ws.root!)).rejects.toThrow();
    await expect(readRegular(path.join(root, "visible", "file.md"), ws.root!, 2)).rejects.toThrow();
    await symlink(path.join(root, "outside", "secret"), path.join(root, "visible", "leak"));
    await expect(readRegular(path.join(root, "visible", "leak"), ws.root!, 100)).rejects.toThrow();
    expect(await readFile(path.join(root, "outside", "secret"), "utf8")).toBe("private");
  });
  it("does not keep the whole read limit allocated for a small file", async () => {
    const { ws } = await fixture();
    const target = path.join(ws.root!, "file.md");
    const data = await readRegular(target, ws.root!);
    expect(data.toString("utf8")).toBe("hello");
    expect(data.buffer.byteLength).toBeLessThan(16 * 1024);
  });
  it("closes an abandoned batch directory before inspecting further entries", async () => {
    const { ws } = await fixture();
    const top = ws.root!;
    await writeFile(path.join(top, "next.md"), "second");
    const id = ws.id(top);
    const body = {
      ids: [id],
      excludeGit: true,
      excludeIgnored: false,
      changedOnly: false,
      phase: "plain",
    } as const;
    const directory = await opendir(top);
    vi.mocked(opendir).mockResolvedValueOnce(directory);
    const controller = new AbortController();
    const reason = new Error("superseded batch");
    const isDirectory = Dirent.prototype.isDirectory;
    const inspected = vi.spyOn(Dirent.prototype, "isDirectory").mockImplementation(function (
      this: Dirent,
    ) {
      controller.abort(reason);
      return isDirectory.call(this);
    });
    try {
      await expect(listBatch(ws, body, controller.signal)).rejects.toBe(reason);
      expect(inspected).toHaveBeenCalledTimes(1);
      await expect(directory.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" });
    } finally {
      inspected.mockRestore();
    }
    await expect(listBatch(ws, body)).resolves.toMatchObject({
      folders: { [id]: { entries: [{ name: "file.md" }, { name: "next.md" }] } },
    });
  });
  it.each(["plain", "complete"] as const)(
    "does not start the %s batch directory read after resolving the folder exhausts its budget",
    async (phase) => {
      const { ws } = await fixture();
      const id = ws.id(ws.root!);
      const body = phase === "plain" ? { ids: [id], phase } : { ids: [id] };
      const resolve = ws.resolve.bind(ws);
      const resolving = vi.spyOn(ws, "resolve");
      let count = 0;
      let now = 0;
      resolving.mockImplementation(async (...args) => {
        const actual = await resolve(...args);
        // A complete batch preflights the ID once before collecting its Git snapshot.
        if (++count === (phase === "plain" ? 1 : 2)) now = 5000;
        return actual;
      });
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.mocked(opendir).mockClear();
      try {
        const result = await listBatch(ws, body);
        expect(result.folders[id]).toEqual({ limited: true });
        expect(opendir).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
        resolving.mockRestore();
      }
      const retry = await listBatch(ws, body);
      expect(retry.folders[id]).toMatchObject({ entries: [{ name: "file.md" }] });
    },
  );
  it("lists ten thousand entries individually without issuing discarded batch row IDs, and refuses a larger directory", async () => {
    const { ws } = await fixture();
    const top = ws.root!;
    // file.md already exists in the fixture; keep concurrent open files bounded.
    for (let start = 0; start < 9_999; start += 128) {
      const count = Math.min(128, 9_999 - start);
      await Promise.all(
        Array.from({ length: count }, (_, i) => writeFile(path.join(top, `file-${start + i}`), "")),
      );
    }
    const id = ws.id(top);
    expect((await listTree(ws, { id, phase: "plain" })).entries).toHaveLength(10_000);
    const issued = vi.spyOn(ws, "id");
    try {
      const batch = await listBatch(ws, { ids: [id], phase: "plain" });
      expect(batch.folders[id]).toEqual({ limited: true });
      expect(issued.mock.calls.length).toBe(0);
    } finally {
      issued.mockRestore();
    }
    await writeFile(path.join(top, "last.txt"), "");
    await expect(listDirectory(ws, top, [])).rejects.toThrow("1万件を超える");
    if (process.platform === "linux") {
      // Being unrepresentable in the viewer does not exempt a real entry from the walk budget.
      await rename(
        path.join(top, "last.txt"),
        Buffer.concat([Buffer.from(top + "/"), Buffer.from([0xff])]),
      );
      await expect(listDirectory(ws, top, [])).rejects.toThrow("1万件を超える");
    }
  });
  it("applies the folder limit to both live files and Git-deleted entries", async () => {
    const { ws } = await fixture();
    const top = ws.root!;
    const deleted = (name: string) => ({
      path: path.join(top, name),
      indexStatus: "D",
      worktreeStatus: " ",
    });
    const changes = [
      deleted("file.md"), // A live file recreated at a Git-deleted path counts once.
      ...Array.from({ length: 9_999 }, (_, i) => deleted("archived-" + i + ".md")),
    ];
    const entries = await listDirectory(ws, top, changes);
    expect(entries).toHaveLength(10_000);
    expect(entries.find(({ name }) => name === "file.md")).toMatchObject({
      changed: true,
      deleted: false,
    });
    await expect(listDirectory(ws, top, [...changes, deleted("last.md")])).rejects.toThrow(
      "1万件を超える",
    );
  });
  it("resolves local raster only inside scope, never external URLs or SVG", async () => {
    const { root, ws } = await fixture();
    await writeFile(path.join(root, "visible", "style.css"), "body {color:red}");
    const id = ws.id(path.join(root, "visible", "file.md"));
    await expect(localResource(ws, id, "style.css")).rejects.toThrow();
    await writeFile(path.join(root, "visible", "pic.png"), "image bytes");
    expect((await localResource(ws, id, "pic.png")).mime).toBe("image/png");
    expect((await localResource(ws, id, "pic.png?size=large#figure")).mime).toBe("image/png");
    for (const reference of [
      "https://example.com/x",
      "//example.com/x",
      "/etc/passwd",
      "../outside/secret",
      "%2fetc/passwd",
      "data:image/svg+xml,x",
      "\\outside",
    ])
      await expect(localResource(ws, id, reference)).rejects.toThrow();
    await writeFile(path.join(root, "visible", "x.svg"), "<svg/>");
    await expect(localResource(ws, id, "x.svg")).rejects.toThrow();
  });
});

it("rejects a missing Git path when its ancestor is replaced by an out-of-scope symlink", async () => {
  const { root, ws } = await fixture();
  const folder = path.join(root, "visible", "nested");
  await mkdir(folder);
  const id = ws.id(path.join(folder, "missing", "deleted.txt"));
  expect(await ws.resolve(id, true)).toBe(path.join(folder, "missing", "deleted.txt"));
  await rename(folder, path.join(root, "visible", "old-nested"));
  await symlink(path.join(root, "outside"), folder);
  await expect(ws.resolve(id, true)).rejects.toThrow("表示範囲外");
});

it("revalidates a search result when an ancestor changes into a symlink outside the top", async () => {
  const { root, ws } = await fixture();
  const top = path.join(root, "visible");
  const nested = path.join(top, "nested");
  await mkdir(nested);
  await writeFile(path.join(nested, "report.txt"), "public");
  await writeFile(path.join(root, "outside", "report.txt"), "private");
  const found = await searchInRoot(ws, "report");
  expect(found.results).toHaveLength(1);
  await rename(nested, path.join(top, "old-nested"));
  await symlink(path.join(root, "outside"), nested);
  await expect(openSearchResult(ws, found.results[0].id)).rejects.toThrow(
    "検索結果のパスが変わりました",
  );
  expect(ws.root).toBe(top);
  expect(ws.selected).toBeNull();
});

it("binds search results to the current top without a server-side result map", async () => {
  const { ws, root } = await fixture();
  expect((await searchInRoot(ws, "secret")).results).toEqual([]);
  await ws.parent();
  const found = await searchInRoot(ws, "secret");
  expect(found.results).toHaveLength(1);
  expect(found.results[0].displayPath).toBe(path.join("outside", "secret"));
  expect((await searchInRoot(ws, "x")).results).toEqual([]);
  await expect(searchInRoot(ws, "x".repeat(257))).rejects.toThrow();
  await expect(openSearchResult(ws, ws.id(ws.root!))).rejects.toThrow(); // entry and search domains differ
  await expect(openSearchResult(ws, `${found.results[0].id}x`)).rejects.toThrow();
  await openSearchResult(ws, found.results[0].id);
  expect(ws.selected).toBe(path.join(root, "outside", "secret"));
  await expect(openSearchResult(ws, found.results[0].id)).rejects.toThrow("表示範囲から外れました");
});
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "labels accessible filename matches as partial until every folder can be read",
  async () => {
    const { ws } = await fixture();
    const blocked = path.join(ws.root!, "reports");
    await mkdir(blocked);
    await writeFile(path.join(blocked, "report-file.md"), "");
    await chmod(blocked, 0);
    try {
      await expect(readdir(blocked)).rejects.toHaveProperty("code", "EACCES");
      const partial = await searchInRoot(ws, "file.md");
      expect(partial.results.map(({ name }) => name)).toEqual(["file.md"]);
      expect(partial.truncated).toBe(true);
      expect(await searchInRoot(ws, "not-present")).toEqual({ results: [], truncated: true });
    } finally {
      await chmod(blocked, 0o700);
    }
    const complete = await searchInRoot(ws, "file.md");
    expect(complete.results.map(({ name }) => name).sort()).toEqual(["file.md", "report-file.md"]);
    expect(complete.truncated).toBe(false);
  },
);

it("does not open a directory if resolving it consumes the filename-search budget", async () => {
  const { ws } = await fixture();
  if (!ws.root) throw new Error("Expected an open fixture root.");
  const canonicalRoot = await realpath(ws.root);
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.mocked(opendir).mockClear();
  vi.mocked(realpath)
    .mockClear()
    .mockImplementationOnce(async () => {
      now = 1800;
      return canonicalRoot;
    });
  try {
    await expect(searchInRoot(ws, "file")).resolves.toEqual({ results: [], truncated: true });
    expect(realpath).toHaveBeenCalledWith(canonicalRoot);
    expect(opendir).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("does not publish a filename match delivered after the directory-read deadline", async () => {
  const { ws } = await fixture();
  vi.mocked(opendir).mockClear();
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (vi.mocked(opendir).mock.calls.length > 0 ? 1800 : 0));
  const sign = vi.spyOn(ws, "searchId");
  try {
    await expect(searchInRoot(ws, "file")).resolves.toEqual({ results: [], truncated: true });
    expect(opendir).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
  } finally {
    sign.mockRestore();
    clock.mockRestore();
  }
  const retry = await searchInRoot(ws, "file");
  expect(retry.results.map(({ name }) => name)).toEqual(["file.md"]);
  expect(retry.truncated).toBe(false);
});

it("reports a time-truncated search even when interrupted in the last directory", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ev-search-limit-"));
  dirs.push(home);
  await writeFile(path.join(home, "entry-one.txt"), "one");
  await writeFile(path.join(home, "entry-two.txt"), "two");
  const ws = new Workspace(home);
  await ws.openHome();
  const firstMatch = vi.spyOn(ws, "searchId");
  const wall = vi
    .spyOn(Date, "now")
    .mockImplementation(() => (firstMatch.mock.calls.length ? 0 : 60_000));
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (firstMatch.mock.calls.length ? 1800 : 0));
  try {
    const result = await searchInRoot(ws, "entry");
    expect(result.results).toHaveLength(1);
    expect(result.truncated).toBe(true);
  } finally {
    clock.mockRestore();
    wall.mockRestore();
    firstMatch.mockRestore();
  }
});

it("enforces the search time budget even for directories containing only excluded symlinks", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ev-search-symlinks-"));
  dirs.push(home);
  await symlink(home, path.join(home, "link-one"));
  await symlink(home, path.join(home, "link-two"));
  const ws = new Workspace(home);
  await ws.openHome();
  const inspected = vi.spyOn(Dirent.prototype, "isSymbolicLink");
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (inspected.mock.calls.length ? 1800 : 0));
  try {
    const result = await searchInRoot(ws, "link");
    expect(result.results).toEqual([]);
    expect(result.truncated).toBe(true);
  } finally {
    clock.mockRestore();
    inspected.mockRestore();
  }
});

it.skipIf(process.platform === "win32")(
  "keeps only openable files and folders in path search when a local tool has a named pipe",
  async () => {
    const { ws } = await fixture();
    const visible = ws.root!;
    await writeFile(path.join(visible, "service.txt"), "configuration");
    await mkdir(path.join(visible, "service-docs"));
    execFileSync("mkfifo", [path.join(visible, "service.fifo")]);
    const { results, truncated } = await searchInRoot(ws, "service");
    expect(truncated).toBe(false);
    expect(results.map(({ name }) => name).sort()).toEqual(["service-docs", "service.txt"]);
    const file = results.find(({ name }) => name === "service.txt")!;
    await openSearchResult(ws, file.id);
    expect(ws.selected).toBe(path.join(visible, "service.txt"));
  },
);
