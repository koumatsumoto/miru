import { afterEach, expect, it, vi } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { searchContents } from "../src/server/content-search";
import { readContent } from "../src/server/file/read";
import { searchInRoot } from "../src/server/search/paths";
import * as directories from "../src/server/directory-names";
import * as gitInventory from "../src/server/search/git-inventory";
import { checkoutEnvironment } from "../src/server/git-environment";
import { parseTreeQuery, searchTree } from "../src/server/tree-search";
import { createViewerOperation } from "../src/server/viewer-operations";
import { Workspace } from "../src/server/workspace";
import type { ContentSearch } from "../src/shared/viewer-api";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function fixture() {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-body-search-")));
  homes.push(home);
  const root = path.join(home, "scope");
  await mkdir(root);
  const workspace = new Workspace(home);
  await workspace.open(root);
  return { home, root, workspace };
}

async function put(root: string, name: string, contents: string | Buffer) {
  const target = path.join(root, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
}

function fixtureGitEnvironment() {
  return {
    ...checkoutEnvironment(),
    GIT_CONFIG_COUNT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: os.devNull,
  };
}

function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], {
    env: fixtureGitEnvironment(),
    encoding: "utf8",
  });
}

function addIndexEntries(root: string, rows: readonly string[]) {
  execFileSync("git", ["-C", root, "update-index", "--index-info"], {
    env: fixtureGitEnvironment(),
    input: rows.join(""),
  });
}

it("searches literal Unicode text, counts CRLF lines like the code pane, and produces one hit per line", async () => {
  const { root, home, workspace } = await fixture();
  await put(home, "outside.txt", "資料ABC");
  await put(root, "資料abc-path.txt", "this file name is not a body match");
  await put(root, "nested/空 白.txt", "no\r\n資料ABC 資料ABC\r\n\r\n資料aBc[*]");
  expect(await searchContents(workspace, "  資料abc ")).toEqual({
    results: [2, 4].map((line) => ({
      line,
      id: workspace.searchId(root, path.join(root, "nested", "空 白.txt")),
      displayPath: "nested/空 白.txt",
      snippet: line === 2 ? "資料ABC 資料ABC" : "資料aBc[*]",
    })),
    truncated: false,
  });
  expect((await searchContents(workspace, "[*]")).results.map(({ line }) => line)).toEqual([4]);
  expect(await searchContents(workspace, " ")).toEqual({ results: [], truncated: false });
  await expect(searchContents(workspace, "x".repeat(257))).rejects.toThrow("256");
  await expect(searchContents(workspace, "two\nlines")).rejects.toThrow("1行");
});

it.each(["ordinary folder", "Git worktree"] as const)(
  "keeps local variable files out of full text but available by name in a %s",
  async (scope) => {
    const { root, workspace } = await fixture();
    const excluded = [
      ".dev.vars",
      ".DEV.VARS.local",
      ".dev.vars.example",
      ".dev.vars-backup",
      ".dev.vars_old",
      ".env.example",
    ];
    for (const name of [...excluded, ".dev.varsity"]) await put(root, name, "FixtureMarker");
    if (scope === "Git worktree") {
      git(root, "init", "-q");
      git(root, "add", "--", ".dev.vars", ".dev.vars.example", ".env.example");
    }
    vi.mocked(open).mockClear();
    const body = await searchContents(workspace, "FixtureMarker");
    expect(body.truncated).toBe(false);
    expect(body.results.map(({ displayPath }) => displayPath)).toEqual([".dev.varsity"]);
    const opened = vi.mocked(open).mock.calls.map(([target]) => String(target));
    expect(opened).toContain(path.join(root, ".dev.varsity"));
    for (const name of excluded) expect(opened).not.toContain(path.join(root, name));

    const names = await searchInRoot(workspace, ".dev.vars");
    const chosen = names.results.find(({ displayPath }) => displayPath === ".dev.vars");
    if (!chosen) throw new Error("Expected the explicitly searched filename");
    const selected = workspace.searchPath(root, chosen.id);
    expect((await readContent(selected, root)).text).toBe("FixtureMarker");
  },
);

it.each(["ordinary folder", "Git worktree"] as const)(
  "distinguishes the package cache from similarly named sibling sources in a %s",
  async (scope) => {
    const { root, workspace } = await fixture();
    const readable = [
      "project/.nuget/packages-local/a.txt",
      "project/sources/packages/a.txt",
      "project/sources/packages/b.txt",
      "project/sources/packages/node_modules", // An ordinary file, not an installed directory.
    ];
    const excluded = [
      "project/.nuget/packages/a.txt",
      "project/.nuget/packages/b.txt",
      "project/sources/packages/.env.local",
      "project/vendor/.venv/lib/a.txt",
    ];
    for (const name of [...readable, ...excluded]) await put(root, name, "FixtureMarker");
    if (scope === "Git worktree") {
      git(root, "init", "-q");
      git(root, "add", "-f", "--", "project");
    }
    vi.mocked(open).mockClear();
    const found = await searchContents(workspace, "FixtureMarker");
    expect(found.truncated).toBe(false);
    expect(found.results.map(({ displayPath }) => displayPath).sort()).toEqual(readable);
    const opened = vi.mocked(open).mock.calls.map(([target]) => String(target));
    for (const name of excluded) expect(opened).not.toContain(path.join(root, name));
  },
);

it("distinguishes an excluded top folder from a completed search with no matches", async () => {
  const { root, workspace } = await fixture();
  for (const folder of [
    "node_modules/pkg",
    ".venv/lib",
    ".nuget/packages/lib",
    ".env.test/nested",
  ]) {
    const file = path.join(folder, "example.txt");
    await put(root, file, "VisibleMarker");
    await workspace.open(path.join(root, folder));
    vi.mocked(open).mockClear();
    expect(await searchContents(workspace, "VisibleMarker")).toEqual({
      results: [],
      truncated: false,
      skipped: "excluded-root",
    });
    expect(open).not.toHaveBeenCalled();
  }

  await put(root, ".venv-example/example.txt", "VisibleMarker");
  await workspace.open(path.join(root, ".venv-example"));
  expect(await searchContents(workspace, "NotPresent")).toEqual({ results: [], truncated: false });
  expect((await searchContents(workspace, "VisibleMarker")).results).toHaveLength(1);
});

it("stops a cancelled filename walk without checking the remaining matches", async () => {
  const { root, workspace } = await fixture();
  for (const folder of ["a", "b", "c"]) await put(root, folder + "/report.txt", "");
  const cancel = new AbortController();
  const identify = workspace.searchId.bind(workspace);
  const issued = vi.spyOn(workspace, "searchId").mockImplementation((scope, target) => {
    cancel.abort();
    return identify(scope, target);
  });
  const partial = await searchInRoot(workspace, "report", cancel.signal);
  expect(partial.truncated).toBe(true);
  expect(partial.results).toHaveLength(1);
  expect(issued).toHaveBeenCalledTimes(1);
  expect(await searchInRoot(workspace, "report", cancel.signal)).toEqual({
    results: [],
    truncated: true,
  });
  issued.mockRestore();
  const fresh = await searchInRoot(workspace, "report");
  expect(fresh.truncated).toBe(false);
  expect(fresh.results).toHaveLength(3);
});

it("finds name and portable path matches without reading file bodies or descending into dependencies", async () => {
  const { root, workspace } = await fixture();
  await put(root, "Area/Module/計画.txt", "only text marker");
  await put(root, "Area/Module/nested.txt", "only text marker");
  await put(root, "Area/node_modules/pkg/計画.txt", "only text marker");
  await put(root, "unrelated/file.txt", "Area/Module/計画.txt");
  vi.mocked(open).mockClear();

  for (const query of ["計画", "AREA/Module/計画", "AREA\\Module\\計画"]) {
    const result = await searchInRoot(workspace, query);
    expect(result.truncated).toBe(false);
    expect(
      result.results.map(({ displayPath, id, directory }) => [
        displayPath,
        workspace.searchPath(root, id),
        directory,
      ]),
    ).toEqual([
      [
        path.join("Area", "Module", "計画.txt"),
        path.join(root, "Area", "Module", "計画.txt"),
        false,
      ],
    ]);
  }
  const dependencies = await searchInRoot(workspace, "node_modules");
  expect(dependencies.results.map(({ name, directory }) => [name, directory])).toEqual([
    ["node_modules", true],
  ]);
  expect(open).not.toHaveBeenCalled();
});

it("stops signing file name results at the display limit and marks the list as partial", async () => {
  const { root, workspace } = await fixture();
  for (let i = 0; i <= 100; i++) await put(root, `match-${i}.txt`, "");
  const issued = vi.spyOn(workspace, "searchId");
  const { results, truncated } = await searchInRoot(workspace, "match");
  expect(truncated).toBe(true);
  expect(new Set(results.map(({ id }) => id)).size).toBe(100);
  expect(issued).toHaveBeenCalledTimes(100);
});

it("matches all Greek sigma forms in names and text without rewriting the source", async () => {
  const { root, workspace } = await fixture();
  const first = "ΛΟΓΟΣ 2026.txt";
  const second = "ΛΟΓΟΣ.txt";
  await put(root, first, "not a hit\r\nΛΟΓΟΣ 2026\r\n");
  await put(root, second, "not a hit\r\nλογοσ.\r\n");
  const options = { repo: null, changes: [], excludeIgnored: false, changedOnly: false };

  for (const needle of ["ΛΟΓΟΣ", "λογοσ", "λογος", "λογοζ"]) {
    const misses = needle === "λογοζ";
    const paths = misses ? [] : [first, second];
    const body = await searchContents(workspace, needle);
    const header = await searchInRoot(workspace, needle);
    const tree = await searchTree(workspace, parseTreeQuery(needle), options);
    expect([body.truncated, header.truncated, tree.truncated]).toEqual([false, false, false]);
    expect(header.results.map(({ displayPath }) => displayPath).sort()).toEqual(paths);
    expect(tree.entries.map(({ displayPath }) => displayPath).sort()).toEqual(paths);
    const hits = body.results.map(({ displayPath, line, snippet }) => [displayPath, line, snippet]);
    expect(hits.sort()).toEqual(
      misses
        ? []
        : [
            [first, 2, "ΛΟΓΟΣ 2026"],
            [second, 2, "λογοσ."],
          ],
    );
  }
});

it("uses consistent locale-neutral matching for ASCII case in Unicode names and text", async () => {
  const { root, workspace } = await fixture();
  const name = "INDEX_資料.txt";
  await put(root, name, "INDEX 資料");

  const header = await searchInRoot(workspace, "index");
  const tree = await searchTree(workspace, parseTreeQuery("index"), {
    repo: null,
    changes: [],
    excludeIgnored: false,
    changedOnly: false,
  });
  const body = await searchContents(workspace, "index");

  expect(header.results.map(({ displayPath }) => displayPath)).toEqual([name]);
  expect(tree.entries.map(({ displayPath }) => displayPath)).toEqual([name]);
  expect(body.results.map(({ snippet }) => snippet)).toEqual(["INDEX 資料"]);
});

it("counts bare CR in search and confines snippets to the matching source line", async () => {
  const { root, workspace } = await fixture();
  const filename = "bare-cr.txt";
  await put(root, filename, "x".repeat(200) + "\rNeedle 🐈\r\rmore needle text\r");
  const id = workspace.searchId(root, path.join(root, filename));
  expect(await searchContents(workspace, "needle")).toEqual({
    results: [
      { id, displayPath: filename, line: 2, snippet: "Needle 🐈" },
      { id, displayPath: filename, line: 4, snippet: "more needle text" },
    ],
    truncated: false,
  });
});

it("requires two original Unicode code points for both name and full-text search", async () => {
  const { root, workspace } = await fixture();
  const name = "𠮷野-İz-か\u3099.txt";
  await put(root, name, name);
  for (const search of [searchInRoot, searchContents]) {
    for (const single of [" 𠮷 ", "İ", "か"]) {
      expect(await search(workspace, single)).toEqual({ results: [], truncated: false });
    }
    // A combining mark is a second code point, not a normalization instruction.
    for (const pair of [" 𠮷野 ", "İz", "か\u3099"]) {
      expect((await search(workspace, pair)).results.map(({ displayPath }) => displayPath)).toEqual(
        [name],
      );
    }
    await expect(search(workspace, "x".repeat(257))).rejects.toThrow();
  }
});

it("folds case without composing mixed Japanese and accented names or whole-line excerpts", async () => {
  const { root, workspace } = await fixture();
  const decomposed = "Cafe\u0301 日本語";
  const composed = "Café 日本語";
  const filename = decomposed + ".txt";
  const shortLine = "  " + composed + "  ";
  await put(
    root,
    filename,
    "冒頭\r\n" + "前".repeat(80) + decomposed + "後".repeat(200) + "\r" + shortLine + "\n末尾",
  );
  const opts = { repo: null, changes: [], excludeIgnored: false, changedOnly: false };
  const completeExcerpt =
    "…" + "前".repeat(36) + decomposed + "後".repeat(124 - decomposed.length) + "…";
  for (const [query, expectedNames, line, snippet] of [
    ["CAFE\u0301 日本語", [filename], 2, completeExcerpt],
    ["CAFÉ 日本語", [], 3, shortLine],
  ] as const) {
    const names = await searchInRoot(workspace, query);
    const tree = await searchTree(workspace, parseTreeQuery(query), opts);
    const body = await searchContents(workspace, query);
    expect([names.truncated, tree.truncated, body.truncated]).toEqual([false, false, false]);
    expect(names.results.map(({ displayPath }) => displayPath)).toEqual(expectedNames);
    expect(tree.entries.map(({ displayPath }) => displayPath)).toEqual(expectedNames);
    expect(
      body.results.map(({ displayPath, line, snippet }) => [displayPath, line, snippet]),
    ).toEqual([[filename, line, snippet]]);
  }
});

it("limits the original search text, not its expanded case-folded spelling", async () => {
  const { root, workspace } = await fixture();
  // Both filesystem components stay short; each dotted capital I folds to two UTF-16 units.
  const name = "İ".repeat(64) + "/" + "İ".repeat(65) + ".txt";
  const boundary = "İ" + "x".repeat(255);
  await put(root, name, name.toLowerCase() + "\n" + boundary.toLowerCase());
  const options = { repo: null, changes: [], excludeIgnored: false, changedOnly: false };
  for (const [query, paths, lines] of [
    [name, [name], [1]],
    ["  " + boundary + "  ", [], [2]],
  ] as const) {
    expect((await searchInRoot(workspace, query)).results.map((hit) => hit.displayPath)).toEqual(
      paths.map((file) => path.normalize(file)),
    );
    expect(
      (await searchTree(workspace, parseTreeQuery(query), options)).entries.map(
        (hit) => hit.displayPath,
      ),
    ).toEqual(paths);
    expect((await searchContents(workspace, query)).results.map((hit) => hit.line)).toEqual(lines);
  }
  // The same 257-unit spelling is rejected when it is the actual input.
  const over = boundary.toLowerCase();
  await expect(searchInRoot(workspace, over)).rejects.toThrow("長すぎ");
  expect(() => parseTreeQuery(over)).toThrow("長すぎ");
  await expect(searchContents(workspace, over)).rejects.toThrow("256");
});

it("keeps each matching body paired with its file and line after another file is skipped", async () => {
  const { root, workspace } = await fixture();
  await put(root, "a.txt", "Marker on first");
  await put(root, "b.dat", Buffer.from("Marker\0"));
  await put(root, "nested/c.txt", "line one\nMarker on second");
  const { results } = await searchContents(workspace, "Marker");
  expect(
    results
      .map(({ displayPath, id, line, snippet }) => [
        displayPath,
        workspace.searchPath(root, id),
        line,
        snippet,
      ])
      .sort(),
  ).toEqual([
    ["a.txt", path.join(root, "a.txt"), 1, "Marker on first"],
    ["nested/c.txt", path.join(root, "nested", "c.txt"), 2, "Marker on second"],
  ]);
});

it("issues one openable search ID per matching file regardless of its number of matching lines", async () => {
  const { root, workspace } = await fixture();
  await put(root, "many.txt", "Marker\n".repeat(148));
  await put(root, "one.txt", "skipped line\nMarker");
  await put(root, "none.txt", "unrelated");
  const issued = vi.spyOn(workspace, "searchId");
  const { results, truncated } = await searchContents(workspace, "Marker");
  expect(results).toHaveLength(149);
  expect(truncated).toBe(false);
  expect(issued.mock.calls.map(([, target]) => path.basename(target)).sort()).toEqual([
    "many.txt",
    "one.txt",
  ]);
  expect(
    results.every((row) => workspace.searchPath(root, row.id) === path.join(root, row.displayPath)),
  ).toBe(true);
});

it("honors the top folder in a Git worktree and skips ignored, tracked secret, dependency and binary bodies", async () => {
  const { root, home, workspace } = await fixture();
  git(home, "init", "-q");
  await put(home, ".gitignore", "ignored/\n");
  await put(home, "other.txt", "ContentMarker");
  await put(root, "code.ts", "one\nContentMarker");
  await put(root, "new.txt", "ContentMarker");
  await put(root, "ignored/cache.txt", "ContentMarker");
  await put(root, ".env.local", "ContentMarker");
  await put(root, ".ENV", "ContentMarker");
  await put(root, "node_modules/pkg/index.js", "ContentMarker");
  await put(root, ".venv/lib/code.py", "ContentMarker");
  await put(root, ".nuget/packages/folder/manifest.txt", "ContentMarker");
  await put(root, "opaque", Buffer.from("ContentMarker\0"));
  await put(root, "oversize.txt", "ContentMarker".repeat(55_000));
  git(home, "add", "scope/code.ts", "scope/.env.local");
  const inventory = await gitInventory.searchWorktreePaths(root, AbortSignal.timeout(1_000));
  if (!inventory) throw new Error("Expected the Git worktree inventory");
  expect(inventory.incomplete).toBe(false);
  const paths = [...inventory.paths];
  expect(paths).toContain("code.ts");
  expect(paths).not.toContain("node_modules/pkg/index.js");
  expect(paths).not.toContain(".venv/lib/code.py");
  expect(paths).not.toContain(".nuget/packages/folder/manifest.txt");
  const result = await searchContents(workspace, "ContentMarker");
  expect(result.truncated).toBe(false);
  expect(result.results.map(({ displayPath }) => displayPath).sort()).toEqual([
    "code.ts",
    "new.txt",
  ]);
});

it.skipIf(process.platform === "win32")(
  "does not read linked file or directory content, or open a replaced search result",
  async () => {
    const { root, home, workspace } = await fixture();
    await put(home, "secret.txt", "ContentMarker");
    await put(root, "actual.txt", "ContentMarker");
    await symlink(path.join(home, "secret.txt"), path.join(root, "linked.txt"));
    await symlink(path.join(home), path.join(root, "linked-loading"), "dir");
    const { results } = await searchContents(workspace, "ContentMarker");
    expect(results.map(({ displayPath }) => displayPath)).toEqual(["actual.txt"]);
    await rename(path.join(root, "actual.txt"), path.join(root, "moved.txt"));
    await symlink(path.join(home, "secret.txt"), path.join(root, "actual.txt"));
    // Reuse the same ID key, just as an HTTP request does.
    const operation = createViewerOperation({ home }, Buffer.alloc(32, 11));
    const context = { root, selected: null, diffMode: false };
    const detached = new Workspace(home, Buffer.alloc(32, 11));
    const id = detached.searchId(root, path.join(root, "actual.txt"));
    await expect(
      operation({ op: "openSearch", context, id, location: { from: 1, to: 1 } }),
    ).rejects.toThrow("パスが変わりました");
  },
);

it("finds the final UTF-8 line at the per-file byte limit without opening a larger file", async () => {
  const { root, home } = await fixture();
  const limit = 512 * 1024;
  const ending = Buffer.from("\r\n資料🐈");
  for (const [name, length] of [
    ["below.txt", limit - 1],
    ["exact.txt", limit],
    ["above.txt", limit + 1],
  ] as const) {
    await put(root, name, Buffer.concat([Buffer.alloc(length - ending.length, 0x61), ending]));
  }
  vi.mocked(open).mockClear();
  const operation = createViewerOperation({ home }, Buffer.alloc(32));
  const context = { root, selected: null, diffMode: false };
  const { results, truncated } = (await operation({
    op: "content-search",
    query: "資料🐈",
    context,
  })) as ContentSearch;

  expect(truncated).toBe(false);
  expect(results.map(({ displayPath }) => displayPath).sort()).toEqual(["below.txt", "exact.txt"]);
  expect(vi.mocked(open).mock.calls.map(([target]) => String(target))).not.toContain(
    path.join(root, "above.txt"),
  );
  for (const hit of results) {
    expect([hit.line, hit.snippet]).toEqual([2, "資料🐈"]);
    await expect(
      operation({ op: "openSearch", context, id: hit.id, location: { from: 2, to: 2 } }),
    ).resolves.toMatchObject({ selected: { name: hit.displayPath }, location: { from: 2, to: 2 } });
  }
});

it("reuses root-bound search IDs and the existing one-time opening hint", async () => {
  const { home, root } = await fixture();
  await put(root, "docs/README.md", "intro\nLineMarker\n");
  const operation = createViewerOperation({ home }, Buffer.alloc(32, 12));
  const context = { root, selected: null, diffMode: true };
  const pathOnly = await operation({ op: "search", context, query: "LineMarker" });
  expect(pathOnly).toMatchObject({ results: [] });
  const { results } = (await operation({
    op: "content-search",
    context,
    query: "LineMarker",
  })) as ContentSearch;
  expect(results).toHaveLength(1);
  const id = results[0].id;
  await expect(
    operation({
      op: "openSearch",
      context,
      id,
      location: { from: 2, to: 2 },
    }),
  ).resolves.toMatchObject({
    selected: { name: "README.md" },
    diffMode: false,
    location: { from: 2, to: 2 },
  });
  await expect(operation({ op: "openSearch", context, id })).resolves.not.toHaveProperty(
    "location",
  );
  await expect(
    operation({
      op: "openSearch",
      context,
      id,
      location: { from: 1, to: 2 },
    }),
  ).rejects.toThrow("行番号");
  await expect(
    operation({
      op: "openSearch",
      context: { ...context, root: home },
      id,
      location: { from: 2, to: 2 },
    }),
  ).rejects.toThrow("範囲");
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "reports a partial search when a regular file cannot be read, without discarding visible matches",
  async () => {
    const { home, root } = await fixture();
    const blocked = path.join(root, "unreadable.txt");
    await put(root, "unreadable.txt", "SearchMarker");
    await put(root, "readable.txt", "SearchMarker");
    const operation = createViewerOperation({ home }, Buffer.alloc(32, 12));
    const request = {
      op: "content-search",
      context: { root, selected: null, diffMode: false },
      query: "SearchMarker",
    };
    await chmod(blocked, 0);
    try {
      await expect(readFile(blocked)).rejects.toHaveProperty("code", "EACCES");
      const partial = (await operation(request)) as ContentSearch;
      expect(partial.results.map(({ displayPath }) => displayPath)).toEqual(["readable.txt"]);
      expect(partial.truncated).toBe(true);
    } finally {
      await chmod(blocked, 0o600);
    }
    const complete = (await operation(request)) as ContentSearch;
    expect(complete.results.map(({ displayPath }) => displayPath).sort()).toEqual([
      "readable.txt",
      "unreadable.txt",
    ]);
    expect(complete.truncated).toBe(false);
  },
);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "keeps queued and sibling matches when a folder cannot be read",
  async () => {
    const { root, workspace } = await fixture();
    const blocked = path.join(root, "blocked");
    await put(root, "top.txt", "SearchMarker");
    await put(root, "blocked/private.txt", "SearchMarker");
    await put(root, "reports/readable.txt", "SearchMarker");
    await chmod(blocked, 0);
    try {
      const result = await searchContents(workspace, "SearchMarker");
      expect(result.results.map(({ displayPath }) => displayPath).sort()).toEqual([
        "reports/readable.txt",
        "top.txt",
      ]);
      expect(result.truncated).toBe(true);
    } finally {
      await chmod(blocked, 0o700);
    }
  },
);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "labels readable matches as partial when Git cannot list an untracked folder",
  async () => {
    const { root, workspace } = await fixture();
    const blocked = path.join(root, "blocked");
    git(root, "init", "-q");
    await put(root, ".gitignore", "*.ignored\n");
    await put(root, "readable.txt", "SearchMarker");
    await put(root, "blocked/archive.txt", "SearchMarker");
    await put(root, "scratch.ignored", "SearchMarker");
    await chmod(blocked, 0);
    try {
      await expect(readFile(path.join(blocked, "archive.txt"))).rejects.toHaveProperty(
        "code",
        "EACCES",
      );
      const partial = await searchContents(workspace, "SearchMarker");
      expect(partial.results.map(({ displayPath }) => displayPath)).toEqual(["readable.txt"]);
      expect(partial.truncated).toBe(true);
    } finally {
      await chmod(blocked, 0o700);
    }
    const complete = await searchContents(workspace, "SearchMarker");
    expect(complete.results.map(({ displayPath }) => displayPath).sort()).toEqual([
      "blocked/archive.txt",
      "readable.txt",
    ]);
    expect(complete.truncated).toBe(false);
  },
);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "does not mark Git search partial when only excluded directories cannot be read",
  async () => {
    const { home, root } = await fixture();
    git(root, "init", "-q");
    const excluded = ["notes/.DEV.VARS-test", "notes/.dev.vars", "notes/.ENV_local", "notes/.GIT"];
    for (const folder of excluded) await put(root, folder + "/draft.txt", "SearchMarker");
    await put(root, "notes/.dev.varsity/archive.txt", "SearchMarker");
    await put(root, "notes/.envoy/archive.txt", "SearchMarker");
    await put(root, "notes/.git-history/archive.txt", "SearchMarker");
    const operation = createViewerOperation({ home }, Buffer.alloc(32));
    const request = {
      op: "content-search",
      context: { root, selected: null, diffMode: false },
      query: "SearchMarker",
    };
    async function check() {
      const result = (await operation(request)) as ContentSearch;
      expect(result.results.map(({ displayPath }) => displayPath).sort()).toEqual([
        "notes/.dev.varsity/archive.txt",
        "notes/.envoy/archive.txt",
        "notes/.git-history/archive.txt",
      ]);
      expect(result.truncated).toBe(false);
    }
    try {
      for (const folder of excluded) {
        const target = path.join(root, folder);
        await chmod(target, 0);
        await expect(readFile(path.join(target, "draft.txt"))).rejects.toHaveProperty(
          "code",
          "EACCES",
        );
      }
      await check();
    } finally {
      for (const folder of excluded) await chmod(path.join(root, folder), 0o700);
    }
    await check();
  },
);

it.skipIf(process.platform !== "linux")(
  "does not mistake legacy byte names for a real replacement character outside Git",
  async () => {
    const { root, workspace } = await fixture();
    const supported = "資料�.txt";
    const legacy = (prefix: string, suffix: string) =>
      Buffer.concat([Buffer.from(root + "/" + prefix), Buffer.from([0xff]), Buffer.from(suffix)]);
    const legacyFile = legacy("資料", ".txt");
    const legacyDirectory = legacy("reports-", "");
    const excluded = legacy(".ENV_local-", "");
    await put(root, supported, "ScopeMarker supported");
    await mkdir(excluded);
    await writeFile(Buffer.concat([excluded, Buffer.from("/notes.txt")]), "ScopeMarker private");
    await symlink(path.join(root, supported), legacy("notes-", ".txt"));
    const search = () => searchContents(workspace, "ScopeMarker");

    const complete = await search();
    expect(complete.truncated).toBe(false);
    expect(complete.results).toMatchObject([
      { displayPath: supported, line: 1, snippet: "ScopeMarker supported" },
    ]);
    await writeFile(legacyFile, "ScopeMarker legacy file");
    vi.mocked(open).mockClear();
    await expect(search()).resolves.toEqual({ ...complete, truncated: true });
    expect(vi.mocked(open).mock.calls.map(([target]) => target)).toEqual([
      path.join(root, supported),
    ]);

    await rm(legacyFile);
    await mkdir(legacyDirectory);
    await writeFile(
      Buffer.concat([legacyDirectory, Buffer.from("/notes.txt")]),
      "ScopeMarker legacy folder",
    );
    await expect(search()).resolves.toEqual({ ...complete, truncated: true });
    await rm(path.join(root, supported));
    await expect(search()).resolves.toEqual({ results: [], truncated: true });
    await rm(legacyDirectory, { recursive: true });
    await expect(search()).resolves.toEqual({ results: [], truncated: false });
  },
);

it.skipIf(process.platform !== "linux")(
  "a legacy filename only makes full-text results partial inside the search scope",
  async () => {
    const { root, workspace } = await fixture();
    git(root, "init", "-q");
    const supported = ".envoy/報告�.txt";
    await put(root, supported, "ScopeMarker readable");
    const legacy = (directory: string) =>
      Buffer.concat([
        Buffer.from(path.join(root, directory) + "/報告"),
        Buffer.from([0xff]),
        Buffer.from(".txt"),
      ]);
    const omitted = [".ENV_local", "tools/node_modules", ".nuget/packages"];
    for (const directory of omitted) {
      await mkdir(path.join(root, directory), { recursive: true });
      await writeFile(legacy(directory), "ScopeMarker omitted");
    }
    async function check(partial: boolean) {
      const found = await searchContents(workspace, "ScopeMarker");
      expect(found.truncated).toBe(partial);
      expect(found.results).toMatchObject([
        { displayPath: supported, line: 1, snippet: "ScopeMarker readable" },
      ]);
    }
    await check(false);
    git(root, "add", "-f", "--", ...omitted);
    await check(false);
    await writeFile(legacy(".envoy"), "ScopeMarker unrepresentable");
    await check(true);
    git(root, "add", "-f", "--", ".envoy");
    await check(true);
  },
);

it("keeps matches already available when a nested repository uses the remaining search time", async () => {
  const { root, workspace } = await fixture();
  const nested = path.join(root, "subproject");
  await put(root, "README.md", "WorkspaceMarker");
  await put(nested, "notes.md", "WorkspaceMarker");
  git(nested, "init", "-q");

  const clock = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(clock.signal);
  const inventory = gitInventory.searchWorktreePaths;
  const delayed = vi
    .spyOn(gitInventory, "searchWorktreePaths")
    .mockImplementation((directory, signal) => {
      // No wall-clock threshold in the test: expire the search when this inventory starts.
      if (directory === nested) clock.abort();
      return inventory(directory, signal);
    });
  try {
    const result = await searchContents(workspace, "WorkspaceMarker");
    expect(result.truncated).toBe(true);
    expect(result.results.map(({ displayPath, line }) => [displayPath, line])).toEqual([
      ["README.md", 1],
    ]);
  } finally {
    delayed.mockRestore();
    timeout.mockRestore();
  }
  const complete = await searchContents(workspace, "WorkspaceMarker");
  expect(complete.truncated).toBe(false);
  expect(complete.results.map(({ displayPath }) => displayPath).sort()).toEqual([
    "README.md",
    "subproject/notes.md",
  ]);
});

it("does not start another Git inventory once the available sibling fills the result limit", async () => {
  const { root, workspace } = await fixture();
  const nested = path.join(root, "subproject");
  await put(root, "README.md", "WorkspaceMarker\n".repeat(150));
  await put(nested, "notes.md", "WorkspaceMarker");
  git(nested, "init", "-q");
  const inventory = vi.spyOn(gitInventory, "searchWorktreePaths");
  try {
    const result = await searchContents(workspace, "WorkspaceMarker");
    expect(result.truncated).toBe(true);
    expect(result.results).toHaveLength(150);
    expect(result.results.every(({ displayPath }) => displayPath === "README.md")).toBe(true);
    expect(inventory.mock.calls.map(([directory]) => directory)).toEqual([root]);
  } finally {
    inventory.mockRestore();
  }
});

it("keeps other matches without falling back inside a nested Git folder whose inventory fails", async () => {
  const { root, workspace } = await fixture();
  const nested = path.join(root, "nested");
  await put(root, "top.txt", "SearchMarker");
  await put(root, "reports/readable.txt", "SearchMarker");
  await put(root, "nested/private.txt", "SearchMarker");
  git(nested, "init", "-q");
  await put(nested, ".git/config", "[corrupt");
  const result = await searchContents(workspace, "SearchMarker");
  expect(result.results.map(({ displayPath }) => displayPath).sort()).toEqual([
    "reports/readable.txt",
    "top.txt",
  ]);
  expect(result.truncated).toBe(true);
});

it.skipIf(process.platform === "win32")(
  "keeps normally deleted Git paths from marking the search partial",
  async () => {
    const { root, workspace } = await fixture();
    git(root, "init", "-q");
    await put(root, "removed.txt", "SearchMarker");
    await put(root, "retired/report.txt", "SearchMarker");
    git(root, "add", "removed.txt", "retired/report.txt");
    await rm(path.join(root, "removed.txt"));
    await rm(path.join(root, "retired"), { recursive: true });
    await put(root, "retired", "no match");
    await put(root, "readable.txt", "SearchMarker");
    await expect(lstat(path.join(root, "removed.txt"))).rejects.toHaveProperty("code", "ENOENT");
    await expect(lstat(path.join(root, "retired/report.txt"))).rejects.toHaveProperty(
      "code",
      "ENOTDIR",
    );
    const result = await searchContents(workspace, "SearchMarker");
    expect(result.results.map(({ displayPath }) => displayPath)).toEqual(["readable.txt"]);
    expect(result.truncated).toBe(false);
  },
);

it("does not spend the worktree search budget on an omitted sparse directory", async ({ skip }) => {
  const { root, workspace } = await fixture();
  await put(root, "work/report.tsv", "SparseMarker");
  git(root, "init", "-q");
  const support = spawnSync("git", ["-C", root, "ls-files", "--sparse"], {
    encoding: "utf8",
    env: { ...fixtureGitEnvironment(), LC_ALL: "C" },
  });
  skip(
    support.status === 129 && /^error: unknown option [`']sparse'$/mu.test(support.stderr),
    "This Git does not support sparse directory inventories.",
  );
  expect(support.status).toBe(0);
  git(root, "add", "work/report.tsv");
  const blob = git(root, "rev-parse", ":work/report.tsv").trim();
  const entries = Array.from({ length: 10_000 }, (_, i) => `100644 ${blob}\tarchive/${i}.ts\n`);
  addIndexEntries(root, entries);
  git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "source",
  );
  git(root, "sparse-checkout", "init", "--cone", "--sparse-index");
  git(root, "sparse-checkout", "set", "work");
  await expect(lstat(path.join(root, "archive"))).rejects.toHaveProperty("code", "ENOENT");
  const found = await searchContents(workspace, "SparseMarker");
  expect(found.truncated).toBe(false);
  expect(found.results.map(({ displayPath }) => displayPath)).toEqual(["work/report.tsv"]);
});

it("delivers a queued match and accepts cancellation while walking excluded Git paths", async () => {
  const { root, workspace } = await fixture();
  git(root, "init", "-q");
  await put(root, "000-first.txt", "InventoryMarker");
  await put(root, "zzz-last.txt", "InventoryMarker");
  git(root, "add", "--", "000-first.txt", "zzz-last.txt");
  const blob = git(root, "rev-parse", ":000-first.txt").trim();
  addIndexEntries(
    root,
    Array.from({ length: 9000 }, (_, n) => `100644 ${blob}\tnode_modules/${n}.md\n`),
  );
  const cancel = new AbortController();
  const identify = workspace.searchId.bind(workspace);
  vi.spyOn(workspace, "searchId").mockImplementationOnce((scope, target) => {
    setImmediate(() => cancel.abort());
    return identify(scope, target);
  });
  const files = (result: ContentSearch) => result.results.map(({ displayPath }) => displayPath);
  vi.mocked(open).mockClear();
  const partial = await searchContents(workspace, "InventoryMarker", cancel.signal);
  expect(files(partial)).toEqual(["000-first.txt"]);
  expect(partial.truncated).toBe(true);
  expect(vi.mocked(open).mock.calls.map(([target]) => target)).toEqual([
    path.join(root, "000-first.txt"),
  ]);
  const complete = await searchContents(workspace, "InventoryMarker");
  expect(files(complete)).toEqual(["000-first.txt", "zzz-last.txt"]);
  expect(complete.truncated).toBe(false);
});

it("counts excluded Git entries but drains eligible files queued at the scan limit", async () => {
  const { root, home } = await fixture();
  git(root, "init", "-q");
  await put(root, "z-first.txt", "before\nBoundaryMarker");
  git(root, "add", "-f", "--", "z-first.txt");
  const blob = git(root, "rev-parse", ":z-first.txt").trim();
  // Only index entries are needed. Git lists these exclusions before the real matching files.
  const names = Array.from({ length: 10_000 }, (_, i) => `100644 ${blob}\tnode_modules/${i}.ts\n`);
  addIndexEntries(root, names.slice(0, 9_998));
  const operation = createViewerOperation({ home }, Buffer.alloc(32));
  const request = {
    op: "content-search",
    context: { root, selected: null, diffMode: false },
    query: "BoundaryMarker",
  };
  async function check(paths: string[], truncated: boolean) {
    vi.mocked(open).mockClear();
    const result = (await operation(request)) as ContentSearch;
    expect(result.truncated).toBe(truncated);
    expect(result.results.map(({ displayPath, line }) => [displayPath, line])).toEqual(
      paths.map((name) => [name, 2]),
    );
    expect(
      vi
        .mocked(open)
        .mock.calls.map(([target]) => target)
        .sort(),
    ).toEqual(paths.map((name) => path.join(root, name)));
  }
  // Inventory count, rather than the independent wall-clock cutoff, controls this scenario.
  const clock = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation(() => new AbortController().signal);
  try {
    await check(["z-first.txt"], false); // 9,999 entries
    addIndexEntries(root, names.slice(9_998, 9_999));
    await check(["z-first.txt"], false); // 10,000 entries
    await put(root, "z-second.txt", "before\nBoundaryMarker");
    git(root, "add", "-f", "--", "z-second.txt");
    await check(["z-first.txt"], true); // 10,001: the first match remains in a partial batch
    addIndexEntries(root, names.slice(-1));
    await check([], true); // all 10,000 positions are now excluded
    git(root, "update-index", "--force-remove", "--", "node_modules/0.ts", "node_modules/1.ts");
    await check(["z-first.txt", "z-second.txt"], false);
  } finally {
    clock.mockRestore();
  }
});

it("keeps the available search prefix when a tracked path inventory exceeds Git's byte cap", async () => {
  const { root, workspace } = await fixture();
  await put(root, "000-readme.txt", "InventoryMarker");
  git(root, "init", "-q");
  git(root, "add", "000-readme.txt");
  const blob = git(root, "rev-parse", ":000-readme.txt").trim();
  // Long dependency names occur in real tracked indexes. No dependency bodies need to exist.
  const entries = Array.from(
    { length: 9300 },
    (_, i) =>
      `100644 ${blob}\tnode_modules/graph/${i.toString().padStart(5, "0")}-${"x".repeat(210)}.ts\n`,
  );
  addIndexEntries(root, entries);
  const result = await searchContents(workspace, "InventoryMarker");
  expect(result.truncated).toBe(true);
  expect(result.results.map(({ displayPath }) => displayPath)).toEqual(["000-readme.txt"]);
});

it("caps the result list and excerpt, and doesn't continue a cancelled request", async () => {
  const { root, workspace } = await fixture();
  await put(
    root,
    "large.txt",
    ("x".repeat(300) + " ContentMarker " + "x".repeat(300) + "\n").repeat(250),
  );
  const result = await searchContents(workspace, "ContentMarker");
  expect(result.results).toHaveLength(150);
  expect(result.truncated).toBe(true);
  expect(result.results[149]).toMatchObject({ line: 150 });
  expect(result.results[149].snippet).toContain("ContentMarker");
  expect(result.results[149].snippet.length).toBeLessThan(164);
  await put(root, "large.txt", "ContentMarker\n".repeat(150));
  const complete = await searchContents(workspace, "ContentMarker");
  expect(complete.results).toHaveLength(150);
  expect(complete.truncated).toBe(false);
  expect(await searchContents(workspace, "ContentMarker", AbortSignal.abort())).toEqual({
    results: [],
    truncated: true,
  });
});

it("does not mark an exact hit limit partial for already skipped or empty files in the final batch", async () => {
  const { root, home } = await fixture();
  git(root, "init", "-q");
  await put(root, "b.png", "HitMarker");
  await put(root, "c-empty.txt", "");
  await put(root, "d.bin", Buffer.from("HitMarker\0"));
  await put(root, "a.txt", "");
  git(root, "add", "-f", "--", "a.txt", "b.png", "c-empty.txt", "d.bin");
  const operation = createViewerOperation({ home }, Buffer.alloc(32));
  const request = {
    op: "content-search",
    context: { root, selected: null, diffMode: false },
    query: "HitMarker",
  };
  const clock = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation(() => new AbortController().signal);
  try {
    for (const count of [149, 150, 151]) {
      await put(root, "a.txt", "HitMarker\n".repeat(count));
      const result = (await operation(request)) as ContentSearch;
      expect(result.results).toHaveLength(Math.min(count, 150));
      expect(result.results.at(-1)).toMatchObject({
        displayPath: "a.txt",
        line: Math.min(count, 150),
      });
      expect(result.truncated).toBe(count > 150);
    }
    await put(root, "a.txt", "HitMarker\n".repeat(150));
    await put(root, "c-empty.txt", "HitMarker");
    await expect(operation(request)).resolves.toMatchObject({ truncated: true });
  } finally {
    clock.mockRestore();
  }
});

it("lets a cancellation interrupt a single many-line scan even when few lines match", async () => {
  const { root, workspace } = await fixture();
  const source = "Marker first\n" + "x\n".repeat(200_000) + "Marker last";
  await put(root, "many.txt", source);
  const cancel = new AbortController();
  const identify = workspace.searchId.bind(workspace);
  vi.spyOn(workspace, "searchId").mockImplementationOnce((scope, target) => {
    setImmediate(() => cancel.abort());
    return identify(scope, target);
  });

  const partial = await searchContents(workspace, "Marker", cancel.signal);
  expect(partial.results.map(({ line }) => line)).toEqual([1]);
  expect(partial.truncated).toBe(true);
  const complete = await searchContents(workspace, "Marker");
  expect(complete.results.map(({ line }) => line)).toEqual([1, 200_002]);
  expect(complete.truncated).toBe(false);
});

it("closes an in-flight file without reading its body or opening more files after cancellation", async () => {
  const { root, workspace } = await fixture();
  for (let i = 0; i < 9; i++) await put(root, `file-${i}.txt`, "line one\nDataMarker\n");

  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  let onOpen!: () => void;
  let resume!: () => void;
  const opened = new Promise<void>((resolve) => {
    onOpen = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let held: Awaited<ReturnType<typeof open>> | undefined;
  const fileOpen = vi.mocked(open).mockClear();
  fileOpen.mockImplementationOnce(async (...args) => {
    const handle = await fs.open(...args);
    held = handle;
    vi.spyOn(handle, "read");
    onOpen();
    await paused;
    return handle;
  });

  const cancel = new AbortController();
  let finished = false;
  const search = searchContents(workspace, "DataMarker", cancel.signal).then((result) => {
    finished = true;
    return result;
  });
  try {
    expect(await Promise.race([opened.then(() => true), search.then(() => false)])).toBe(true);
    const inFlight = fileOpen.mock.calls.length;
    expect(inFlight).toBeLessThan(9);
    cancel.abort();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(finished).toBe(false);

    resume();
    expect(await search).toEqual({ results: [], truncated: true });
    expect(fileOpen).toHaveBeenCalledTimes(inFlight);
    expect(held?.fd).toBe(-1);
    expect(held?.read).not.toHaveBeenCalled();
  } finally {
    resume();
    fileOpen.mockReset();
    try {
      await search;
    } finally {
      await held?.close();
    }
  }
});

it("keeps the current folder's matches if the search deadline falls during the next plain folder", async () => {
  const { root, workspace } = await fixture();
  await put(root, "report.txt", "ResultsMarker: root");
  await put(root, "archive/report.txt", "ResultsMarker: archive");
  const deadline = new AbortController();
  const clock = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const openFolder = directories.openDirectory;
  const directoriesRead = vi.spyOn(directories, "openDirectory").mockImplementation((dir) => {
    if (dir === path.join(root, "archive")) deadline.abort();
    return openFolder(dir);
  });
  try {
    vi.mocked(open).mockClear();
    const result = await searchContents(workspace, "ResultsMarker");
    expect(result.truncated).toBe(true);
    expect(result.results.map(({ displayPath, snippet }) => [displayPath, snippet])).toEqual([
      ["report.txt", "ResultsMarker: root"],
    ]);
    expect(vi.mocked(open).mock.calls.map(([target]) => target)).toEqual([
      path.join(root, "report.txt"),
    ]);
  } finally {
    directoriesRead.mockRestore();
    clock.mockRestore();
  }
  const retry = await searchContents(workspace, "ResultsMarker");
  expect(retry.truncated).toBe(false);
  expect(retry.results.map(({ displayPath }) => displayPath)).toEqual([
    "report.txt",
    "archive/report.txt",
  ]);
});

it("uses nested repository ignore rules when the displayed top itself is not a repository", async () => {
  const { root, workspace } = await fixture();
  const nested = path.join(root, "nested-git");
  await mkdir(nested);
  git(nested, "init", "-q");
  await put(nested, ".gitignore", "*.ignored\n");
  await put(nested, "sample.ignored", "needle sample");
  await put(nested, "actual", "needle sample");
  expect(
    (await searchContents(workspace, "needle sample")).results.map(
      ({ displayPath }) => displayPath,
    ),
  ).toEqual(["nested-git/actual"]);
});

it("reads the distinct working copies once each when the search top contains linked Git checkouts", async () => {
  const { root, workspace } = await fixture();
  const first = path.join(root, "projects", "primary");
  const second = path.join(root, "projects", "linked");
  const document = "docs/pages/status.txt";
  await put(first, document, "StatusMarker: primary");
  git(first, "init", "-q");
  git(first, "add", "--", document);
  git(
    first,
    "-c",
    "user.name=Miru",
    "-c",
    "user.email=miru@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  git(first, "worktree", "add", "-q", "--detach", second);
  await put(second, document, "StatusMarker: linked");
  const inventory = vi.spyOn(gitInventory, "searchWorktreePaths");
  try {
    vi.mocked(open).mockClear();
    const result = await searchContents(workspace, "StatusMarker");
    expect(result.truncated).toBe(false);
    expect(result.results.map(({ displayPath, snippet }) => [displayPath, snippet]).sort()).toEqual(
      [
        ["projects/linked/docs/pages/status.txt", "StatusMarker: linked"],
        ["projects/primary/docs/pages/status.txt", "StatusMarker: primary"],
      ],
    );
    expect(inventory.mock.calls.map(([top]) => top).sort()).toEqual([root, first, second].sort());
    expect(
      vi
        .mocked(open)
        .mock.calls.map(([target]) => String(target))
        .sort(),
    ).toEqual([path.join(first, document), path.join(second, document)].sort());
  } finally {
    inventory.mockRestore();
  }
});

it("keeps the match in the excerpt after Unicode case folding expands earlier characters", async () => {
  const { root, workspace } = await fixture();
  await put(root, "unicode.txt", "İ".repeat(300) + " ResultMarker");
  const { results } = await searchContents(workspace, "resultmarker");
  expect(results).toHaveLength(1);
  expect(results[0].snippet).toContain("ResultMarker");
});

it("gives up only enough leading context to show a match that fits the excerpt", async () => {
  const { root, workspace } = await fixture();
  for (const [length, leading] of [
    [124, 36],
    [125, 35],
    [160, 0],
    [161, 36],
  ] as const) {
    const match = "M".repeat(length);
    await put(root, "long.txt", "x".repeat(80) + match + "z".repeat(80));
    const { results } = await searchContents(workspace, match.toLowerCase());
    expect(results.map(({ snippet }) => snippet)).toEqual([
      "…" + "x".repeat(leading) + match.slice(0, 160 - leading) + "…",
    ]);
  }
});

it("measures a folded match in source characters, including partial matches of expanded letters", async () => {
  const { root, workspace } = await fixture();
  const middle = "M".repeat(140);
  const sourceMatch = "İ" + middle + "İ";
  const fullLine = "İ".repeat(18) + sourceMatch; // Exactly 160 source units, longer when folded.
  await put(root, "folded.txt", fullLine + "\n" + "İ".repeat(80) + sourceMatch + "z".repeat(80));
  // The first combining dot and the last i each match only part of an original İ.
  const { results } = await searchContents(workspace, "\u0307" + middle.toLowerCase() + "i");
  expect(results.map(({ snippet }) => snippet)).toEqual([fullLine, "…" + fullLine + "…"]);
});

it("preserves a fitting match and leaves complete emoji at the new excerpt boundaries", async () => {
  const { root, workspace } = await fixture();
  const match = "M".repeat(157) + "🌲";
  await put(root, "unicode.txt", "x".repeat(80) + "🐈" + match + "🦀" + "z".repeat(80));
  const { results } = await searchContents(workspace, match);
  expect(results.map(({ snippet }) => snippet)).toEqual(["…" + match + "…"]);
});

it("keeps emoji intact at both excerpt boundaries as well as inside the excerpt", async () => {
  const { root, workspace } = await fixture();
  const beforeMatch = "x".repeat(6) + "🐈" + "y".repeat(35) + "Match" + "z".repeat(140);
  const afterMatch = "Match" + "z".repeat(154) + "🦀" + "z".repeat(10);
  const fits = "Match" + "z".repeat(153) + "🐈";
  const short = " \tMatch e\u0301🐈  ";
  await put(root, "unicode.txt", [beforeMatch, afterMatch, fits, short].join("\r\n"));
  const { results } = await searchContents(workspace, "match");
  expect(results.map(({ line, snippet }) => [line, snippet])).toEqual([
    [1, "…" + "y".repeat(35) + "Match" + "z".repeat(120) + "…"],
    [2, "Match" + "z".repeat(154) + "…"],
    [3, fits],
    [4, short],
  ]);
});

it("clips combining letters and joined emoji only between displayed characters", async () => {
  const { root, workspace } = await fixture();
  const leading = "x".repeat(7) + "e\u0301" + "y".repeat(35) + "Match" + "z".repeat(140);
  const ending = "Match" + "z".repeat(154) + "e\u0301" + "z".repeat(30);
  const joined = "Match" + "z".repeat(152) + "👩‍💻" + "z".repeat(20);
  await put(root, "excerpt.txt", [leading, ending, joined].join("\r\n"));
  const { results } = await searchContents(workspace, "match");
  expect(results.map(({ line, snippet }) => [line, snippet])).toEqual([
    [1, "…" + "y".repeat(35) + "Match" + "z".repeat(120) + "…"],
    [2, "Match" + "z".repeat(154) + "…"],
    [3, "Match" + "z".repeat(152) + "…"],
  ]);
});

it("keeps a fitting match intact after trimming a joined emoji from the leading context", async () => {
  const { root, workspace } = await fixture();
  const match = "計画" + "M".repeat(150) + "👩‍💻";
  await put(root, "nearLimit.txt", "x".repeat(75) + "👨‍🔬" + match + "後".repeat(12));
  const { results } = await searchContents(workspace, match);
  expect(results.map(({ snippet }) => snippet)).toEqual(["…" + match + "後".repeat(3) + "…"]);
});

it("omits an oversized combining cluster instead of showing its pieces", async () => {
  const { root, workspace } = await fixture();
  const cluster = "a" + "\u0301".repeat(250_000);
  await put(root, "long.txt", cluster + "Match");
  const match = await searchContents(workspace, "match");
  expect(match.truncated).toBe(false);
  expect(match.results.map(({ snippet }) => snippet)).toEqual(["…Match"]);
  const insideCluster = await searchContents(workspace, "\u0301\u0301");
  expect(insideCluster.truncated).toBe(false);
  expect(insideCluster.results.map(({ snippet }) => snippet)).toEqual(["…"]);
});

it("does not bypass Git ignore rules when Git finds a damaged local configuration", async () => {
  const { root, workspace } = await fixture();
  git(root, "init", "-q");
  await put(root, ".gitignore", "hidden.txt\n");
  await put(root, "hidden.txt", "SensitiveMarker");
  await put(root, ".git/config", "[corrupt");
  expect(await searchContents(workspace, "SensitiveMarker")).toEqual({
    results: [],
    truncated: true,
  });
});

it("returns SVG source lines but skips PDF and raster files that cannot be opened in Code", async () => {
  const { root, workspace } = await fixture();
  const text = "SourceMarker";
  await put(root, "source.svg", `<svg><text>${text}</text></svg>`);
  await put(root, "picture.gif", text);
  await put(root, "solid.pdf", text);
  expect(
    (await searchContents(workspace, text)).results.map(({ displayPath }) => displayPath),
  ).toEqual(["source.svg"]);
});
