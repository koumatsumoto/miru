import { afterAll, afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import {
  chmod,
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  readdir,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readDiff, readDiffStages, readSelectedDiff } from "../src/server/git/compare";
import {
  detectRepository,
  getStatus,
  ignoredNames,
  repositoryState,
} from "../src/server/git/worktree";
import { checkoutEnvironment } from "../src/server/git-environment";
import { searchContents } from "../src/server/search/content";
import { changedChildren, listDirectory } from "../src/server/tree/directory";
import { readContent } from "../src/server/file/read";
import { listTree } from "../src/server/tree/operations";
import { Workspace } from "../src/server/workspace";
import { createViewerOperation } from "../src/server/viewer-operations";
const dirs: string[] = [];
// Fixtures must not inherit runner/user filters (Git LFS is preinstalled on CI).
// The product still checks all configuration; a separate test verifies global filters.
beforeAll(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
});
afterAll(() => vi.unstubAllEnvs());
function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
  });
}
async function repo() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ev-git-")));
  dirs.push(root);
  git(root, "init", "-q");
  git(root, "config", "user.name", "EV test");
  git(root, "config", "user.email", "ev@example.test");
  return root;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
it("reports only usable comparisons for the selected worktree path", async () => {
  const root = await repo();
  const write = (name: string, content: string | Buffer) =>
    writeFile(path.join(root, name), content);
  for (const name of ["clean", "unstaged", "staged", "both", "deleted", "renamed", "binary"])
    await write(name, "base\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "initial");
  await write("staged", "index\n");
  await write("both", "index\n");
  await write("binary", "readable index\n");
  git(root, "add", "staged", "both", "binary");
  git(root, "mv", "renamed", "new-name");
  await write("unstaged", "worktree\n");
  await write("both", "worktree\n");
  await write("new", "");
  await write("binary", Buffer.from([0, 1]));
  await write("new-binary", Buffer.from([0, 1]));
  await rm(path.join(root, "deleted"));

  const key = Buffer.alloc(32, 7);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const operation = createViewerOperation({ home: root }, key);
  const context = { root, selected: null, diffMode: false };
  const stages = (name: string) =>
    operation({ op: "diff-stages", id: workspace.id(path.join(root, name)), context });
  await expect(stages("clean")).resolves.toEqual({ stages: [] });
  await expect(stages("unstaged")).resolves.toEqual({ stages: ["unstaged"] });
  await expect(stages("staged")).resolves.toEqual({ stages: ["staged"] });
  await expect(stages("both")).resolves.toEqual({ stages: ["unstaged", "staged"] });
  await expect(stages("deleted")).resolves.toEqual({ stages: ["unstaged"] });
  await expect(stages("renamed")).resolves.toEqual({ stages: ["staged"] });
  await expect(stages("new-name")).resolves.toEqual({ stages: ["staged"] });
  await expect(stages("new")).resolves.toEqual({ stages: ["unstaged"] });
  await expect(stages("binary")).resolves.toEqual({
    stages: ["staged"],
    candidates: ["unstaged", "staged"],
  });
  await expect(stages("new-binary")).resolves.toMatchObject({
    stages: [],
    message: expect.stringContaining("バイナリ"),
  });
});
it("rechecks the selected stage only when a new working copy exceeds the comparison limit", async () => {
  const root = await repo();
  const target = path.join(root, "build.log");
  await writeFile(target, "previous build\n");
  git(root, "add", "build.log");
  git(root, "commit", "-qm", "previous build");
  await writeFile(target, "staged build\n");
  git(root, "add", "build.log");
  await writeFile(target, "working build\n");
  const index = path.join(root, ".git", "index");
  const originalIndex = await readFile(index);
  const candidates = ["unstaged", "staged"] as const;
  await expect(
    readSelectedDiff(root, target, "unstaged", undefined, [...candidates]),
  ).resolves.toEqual({
    before: "staged build\n",
    after: "working build\n",
    binary: false,
  });

  // Saving the new log keeps both Git change flags, but one comparison is no longer readable.
  await writeFile(target, Buffer.alloc(2 * 1024 * 1024 + 1, 97));
  await expect(
    readSelectedDiff(root, target, "unstaged", undefined, [...candidates]),
  ).resolves.toEqual({
    before: "",
    after: "",
    binary: false,
    message: expect.stringContaining("上限 2 MiB"),
    notice: expect.stringContaining("未ステージの差分"),
    recheckStages: true,
  });
  await expect(readSelectedDiff(root, target, "unstaged")).rejects.toThrow("上限 2 MiB");
  await expect(readDiffStages(root, target)).resolves.toEqual({ stages: ["staged"], candidates });
  expect(await readFile(index)).toEqual(originalIndex);

  git(root, "reset", "--", "build.log");
  await expect(readDiffStages(root, target)).resolves.toEqual({
    stages: [],
    message: expect.stringContaining("上限 2 MiB"),
  });
});
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "distinguishes a partial Git status from a confirmed unchanged comparison",
  async () => {
    const root = await repo();
    const unchanged = "published.txt";
    const changed = "draft.txt";
    const inaccessible = path.join(root, "archive");
    const base = "Original text\n";
    const edited = "Updated text\n";
    for (const file of [unchanged, changed]) await writeFile(path.join(root, file), base);
    git(root, "add", ".");
    git(root, "commit", "-qm", "original");
    await writeFile(path.join(root, changed), edited);
    await mkdir(inaccessible);
    await writeFile(path.join(inaccessible, "archived.txt"), "Archived text\n");

    const key = Buffer.alloc(32, 7);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const operation = createViewerOperation({ home: root }, key);
    const context = { root, selected: null, diffMode: true };
    const stages = (name: string) =>
      operation({ op: "diff-stages", context, id: workspace.id(path.join(root, name)) });
    const diff = (name: string, stage: "staged" | "unstaged") =>
      operation({ op: "diff", context, id: workspace.id(path.join(root, name)), stage });
    const quiet = { before: base, after: base, binary: false };
    const message = "Gitの変更を一部確認できませんでした。アクセス権を確認してください。";
    const unchecked = { before: "", after: "", binary: false, message };

    await expect(diff(unchanged, "unstaged")).resolves.toEqual(quiet);
    await chmod(inaccessible, 0o000);
    try {
      await expect(repositoryState(root)).resolves.toMatchObject({
        incomplete: true,
        gitMessage: null,
      });
      await expect(stages(unchanged)).resolves.toEqual({ stages: [], message });
      await expect(stages(changed)).resolves.toEqual({ stages: ["unstaged"] });
      await expect(diff(changed, "unstaged")).resolves.toEqual({ ...quiet, after: edited });
      await expect(diff(unchanged, "unstaged")).resolves.toEqual(unchecked);
      await expect(diff(changed, "staged")).resolves.toEqual(unchecked);
    } finally {
      await chmod(inaccessible, 0o700);
    }
    await expect(stages(unchanged)).resolves.toEqual({ stages: [] });
    await expect(diff(unchanged, "unstaged")).resolves.toEqual(quiet);
    await expect(diff(changed, "staged")).resolves.toEqual(quiet);
  },
);
it.skipIf(process.platform === "win32")(
  "preserves trailing carriage returns and newlines in worktree names when reading Git changes",
  async () => {
    const parent = await repo();
    for (const ending of ["\r", "\n", "\r\n"]) {
      const root = path.join(parent, "notes" + ending);
      const file = path.join(root, "memo.txt");
      await mkdir(root);
      git(root, "init", "-q");
      await writeFile(file, "local notes\n");
      const key = Buffer.alloc(32, 7);
      const workspace = new Workspace(parent, key);
      await workspace.open(root);
      const operation = createViewerOperation({ home: parent }, key);
      await expect(
        operation({
          op: "diff",
          id: workspace.id(file),
          stage: "unstaged",
          context: { root, selected: null, diffMode: false },
        }),
      ).resolves.toMatchObject({ before: "", after: "local notes\n", binary: false });
    }
  },
);
it("keeps a disconnected linked worktree distinct from an ordinary folder, then resumes its Git view", async () => {
  const root = await repo();
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ev-linked-view-")));
  dirs.push(home);
  const linked = path.join(home, "work");
  const moved = path.join(home, "relocated");
  const name = "daily.md";
  await writeFile(path.join(root, name), "original report\n");
  git(root, "add", name);
  git(root, "commit", "-qm", "report");
  git(root, "worktree", "add", "-q", "--detach", linked);
  const file = path.join(linked, name);
  await writeFile(file, "updated report\n");
  const workspace = new Workspace(home, Buffer.alloc(32, 1));
  await workspace.open(linked);
  const diagnostic =
    "Gitの管理情報が見つかりません。リポジトリや作業ツリーの移動先を確認してください。通常のファイル閲覧は利用できます。";
  expect(await detectRepository(home)).toBeNull();
  await rename(root, moved);
  try {
    expect(await repositoryState(linked)).toMatchObject({ repo: null, gitMessage: diagnostic });
    await expect(searchContents(workspace, "report")).rejects.toThrow(diagnostic);
    expect((await readContent(file, linked)).text).toBe("updated report\n");
    await expect(detectRepository(linked, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
  } finally {
    await rename(moved, root);
  }
  expect((await repositoryState(linked)).gitMessage).toBeNull();
  expect(await searchContents(workspace, "report")).toMatchObject({
    truncated: false,
    results: [{ displayPath: name, line: 1, snippet: "updated report" }],
  });
});

it.skipIf(process.platform !== "linux")(
  "reports that Git changes are unavailable instead of inventing a name for non-UTF-8 paths",
  async () => {
    const root = await repo();
    const supported = "日本�.txt";
    await writeFile(path.join(root, supported), "UTF-8 name with a real replacement character");
    // A Japanese file imported with a CP932-encoded basename ("日本.txt").
    const legacy = Buffer.concat([
      Buffer.from(root + "/"),
      Buffer.from([0x93, 0xfa, 0x96, 0x7b]),
      Buffer.from(".txt"),
    ]);
    await writeFile(legacy, "legacy file");
    const workspace = new Workspace(root);
    await workspace.open(root);
    const list = () =>
      listTree(workspace, { id: workspace.id(root), excludeGit: true, changedOnly: true });
    const blocked = await list();
    expect(blocked).toMatchObject({
      git: "error",
      gitMessage: "UTF-8でないファイル名があるため、Gitの変更一覧を取得できません。",
      filters: {
        applied: { changedOnly: false },
        unavailable: { changedOnly: blocked.gitMessage },
      },
    });
    expect(blocked.entries.find((entry) => entry.name === supported)).toBeDefined();
    expect(blocked.entries.some((entry) => entry.changed)).toBe(false);
    await rm(legacy);
    expect(await list()).toMatchObject({
      git: "ready",
      filters: { applied: { changedOnly: true }, unavailable: {} },
      entries: [{ name: supported, changed: true }],
    });
  },
);
it.skipIf(process.platform !== "linux")(
  "searches supported names in a checkout that still has a legacy-encoded filename",
  async () => {
    const root = await repo();
    // An archived Japanese report still has its CP932 basename ("日本.txt").
    const legacy = Buffer.concat([
      Buffer.from(root + "/"),
      Buffer.from([0x93, 0xfa, 0x96, 0x7b]),
      Buffer.from(".txt"),
    ]);
    const name = "四半期 明細.txt";
    await writeFile(legacy, "quarterly report from archive\n");
    await writeFile(path.join(root, name), "quarterly report\n");
    const operation = createViewerOperation({ home: root }, Buffer.alloc(32, 7));
    const context = { root, selected: null, diffMode: false };
    const result = await operation({ op: "content-search", query: "quarterly", context });
    expect(result).toMatchObject({
      truncated: true,
      results: [{ displayPath: name, line: 1, snippet: "quarterly report" }],
    });
    if (!("results" in result) || !("truncated" in result))
      throw new Error("Expected a content search response");
    const [hit] = result.results;
    if (!hit) throw new Error("Expected a searchable UTF-8 filename");
    await expect(operation({ op: "openSearch", id: hit.id, context })).resolves.toMatchObject({
      selected: { name },
    });
    await rm(legacy);
    await expect(operation({ op: "content-search", query: "quarterly", context })).resolves.toEqual(
      {
        ...result,
        truncated: false,
      },
    );
  },
);
it.skipIf(process.platform !== "linux")(
  "keeps the selection until a line is opened from a byte-limited Git search",
  async () => {
    const root = await repo();
    const first = "00-四半期\t草稿\n第2版.txt";
    const late = "zz-集計.txt";
    const previous = "00-目次.txt";
    const source = "Notes\nQuarterly report\nQuarterly summary\n";
    const query = "quarterly";
    await writeFile(path.join(root, first), source);
    await writeFile(path.join(root, late), "Quarterly totals\n");
    await writeFile(path.join(root, previous), "Table of contents\n");
    git(root, "add", "--", first, late, previous);
    const index = path.join(root, ".git", "index");
    const small = await readFile(index);
    const object = git(root, "rev-parse", ":" + first).trim();
    // Tracked dependencies count toward Git's byte budget even when Miru
    // doesn't open them. Large real Git output needs no files on disk here.
    const padding = ["計".repeat(70), "画".repeat(72), "図".repeat(74)].join("/");
    const input = Array.from(
      { length: 3_400 },
      (_, n) => `100644 ${object}\tnode_modules/${String(n).padStart(4, "0")}/${padding}.txt\0`,
    ).join("");
    execFileSync("git", ["-C", root, "update-index", "-z", "--index-info"], {
      input,
      env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
    });
    const large = await readFile(index);
    const raw = execFileSync("git", ["-C", root, "ls-files", "--cached", "-z"], {
      env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
      maxBuffer: 4 * 1024 * 1024,
    });
    expect(raw.length).toBeGreaterThan(2 * 1024 * 1024);
    expect(isUtf8(raw.subarray(0, 2 * 1024 * 1024))).toBe(false);
    const key = Buffer.alloc(32, 7);
    const operation = createViewerOperation({ home: root, target: path.join(root, previous) }, key);
    const state = await operation({ op: "state" });
    if (!("root" in state) || !state.root || !state.selected)
      throw new Error("Expected the original selection");
    const context = { root, selected: state.selected.id, diffMode: false };
    const search = async () => {
      const result = await operation({ op: "content-search", query, context });
      if (!("results" in result)) throw new Error("Expected a search result");
      return result;
    };

    const partial = await search();
    expect(partial.truncated).toBe(true);
    expect(partial.results).toMatchObject([
      { displayPath: first, line: 2 },
      { displayPath: first, line: 3 },
    ]);
    const [hit, second] = partial.results;
    if (!hit || !second || !("line" in second)) throw new Error("Expected both visible lines");
    expect(hit.id).toBe(second.id);
    // Results do not select anything until the caller opens one.
    await expect(operation({ op: "refresh", context })).resolves.toMatchObject({
      selected: { name: previous, id: state.selected.id },
    });
    const location = { from: second.line, to: second.line };
    const opened = await operation({ op: "openSearch", id: second.id, context, location });
    expect(opened).toMatchObject({ selected: { name: first }, location });
    if (!("selected" in opened) || !opened.selected)
      throw new Error("Expected the newly selected file");
    expect(opened.selected.id).not.toBe(hit.id);
    await expect(
      operation({
        op: "read",
        id: opened.selected.id,
        context: { ...context, selected: opened.selected.id },
      }),
    ).resolves.toMatchObject({ text: source });
    expect(await readFile(index)).toEqual(large);

    await writeFile(index, small);
    const full = await search();
    expect(full.truncated).toBe(false);
    expect(full.results.slice(0, 2)).toEqual(partial.results);
    expect(full.results.slice(2)).toMatchObject([{ displayPath: late, line: 1 }]);
    expect(await readFile(index)).toEqual(small);
  },
);
it("reads staged/unstaged/rename/deletion/untracked/Japanese paths without changing index", async () => {
  const root = await repo();
  await mkdir(path.join(root, "sub"));
  for (const name of ["両方 space.txt", "delete.txt", "old.txt"])
    await writeFile(path.join(root, "sub", name), "before\n");
  await writeFile(path.join(root, "outside.txt"), "outside\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  const file = path.join(root, "sub", "両方 space.txt");
  const stagedText = "Cafe\u0301\n";
  const worktreeText = "Café\n";
  await writeFile(file, stagedText);
  git(root, "add", ".");
  await writeFile(file, worktreeText);
  await rm(path.join(root, "sub", "delete.txt"));
  await rename(path.join(root, "sub", "old.txt"), path.join(root, "sub", "new name.txt"));
  git(root, "add", "sub/old.txt", "sub/new name.txt");
  await writeFile(path.join(root, "sub", "new.txt"), "untracked\n");
  await writeFile(path.join(root, "outside.txt"), "not in subtree\n");
  const sub = path.join(root, "sub");
  expect(await detectRepository(sub)).toBe(root);
  const indexBefore = await readFile(path.join(root, ".git", "index"));
  const mtime = (await stat(path.join(root, ".git", "index"))).mtimeMs;
  const changes = await getStatus(root, sub);
  expect(changes.every((change) => change.path.startsWith(sub + path.sep))).toBe(true);
  expect(changes.some((change) => change.path.endsWith("outside.txt"))).toBe(false);
  expect(await readDiff(root, file, "staged", changes, sub)).toMatchObject({
    before: "before\n",
    after: stagedText,
  });
  expect(await readDiff(root, file, "unstaged", changes, sub)).toMatchObject({
    before: stagedText,
    after: worktreeText,
  });
  expect(
    await readDiff(root, path.join(sub, "delete.txt"), "unstaged", changes, sub),
  ).toMatchObject({ before: "before\n", after: "" });
  expect(await readDiff(root, path.join(sub, "new.txt"), "unstaged", changes, sub)).toMatchObject({
    before: "",
    after: "untracked\n",
  });
  expect(
    await readDiff(root, path.join(sub, "new name.txt"), "staged", changes, sub),
  ).toMatchObject({ before: "before\n", after: "before\n" });
  const ws = new Workspace(root);
  await ws.open(sub);
  const entries = await listDirectory(ws, sub, changes);
  expect(entries.find((entry) => entry.name === "delete.txt")).toMatchObject({
    deleted: true,
    changed: true,
  });
  expect(await readFile(path.join(root, ".git", "index"))).toEqual(indexBefore);
  expect((await stat(path.join(root, ".git", "index"))).mtimeMs).toBe(mtime);
});
it("projects a shared Git snapshot into the root and each complete folder name", async () => {
  const root = await repo();
  const draft = path.join(root, "下書き");
  const published = path.join(root, "下書き済み");
  await mkdir(draft);
  await mkdir(published);
  await writeFile(path.join(draft, "旧稿.md"), "old draft");
  git(root, "add", ".");
  git(root, "commit", "-qm", "draft");
  await rm(path.join(draft, "旧稿.md"));
  await writeFile(path.join(published, "清書.md"), "finished draft");
  const changes = await getStatus(root, root);

  expect([...changedChildren(draft, changes)]).toEqual([
    { name: "旧稿.md", directory: false, removed: true },
  ]);
  expect([...changedChildren(published, changes)]).toEqual([
    { name: "清書.md", directory: false, removed: false },
  ]);
  expect([...changedChildren(root, changes)].map(({ name }) => name).sort()).toEqual([
    "下書き",
    "下書き済み",
  ]);
  // The native volume root already ends with a separator. Project only the fixture snapshot.
  const volume = path.parse(root).root;
  const first = path.relative(volume, root).split(path.sep)[0];
  expect([...changedChildren(volume, changes)].map(({ name }) => name)).toEqual([first, first]);
});
it("names path-only moves and copies without inventing text changes in another stage", async () => {
  const root = await realpath(await repo());
  const visible = path.join(root, "visible");
  await mkdir(visible);
  git(root, "config", "status.renames", "copies");
  const copyText = "Copy source\nA draft\nA timeline\n";
  const movedText = "Moved text\nA decision\n";
  const examples = [
    ["original.txt", "移動後.txt", movedText, "R", "移動・名前変更"],
    ["empty.txt", "空の移動.txt", "", "R", "移動・名前変更"],
    ["source.txt", "コピー.txt", copyText, "C", "コピー"],
  ] as const;
  for (const [original, , body] of examples) await writeFile(path.join(visible, original), body);
  git(root, "add", "visible");
  git(root, "commit", "-qm", "Original");
  for (const [original, destination, body, status] of examples) {
    if (status === "R") git(root, "mv", "visible/" + original, "visible/" + destination);
    else {
      await writeFile(path.join(visible, destination), body);
      await writeFile(path.join(visible, original), body + "Revised original\n");
      git(root, "add", "visible/" + original, "visible/" + destination);
    }
  }

  const changes = await getStatus(root, visible);
  for (const [original, destination, body, status, action] of examples) {
    const target = path.join(visible, destination);
    expect(changes.find(({ path }) => path === target)).toMatchObject({
      indexStatus: status,
      worktreeStatus: " ",
      originalPath: path.join(visible, original),
    });
    expect(await readDiff(root, target, "staged", changes, visible)).toEqual({
      before: body,
      after: body,
      binary: false,
      notice: `${action}: ${original} → ${destination}（本文の変更なし）`,
    });
    expect(await readDiff(root, target, "unstaged", changes, visible)).toEqual({
      before: body,
      after: body,
      binary: false,
    });
  }
});
it("keeps a real unresolved merge read-only and resumes comparisons after resolution", async () => {
  const root = await realpath(await repo());
  const name = "draft.txt";
  const file = path.join(root, name);
  const commit = async (body: string) => {
    await writeFile(file, body);
    git(root, "add", name);
    git(root, "commit", "-qm", body.trim());
  };
  await commit("base draft\n");
  const original = git(root, "branch", "--show-current").trim();
  git(root, "switch", "-qc", "review-draft");
  await commit("review draft\n");
  git(root, "switch", "-q", original);
  await commit("working draft\n");
  expect(() => git(root, "merge", "--no-edit", "review-draft")).toThrow();
  const index = path.join(root, ".git", "index");
  const conflictedIndex = await readFile(index);
  const conflictedSource = await readFile(file, "utf8");
  expect(conflictedSource).toContain("<<<<<<<");
  expect(await getStatus(root, root)).toContainEqual({
    path: file,
    indexStatus: "U",
    worktreeStatus: "U",
  });

  const key = Buffer.alloc(32, 21);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const id = workspace.id(file);
  const context = { root, selected: id, diffMode: true };
  const operation = createViewerOperation({ home: root }, key);
  const diff = (stage: "staged" | "unstaged") => operation({ op: "diff", context, id, stage });
  for (const stage of ["staged", "unstaged"] as const)
    await expect(diff(stage)).resolves.toEqual({
      before: "",
      after: "",
      binary: false,
      message: "競合が未解決です。Miruの外で解決してください。",
    });
  await expect(operation({ op: "read", context, id })).resolves.toMatchObject({
    text: conflictedSource,
    binary: false,
  });
  expect(await readFile(index)).toEqual(conflictedIndex);
  expect(await readFile(file, "utf8")).toBe(conflictedSource);

  await writeFile(file, "resolved draft\n");
  git(root, "add", name);
  const resolvedIndex = await readFile(index);
  await expect(diff("staged")).resolves.toEqual({
    before: "working draft\n",
    after: "resolved draft\n",
    binary: false,
  });
  await expect(diff("unstaged")).resolves.toEqual({
    before: "resolved draft\n",
    after: "resolved draft\n",
    binary: false,
  });
  expect(await readFile(index)).toEqual(resolvedIndex);
});

it("handles unborn HEAD, binary and Git-free folders", async () => {
  const root = await repo();
  await writeFile(path.join(root, "first"), "first\n");
  git(root, "add", ".");
  const changes = await getStatus(root, root);
  expect(await readDiff(root, path.join(root, "first"), "staged", changes, root)).toMatchObject({
    before: "",
    after: "first\n",
  });
  await writeFile(path.join(root, "binary"), Buffer.from([0, 1, 2]));
  expect(
    await readDiff(root, path.join(root, "binary"), "unstaged", await getStatus(root, root), root),
  ).toMatchObject({ binary: true });
  const other = await mkdtemp(path.join(os.tmpdir(), "ev-no-git-"));
  dirs.push(other);
  expect(await detectRepository(other)).toBeNull();
});
it("compares the first staged file on an unborn branch without confusing a similarly named existing branch", async () => {
  const root = await repo();
  const previous = "原稿";
  const next = previous + "\u3000";
  const name = "memo.txt";
  const file = path.join(root, name);
  git(root, "symbolic-ref", "HEAD", "refs/heads/" + previous);
  await writeFile(file, "Older branch\n");
  git(root, "add", "--", name);
  git(root, "commit", "-qm", "Other history");
  git(root, "switch", "--orphan", next);
  await writeFile(file, "First draft\n");
  git(root, "add", "--", name);
  await writeFile(file, "Working draft\n");
  expect(git(root, "symbolic-ref", "HEAD")).toBe("refs/heads/" + next + "\n");

  const key = Buffer.alloc(32, 6);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const id = workspace.id(file);
  const context = { root, selected: id, diffMode: true };
  const operation = createViewerOperation({ home: root }, key);
  await expect(operation({ op: "diff-stages", id, context })).resolves.toEqual({
    stages: ["unstaged", "staged"],
  });
  await expect(operation({ op: "diff", stage: "staged", id, context })).resolves.toEqual({
    before: "",
    after: "First draft\n",
    binary: false,
  });
  await expect(operation({ op: "diff", stage: "unstaged", id, context })).resolves.toEqual({
    before: "First draft\n",
    after: "Working draft\n",
    binary: false,
  });
});
it("does not report Git failure for a bare repository or its metadata directory", async () => {
  const root = await repo();
  const bare = path.join(root, "bare");
  git(root, "init", "--bare", "-q", bare);
  for (const directory of [bare, path.join(root, ".git")]) {
    await expect(repositoryState(directory)).resolves.toEqual({
      repo: null,
      changes: [],
      gitMessage: null,
    });
  }
});
it("distinguishes an ignored file, an untracked file, and an empty tracked file in each stage", async () => {
  const root = await realpath(await repo());
  const ignored = path.join(root, "ignored.log");
  const tracked = path.join(root, "tracked.log");
  const untracked = path.join(root, "untracked.log");
  await writeFile(path.join(root, ".gitignore"), "ignored.log\ntracked.log\n");
  await writeFile(ignored, "ignored text\n");
  await writeFile(tracked, "");
  git(root, "add", ".gitignore");
  git(root, "add", "-f", "tracked.log");
  git(root, "commit", "-qm", "Track an empty file despite the ignore pattern");
  await writeFile(untracked, "ordinary untracked text\n");

  const changes = await getStatus(root, root);
  expect(changes.map(({ path }) => path)).toEqual([untracked]);
  for (const stage of ["staged", "unstaged"] as const) {
    expect(await readDiff(root, ignored, stage, changes, root)).toEqual({
      before: "",
      after: "",
      binary: false,
      message: "このファイルはGitの比較対象ではありません。通常のファイル表示で確認できます。",
    });
    expect(await readDiff(root, tracked, stage, changes, root)).toEqual({
      before: "",
      after: "",
      binary: false,
    });
  }
  expect(await readDiff(root, untracked, "staged", changes, root)).toEqual({
    before: "",
    after: "",
    binary: false,
    message: "未追跡のファイルにはステージ済みの差分がありません。「未ステージ」で確認できます。",
  });
  expect(await readDiff(root, untracked, "unstaged", changes, root)).toEqual({
    before: "",
    after: "ordinary untracked text\n",
    binary: false,
  });
  expect(await readContent(ignored, root)).toMatchObject({ text: "ignored text\n" });
});
it("shows a file removed from the index as newly untracked only if Git still lists it", async () => {
  const root = await repo();
  const ignored = "build.log";
  const visible = "notes.txt";
  const old = "committed contents\n";
  const local = "remaining local contents\n";
  for (const name of [ignored, visible]) await writeFile(path.join(root, name), old);
  git(root, "add", "--", ignored, visible);
  git(root, "commit", "-qm", "Original files");
  await writeFile(path.join(root, ".gitignore"), ignored + "\n");
  git(root, "rm", "--cached", "--", ignored, visible);
  for (const name of [ignored, visible]) await writeFile(path.join(root, name), local);
  expect(git(root, "status", "--porcelain=v1", "--", ignored, visible).split("\n")).toEqual([
    "D  build.log",
    "D  notes.txt",
    "?? notes.txt",
    "",
  ]);

  const key = Buffer.alloc(32, 37);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const operation = createViewerOperation({ home: root }, key);
  const index = path.join(root, ".git", "index");
  const originalIndex = await readFile(index);
  for (const name of [ignored, visible]) {
    const id = workspace.id(path.join(root, name));
    const context = { root, selected: id, diffMode: false };
    await expect(operation({ op: "diff-stages", context, id })).resolves.toEqual({
      stages: name === ignored ? ["staged"] : ["unstaged", "staged"],
    });
    await expect(operation({ op: "diff", context, id, stage: "staged" })).resolves.toEqual({
      before: old,
      after: "",
      binary: false,
    });
    await expect(operation({ op: "diff", context, id, stage: "unstaged" })).resolves.toEqual({
      before: "",
      after: name === ignored ? "" : local,
      binary: false,
    });
    await expect(operation({ op: "read", context, id })).resolves.toMatchObject({ text: local });
  }
  expect(await readFile(index)).toEqual(originalIndex);
});

it("names empty file additions and removals in only the comparison stage where they occur", async () => {
  const root = await repo();
  const file = path.join(root, ".gitkeep");
  const plain = { before: "", after: "", binary: false };
  const added = { ...plain, notice: "空のファイルを追加（本文の変更なし）" };
  const removed = { ...plain, notice: "空のファイルを削除（本文の変更なし）" };
  async function stages() {
    const changes = await getStatus(root, root);
    return Promise.all(
      (["staged", "unstaged"] as const).map((stage) => readDiff(root, file, stage, changes, root)),
    );
  }
  await writeFile(file, "");
  expect((await stages())[1]).toEqual(added);
  git(root, "add", "-N", "--", ".gitkeep");
  expect(await stages()).toEqual([plain, added]);
  git(root, "add", "--", ".gitkeep");
  expect(await stages()).toEqual([added, plain]);
  git(root, "commit", "-qm", "Keep the directory");
  expect(await stages()).toEqual([plain, plain]);
  await rm(file);
  expect(await stages()).toEqual([plain, removed]);
  git(root, "add", "-u", "--", ".gitkeep");
  expect(await stages()).toEqual([removed, plain]);
});

it.skipIf(process.platform === "win32")(
  "shows a Git change with identical text only in the selected comparison stage",
  async () => {
    const root = await repo();
    git(root, "config", "core.filemode", "true");
    const [working, staged, binary, edited] = [
      "worktree.sh",
      "staged.sh",
      "binary.dat",
      "edited.sh",
    ] as const;
    const body = "echo ready\n";
    const file = (name: string) => path.join(root, name);
    for (const name of [working, staged, binary, edited]) {
      await writeFile(file(name), name === binary ? Buffer.from([0, 1, 2]) : body);
      await chmod(file(name), 0o644);
    }
    git(root, "add", "--", working, staged, binary, edited);
    git(root, "commit", "-qm", "Track normal files");
    for (const name of [working, staged, binary]) await chmod(file(name), 0o755);
    git(root, "add", "--", staged);
    await writeFile(file(edited), "echo changed\n");

    const changes = await getStatus(root, root);
    const diff = (name: string, stage: "staged" | "unstaged") =>
      readDiff(root, file(name), stage, changes, root);
    const plain = { before: body, after: body, binary: false };
    const modeOnly = { ...plain, notice: "Gitの変更あり（本文の変更なし）" };
    expect(await diff(working, "staged")).toEqual(plain);
    expect(await diff(working, "unstaged")).toEqual(modeOnly);
    expect(await diff(staged, "staged")).toEqual(modeOnly);
    expect(await diff(staged, "unstaged")).toEqual(plain);
    expect(await diff(edited, "unstaged")).toEqual({ ...plain, after: "echo changed\n" });
    expect(await diff(binary, "unstaged")).toEqual({
      before: "",
      after: "",
      binary: true,
      message: "バイナリまたはUTF-8以外のテキストの差分は表示できません。",
    });
  },
);
it.skipIf(process.platform === "win32")(
  "shows a symlink-to-file type change with identical text only in the changed comparison stage",
  async () => {
    const root = await repo();
    git(root, "config", "core.symlinks", "true");
    const name = "changed.txt";
    const file = path.join(root, name);
    const body = "link-target.txt";
    await writeFile(path.join(root, body), "The target is not the blob being compared.\n");
    await symlink(body, file);
    git(root, "add", "--", name, body);
    git(root, "commit", "-qm", "Track the symlink");

    await rm(file);
    await writeFile(file, body);
    const plain = { before: body, after: body, binary: false };
    const typeChange = { ...plain, notice: "Gitの変更あり（本文の変更なし）" };
    async function stages() {
      const changes = await getStatus(root, root);
      return Promise.all(
        (["staged", "unstaged"] as const).map((stage) =>
          readDiff(root, file, stage, changes, root),
        ),
      );
    }

    expect(await stages()).toEqual([plain, typeChange]);
    git(root, "add", "--", name);
    expect(await stages()).toEqual([typeChange, plain]);
  },
);
it("shows the staged addition when a file replaces a directory at the same path", async () => {
  const root = await repo();
  const top = path.join(root, "visible");
  const file = path.join(top, "entry.txt");
  await mkdir(file, { recursive: true });
  await writeFile(path.join(file, "old.txt"), "Removed directory child.\n");
  git(root, "add", "--", "visible/entry.txt/old.txt");
  git(root, "commit", "-qm", "Track a directory child");

  await rm(file, { recursive: true });
  const body = "Completely new file contents.\n";
  await writeFile(file, body);
  git(root, "add", "--", "visible/entry.txt");
  expect((await getStatus(root, top)).find((change) => change.path === file)).toMatchObject({
    indexStatus: "A",
    worktreeStatus: " ",
  });

  const key = Buffer.alloc(32, 41);
  const workspace = new Workspace(root, key);
  await workspace.open(top);
  const id = workspace.id(file);
  const context = { root: top, selected: id, diffMode: true };
  const operation = createViewerOperation({ home: root }, key);
  const diff = (stage: "staged" | "unstaged") => operation({ op: "diff", context, id, stage });
  expect(await diff("staged")).toEqual({ before: "", after: body, binary: false });
  expect(await diff("unstaged")).toEqual({ before: body, after: body, binary: false });

  await rm(file);
  expect(await diff("staged")).toEqual({ before: "", after: body, binary: false });
  expect(await diff("unstaged")).toEqual({ before: body, after: "", binary: false });
});
it.each(["file removed", "parent replaced"] as const)(
  "distinguishes a vanished untracked diff from an empty addition and a confirmed deletion (%s)",
  async (transition) => {
    const root = await repo();
    const folder = path.join(root, "notes");
    const file = path.join(folder, "draft.txt");
    await mkdir(folder);
    await writeFile(file, "draft text");
    const snapshot = await getStatus(root, root);
    expect(snapshot).toEqual([{ path: file, indexStatus: "?", worktreeStatus: "?" }]);
    const diff = (changes: typeof snapshot) => readDiff(root, file, "unstaged", changes, root);
    await rm(file);
    if (transition === "parent replaced") {
      await rm(folder, { recursive: true });
      await writeFile(folder, "replaced directory");
    }
    await expect(diff(snapshot)).resolves.toEqual({
      before: "",
      after: "",
      binary: false,
      message: "作業ツリーに比較対象が見つかりません。Gitで削除は確認されていません。",
    });

    if (transition === "parent replaced") {
      await rm(folder);
      await mkdir(folder);
    }
    await writeFile(file, "");
    await expect(diff(await getStatus(root, root))).resolves.toEqual({
      before: "",
      after: "",
      binary: false,
      notice: "空のファイルを追加（本文の変更なし）",
    });
    await writeFile(file, "tracked text");
    git(root, "add", "--", "notes/draft.txt");
    git(root, "commit", "-qm", "Track draft");
    await rm(file);
    await expect(diff(await getStatus(root, root))).resolves.toEqual({
      before: "tracked text",
      after: "",
      binary: false,
    });
  },
);
it.each(["--sparse-index", "--no-sparse-index"])(
  "does not present a selected file omitted by sparse checkout as a deletion (%s)",
  async (indexMode) => {
    const root = await repo();
    const name = "docs/manual.txt";
    const file = path.join(root, name);
    const body = "User manual.\n";
    await mkdir(path.dirname(file));
    await writeFile(file, body);
    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src/main.txt"), "Program.\n");
    git(root, "add", "--", "docs", "src");
    git(root, "commit", "-qm", "Track both directories");
    const key = Buffer.alloc(32, 37);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const id = workspace.id(file);
    const context = { root, selected: id, diffMode: true };
    const operation = createViewerOperation({ home: root }, key);
    const stages = () => operation({ op: "diff-stages", context, id });
    const diff = (stage: "staged" | "unstaged") => operation({ op: "diff", context, id, stage });
    const unchanged = { before: body, after: body, binary: false };
    await expect(diff("unstaged")).resolves.toEqual(unchanged);

    git(root, "sparse-checkout", "set", "--cone", indexMode, "src");
    expect(git(root, "ls-files", "-t", "--", name).trim()).toBe("S " + name);
    expect(git(root, "status", "--porcelain=v1", "--", name)).toBe("");
    const index = path.join(root, ".git", "index");
    const beforeRead = await readFile(index);
    await expect(stages()).resolves.toEqual({ stages: [] });
    await expect(diff("staged")).resolves.toEqual(unchanged);
    await expect(diff("unstaged")).resolves.toEqual({
      before: "",
      after: "",
      binary: false,
      message: "作業ツリーに比較対象が見つかりません。Gitで削除は確認されていません。",
    });
    expect(await readFile(index)).toEqual(beforeRead);

    git(root, "sparse-checkout", "add", "docs");
    await expect(diff("unstaged")).resolves.toEqual(unchanged);
    await rm(file);
    await expect(stages()).resolves.toEqual({ stages: ["unstaged"] });
    await expect(diff("unstaged")).resolves.toEqual({ before: body, after: "", binary: false });
  },
);
it("shows deletion in the right stage when a selected file becomes a directory", async () => {
  const root = await repo();
  const name = "chapter.txt";
  const file = path.join(root, name);
  const body = "Original chapter.\n";
  const modified = "Working draft.\n";
  await writeFile(file, body);
  git(root, "add", "--", name);
  git(root, "commit", "-qm", "Track the chapter");
  await writeFile(file, modified);

  const operation = createViewerOperation(
    { home: root, target: file, diff: true },
    Buffer.alloc(32),
  );
  const opened = await operation({ op: "state" });
  if (!("root" in opened) || !opened.root || !opened.selected)
    throw new Error("Expected an open file");
  const { id } = opened.selected;
  const context = { root: opened.root.displayPath, selected: id, diffMode: true };
  const diff = (stage: "staged" | "unstaged") => operation({ op: "diff", context, id, stage });
  const deletion = { before: body, after: "", binary: false };
  const unchanged = { before: body, after: body, binary: false };

  expect(await diff("unstaged")).toEqual({ ...unchanged, after: modified });
  await rm(file);
  await mkdir(file);
  await writeFile(path.join(file, "part.txt"), "A new part.\n");
  expect(await diff("staged")).toEqual(unchanged);
  expect(await diff("unstaged")).toEqual(deletion);

  git(root, "add", "--", name);
  const index = path.join(root, ".git", "index");
  const beforeRead = await readFile(index);
  expect(await diff("staged")).toEqual(deletion);
  expect(await diff("unstaged")).toEqual({ before: "", after: "", binary: false });
  expect(await readFile(index)).toEqual(beforeRead);
});
it.each(["false", "true"])(
  "keeps a selected deletion readable after many indexed children replace the file (status.renames=%s)",
  async (renames) => {
    const root = await repo();
    const name = "chapter.txt";
    const file = path.join(root, name);
    await writeFile(file, "Short chapter.\n");
    git(root, "add", "--", name);
    git(root, "commit", "-qm", "Track the chapter");
    const key = Buffer.alloc(32, 49);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const id = workspace.id(file);
    const context = { root, selected: id, diffMode: true };
    const operation = createViewerOperation({ home: root }, key);
    git(root, "rm", "-q", "--", name);
    await mkdir(file);
    // Populate a real index without creating thousands of unrelated worktree files.
    const oid = git(root, "rev-parse", "HEAD:" + name).trim();
    const rows = Array.from(
      { length: 13_000 },
      (_, n) => `100644 ${oid}\t${name}/${"part-".repeat(20)}${n}.txt\0`,
    ).join("");
    execFileSync("git", ["-C", root, "update-index", "-z", "--index-info"], {
      input: rows,
      env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
    });
    git(root, "config", "status.renames", renames);
    const index = path.join(root, ".git", "index");
    const originalIndex = await readFile(index);
    await expect(operation({ op: "diff-stages", context, id })).resolves.toEqual({
      stages: ["staged"],
    });
    await expect(operation({ op: "diff", context, id, stage: "staged" })).resolves.toEqual({
      before: "Short chapter.\n",
      after: "",
      binary: false,
    });
    await expect(operation({ op: "diff", context, id, stage: "unstaged" })).resolves.toMatchObject({
      before: "",
      after: "",
      binary: false,
    });
    expect(await readFile(index)).toEqual(originalIndex);
  },
);
it.each(["chapter", "chapter/section"])(
  "keeps a tracked deletion readable when the enclosing %s folder is replaced by a regular file",
  async (replaced) => {
    const root = await repo();
    const file = path.join(root, "chapter/section/notes.txt");
    const body = "Original tracked notes.\n";
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
    git(root, "add", ".");
    git(root, "commit", "-qm", "Track nested notes");
    const draft = path.join(path.dirname(file), "draft.txt");
    await writeFile(draft, "Untracked draft.\n");
    const key = Buffer.alloc(32, 37);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const id = workspace.id(file);
    const context = { root, selected: id, diffMode: true };
    const operation = createViewerOperation({ home: root }, key);
    const stages = () => operation({ op: "diff-stages", context, id });
    const diff = (stage: "staged" | "unstaged") => operation({ op: "diff", context, id, stage });
    await expect(operation({ op: "read", context, id })).resolves.toMatchObject({ text: body });

    const blocker = path.join(root, replaced);
    await rm(blocker, { recursive: true });
    await writeFile(blocker, "Consolidated notes.\n");
    const index = path.join(root, ".git", "index");
    const beforeRead = await readFile(index);

    await expect(operation({ op: "read", context, id })).rejects.toThrow("見つかりません");
    await expect(
      operation({ op: "tree-git", ids: [workspace.id(root)], excludeGit: true, context }),
    ).resolves.toMatchObject({ selected: { id, deleted: true } });
    await expect(stages()).resolves.toEqual({ stages: ["unstaged"] });
    const deletion = { before: body, after: "", binary: false };
    await expect(diff("unstaged")).resolves.toEqual(deletion);
    const draftId = workspace.id(draft);
    await expect(operation({ op: "diff-stages", context, id: draftId })).resolves.toEqual({
      stages: [],
    });
    await expect(
      operation({ op: "diff", context, id: draftId, stage: "unstaged" }),
    ).resolves.toMatchObject({
      before: "",
      after: "",
      message: expect.stringContaining("比較対象ではありません"),
    });
    expect(await readFile(index)).toEqual(beforeRead);

    git(root, "add", "-A");
    await expect(stages()).resolves.toEqual({ stages: ["staged"] });
    await expect(diff("staged")).resolves.toEqual(deletion);
    await expect(diff("unstaged")).resolves.toEqual({ before: "", after: "", binary: false });
  },
);
it.each(["変更前", "変更後"] as const)(
  "explains an oversized Git %s without blocking ordinary file reading",
  async (side) => {
    const root = await repo();
    const name = "large-generated.txt";
    const target = path.join(root, name);
    const oversized = "x".repeat(2 * 1024 * 1024 + 1);
    const current = "current file\n";
    const exceedsBefore = side === "変更前";
    await writeFile(target, exceedsBefore ? oversized : "previous file\n");
    git(root, "add", name);
    git(root, "commit", "-qm", "initial text");
    await writeFile(target, exceedsBefore ? current : oversized);
    git(root, "add", name);
    if (!exceedsBefore) await writeFile(target, current);
    const index = path.join(root, ".git", "index");
    const unchanged = await readFile(index);
    const changes = await getStatus(root, root);
    await expect(readDiff(root, target, "staged", changes, root)).rejects.toThrow(
      `Gitの${side}が大きすぎるため差分表示できません（上限 2 MiB）。`,
    );
    expect(await readContent(target, root)).toMatchObject({ text: current });
    expect(await readFile(index)).toEqual(unchanged);
  },
);
it.each([
  ["NUL bytes", Buffer.from([0, 1]), Buffer.from([0, 2])],
  ["non-UTF-8 bytes", Buffer.from([255]), Buffer.from([254])],
  // "旧資料" and "新資料", with CRLF, as stored by a Windows Japanese editor.
  ["CP932 text", Buffer.from("8b8c8e9197bf0d0a", "hex"), Buffer.from("90568e9197bf0d0a", "hex")],
  [
    "UTF-16LE text",
    Buffer.from("\uFEFF旧資料\r\n", "utf16le"),
    Buffer.from("\uFEFF新資料\r\n", "utf16le"),
  ],
] as const)(
  "explains an unsupported text diff only in the changed stage for %s",
  async (_, original, edited) => {
    const root = await repo();
    const file = path.join(root, "asset.bin");
    const quiet = { before: "", after: "", binary: false };
    const changed = {
      before: "",
      after: "",
      binary: true,
      message: "バイナリまたはUTF-8以外のテキストの差分は表示できません。",
    };
    async function stages() {
      const changes = await getStatus(root, root);
      return Promise.all(
        (["staged", "unstaged"] as const).map((stage) =>
          readDiff(root, file, stage, changes, root),
        ),
      );
    }
    await writeFile(file, original);
    git(root, "add", "asset.bin");
    git(root, "commit", "-qm", "Track a binary asset");
    await writeFile(file, edited);
    expect(await stages()).toEqual([quiet, changed]);
    git(root, "add", "asset.bin");
    expect(await stages()).toEqual([changed, quiet]);
  },
);

it.each([
  ["pdf", "%PDF-1.4\n% ASCII-only PDF fixture\n%%EOF\n"],
  [
    "png",
    "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a".repeat(64) + "\nsize 8192\n",
  ],
])(
  "uses metadata for a .%s rename and exposes only readable comparison stages",
  async (extension, body) => {
    const root = await repo();
    const original = `original.${extension}`;
    const untracked = `untracked.${extension}`;
    await writeFile(path.join(root, original), body);
    git(root, "add", original);
    git(root, "commit", "-qm", "Track the source asset");
    git(root, "mv", original, "renamed.txt");
    await writeFile(path.join(root, untracked), body);
    const changes = await getStatus(root, root);
    const diff = (file: string, stage: "staged" | "unstaged") =>
      readDiff(root, path.join(root, file), stage, changes, root);
    const renamed = path.join(root, "renamed.txt");
    expect(await readDiffStages(root, renamed)).toEqual({
      stages: [],
      message: "バイナリの差分はテキスト表示できません。",
    });
    expect(await diff("renamed.txt", "staged")).toMatchObject({
      binary: true,
      before: "",
      after: "",
    });
    expect(await diff("renamed.txt", "unstaged")).toEqual({ binary: false, before: "", after: "" });
    expect(await diff(untracked, "unstaged")).toMatchObject({
      binary: true,
      before: "",
      after: "",
    });
    expect(await diff(untracked, "staged")).toEqual({
      binary: false,
      before: "",
      after: "",
      message: "未追跡のファイルにはステージ済みの差分がありません。「未ステージ」で確認できます。",
    });
    const edited = body + "Review complete.\n";
    await writeFile(path.join(root, "renamed.txt"), edited);
    const updated = await getStatus(root, root);
    expect(await readDiffStages(root, renamed)).toEqual({
      stages: ["unstaged"],
      candidates: ["unstaged", "staged"],
    });
    expect(await readDiff(root, path.join(root, "renamed.txt"), "unstaged", updated, root)).toEqual(
      {
        binary: false,
        before: body,
        after: edited,
      },
    );
  },
);
it.each(["R", "C"] as const)("uses PDF metadata for unstaged %s", async (status) => {
  const root = await repo();
  git(root, "config", "status.renames", status === "R" ? "true" : "copies");
  const original = path.join(root, "original.pdf");
  const destination = path.join(root, "destination.txt");
  const pdf = "%PDF-1.4\n% ASCII-only PDF fixture\n%%EOF\n";
  await writeFile(original, pdf);
  git(root, "add", "original.pdf");
  git(root, "commit", "-qm", "PDF");
  if (status === "R") await rename(original, destination);
  else {
    await writeFile(destination, pdf);
    await writeFile(original, pdf + "Edited original.\n");
  }
  git(root, "add", "-N", "destination.txt");
  const changes = await getStatus(root, root);
  expect(changes.find((change) => change.path === destination)).toMatchObject({
    indexStatus: " ",
    worktreeStatus: status,
    originalPath: original,
  });
  expect(await readDiff(root, destination, "staged", changes, root)).toEqual({
    binary: false,
    before: "",
    after: "",
  });
  expect(await readDiff(root, destination, "unstaged", changes, root)).toEqual({
    binary: true,
    before: "",
    after: "",
    message: "バイナリの差分はテキスト表示できません。",
  });
});
it("reports both sides of a staged PDF removal with an untracked recreation", async () => {
  const root = await repo();
  const file = path.join(root, "document.pdf");
  await writeFile(file, "%PDF-1.4\n% Original version\n%%EOF\n");
  git(root, "add", "document.pdf");
  git(root, "commit", "-qm", "PDF");
  git(root, "rm", "document.pdf");
  await writeFile(file, "%PDF-1.4\n% Recreated version\n%%EOF\n");
  const changes = await getStatus(root, root);
  for (const stage of ["staged", "unstaged"] as const)
    expect(await readDiff(root, file, stage, changes, root)).toEqual({
      binary: true,
      before: "",
      after: "",
      message: "バイナリの差分はテキスト表示できません。",
    });
});
it.each(["pdf", "txt"] as const)(
  "shows a staged deletion when the .%s rename source is recreated as untracked",
  async (extension) => {
    const root = await repo();
    git(root, "config", "status.renames", "true");
    const source = path.join(root, `original.${extension}`);
    const destination = path.join(root, "destination.txt");
    const original =
      extension === "pdf" ? "%PDF-1.4\n% Original file\n%%EOF\n" : "Original text.\n";
    const recreated = original + "Recreated on disk.\n";
    await writeFile(source, original);
    git(root, "add", path.basename(source));
    git(root, "commit", "-qm", "Original");
    git(root, "mv", path.basename(source), "destination.txt");
    await writeFile(source, recreated);
    const changes = await getStatus(root, root);
    expect(changes.find((change) => change.path === destination)).toMatchObject({
      indexStatus: "R",
      worktreeStatus: " ",
      originalPath: source,
    });
    expect(changes.find((change) => change.path === source)).toMatchObject({
      indexStatus: "?",
      worktreeStatus: "?",
    });
    const binary = {
      before: "",
      after: "",
      binary: true,
      message: "バイナリの差分はテキスト表示できません。",
    };
    expect(await readDiff(root, source, "staged", changes, root)).toEqual(
      extension === "pdf" ? binary : { before: original, after: "", binary: false },
    );
    expect(await readDiff(root, source, "unstaged", changes, root)).toEqual(
      extension === "pdf" ? binary : { before: "", after: recreated, binary: false },
    );
  },
);

it("detects the worktree removal of a PDF that still has a staged modification", async () => {
  const root = await repo();
  git(root, "config", "status.renames", "true");
  const source = path.join(root, "original.pdf");
  const destination = path.join(root, "destination.txt");
  await writeFile(source, "%PDF-1.4\n% Committed file\n%%EOF\n");
  git(root, "add", "original.pdf");
  git(root, "commit", "-qm", "Original");
  await writeFile(source, "%PDF-1.4\n% Revised in the index\n%%EOF\n");
  git(root, "add", "original.pdf");
  await rename(source, destination);
  git(root, "add", "-N", "destination.txt");
  const changes = await getStatus(root, root);
  expect(changes.find((change) => change.path === source)).toMatchObject({
    indexStatus: "M",
    worktreeStatus: "D",
  });
  expect(changes.find((change) => change.path === destination)).toMatchObject({
    indexStatus: " ",
    worktreeStatus: "R",
    originalPath: source,
  });
  for (const stage of ["staged", "unstaged"] as const)
    expect(await readDiff(root, source, stage, changes, root)).toEqual({
      before: "",
      after: "",
      binary: true,
      message: "バイナリの差分はテキスト表示できません。",
    });
});

it("honors Git's nested, negated, repository and global exclusions without hiding tracked descendants", async () => {
  const root = await repo();
  const nested = path.join(root, "日本 語");
  const build = path.join(nested, "build");
  await mkdir(path.join(build, "deep"), { recursive: true });
  await writeFile(path.join(build, "deep", "tracked.bin"), "tracked");
  await writeFile(path.join(nested, "tracked.log"), "tracked");
  git(root, "add", ".");
  await writeFile(path.join(root, ".gitignore"), "*.log\n!keep.log\nbuild/\n");
  await writeFile(path.join(nested, ".gitignore"), "-cache\n!keep.local\n");
  await writeFile(path.join(root, ".git", "info", "exclude"), "*.local\n");
  const global = path.join(root, "global-excludes");
  await writeFile(global, "*.global\n");
  const config = path.join(root, "global-config");
  git(root, "config", "--file", config, "core.excludesFile", global);
  const files = ["activity.log", "keep.log", "keep.local", "hide.local", "hide.global", "-cache"];
  for (const name of files) await writeFile(path.join(nested, name), name);
  await writeFile(path.join(build, "hidden.bin"), "ignored");
  const index = path.join(root, ".git", "index");
  const before = await readFile(index);
  const mtime = (await stat(index)).mtimeMs;
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  try {
    expect(await ignoredNames(root, nested, [...files, "tracked.log", "build"])).toEqual(
      new Set(["activity.log", "hide.local", "hide.global", "-cache"]),
    );
    expect(await ignoredNames(root, build, ["deep", "hidden.bin"])).toEqual(
      new Set(["hidden.bin"]),
    );
    expect(await ignoredNames(root, root, [".git"])).toEqual(new Set());
    await writeFile(path.join(root, ".gitignore"), ".git/info/\n.cache/\n");
    expect(await ignoredNames(root, path.join(root, ".git"), ["info", "config"])).toEqual(
      new Set(["info"]),
    );
    expect(await ignoredNames(root, nested, [])).toEqual(new Set());
    expect(await ignoredNames(root, nested, ["keep.log"])).toEqual(new Set());
    expect(await readFile(index)).toEqual(before);
    expect((await stat(index)).mtimeMs).toBe(mtime);
  } finally {
    vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  }
});

it.skipIf(process.platform === "win32")(
  "treats pathspec syntax, newlines, and wildcard filenames as literal ignore candidates",
  async () => {
    const root = await repo();
    const nested = path.join(root, "[dir]");
    await mkdir(nested);
    const tracked = ["a.log", "[t].log"];
    for (const name of tracked) await writeFile(path.join(nested, name), "tracked");
    await mkdir(path.join(nested, "x*dir"));
    await writeFile(path.join(nested, "x*dir", "tracked"), "tracked");
    git(root, "add", ".");
    await writeFile(path.join(root, ".gitignore"), "*.log\nx*dir/\n");
    const files = ["*.log", "?.log", "[a].log", ":(glob)*.log", "a\nb.log", "a\\b.log"];
    for (const name of files) await writeFile(path.join(nested, name), "ignored");
    expect(await ignoredNames(root, nested, [...files, ...tracked, "x*dir"])).toEqual(
      new Set(files),
    );
  },
);

it("preserves nested directory candidates with unignored or tracked contents", async () => {
  const root = await repo();
  const hidden = "left/generated";
  const mixed = "right/generated";
  const tracked = "other/generated";
  const candidates = [hidden, mixed, tracked];
  await writeFile(
    path.join(root, ".gitignore"),
    candidates.map((name) => `/${name}/*\n`).join("") + `!/${mixed}/keep.txt\n`,
  );
  for (const name of candidates) {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(path.join(root, name, "ignored.txt"), "ignored");
  }
  await writeFile(path.join(root, mixed, "keep.txt"), "unignored");
  await writeFile(path.join(root, tracked, "versioned.txt"), "tracked");
  git(root, "add", "-f", `${tracked}/versioned.txt`);
  expect(await ignoredNames(root, root, candidates, new Set(candidates))).toEqual(
    new Set([hidden]),
  );
});

it("checks a large NUL-delimited batch without an argv or Git output overflow", async () => {
  const root = await repo();
  await writeFile(path.join(root, ".gitignore"), "*.ignored\n");
  const names = Array.from({ length: 9000 }, (_, i) => i + "-".repeat(230) + ".ignored");
  expect(Buffer.byteLength(names.join("\0"))).toBeGreaterThan(2 * 1024 * 1024);
  expect(await ignoredNames(root, root, ["first", ...names, "last"])).toEqual(new Set(names));
});
it("never invokes configured fsmonitor, textconv, or external diff", async () => {
  const root = await repo();
  await writeFile(path.join(root, "file"), "before");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  await writeFile(path.join(root, "file"), "after");
  const marker = path.join(root, "executed");
  const command = `touch ${marker}`;
  git(root, "config", "core.fsmonitor", command);
  git(root, "config", "diff.external", command);
  git(root, "config", "diff.evil.textconv", command);
  await writeFile(path.join(root, ".gitattributes"), "* diff=evil\n");
  const changes = await getStatus(root, root);
  await readDiff(root, path.join(root, "file"), "staged", changes, root);
  await readDiff(root, path.join(root, "file"), "unstaged", changes, root);
  await expect(stat(marker)).rejects.toThrow();
});
it("keeps a selected file readable in both stages when it moves again after staging", async () => {
  const root = await repo();
  const source = "下書き/原稿.txt";
  const middle = "中間/原稿.txt";
  const destination = "冊子/原稿.txt";
  const sameName = "別/原稿.txt";
  const text = "Draft contents.\nSecond line.\n";
  for (const name of [source, middle, destination, sameName])
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await writeFile(path.join(root, source), text);
  await writeFile(path.join(root, sameName), "An unrelated file with the same name.\n");
  git(root, "config", "status.renames", "true");
  git(root, "add", "--", source, sameName);
  git(root, "commit", "-qm", "Base");
  git(root, "mv", "--", source, middle);

  const key = Buffer.alloc(32, 67);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const folder = workspace.id(path.join(root, "中間"));
  const otherFolder = workspace.id(path.join(root, "別"));
  const operation = createViewerOperation({ home: root }, key);
  const selected = workspace.id(path.join(root, middle));
  const context = { root, selected, diffMode: true };
  const list = (id: string) => operation({ op: "list", id, context, changedOnly: true });
  await expect(list(folder)).resolves.toMatchObject({
    entries: [{ id: selected, name: path.basename(middle), deleted: false, changed: true }],
    selected: { id: selected },
  });

  await rename(path.join(root, middle), path.join(root, destination));
  git(root, "add", "-N", "--", destination);
  expect(git(root, "status", "--porcelain=v1", "-z").split("\0")).toEqual([
    "R  " + middle,
    source,
    " R " + destination,
    middle,
    "",
  ]);
  const index = path.join(root, ".git", "index");
  const before = await readFile(index);
  await expect(list(folder)).resolves.toMatchObject({
    entries: [{ id: selected, name: path.basename(middle), deleted: true, changed: true }],
    selected: { id: selected, path: path.join(root, middle), deleted: true },
  });
  await expect(list(otherFolder)).resolves.toMatchObject({ entries: [] });
  await expect(operation({ op: "tree-git", context, ids: [folder] })).resolves.toMatchObject({
    folders: {
      [folder]: { changedIds: [], deleted: [{ id: selected, name: path.basename(middle) }] },
    },
    selected: { id: selected, deleted: true },
  });
  const diff = (id: string, stage: "unstaged" | "staged") =>
    operation({ op: "diff", context, id, stage });
  await expect(operation({ op: "diff-stages", context, id: selected })).resolves.toEqual({
    stages: ["unstaged", "staged"],
  });
  await expect(diff(selected, "staged")).resolves.toEqual({
    before: text,
    after: text,
    binary: false,
    notice: `移動・名前変更: ${source} → ${middle}（本文の変更なし）`,
  });
  await expect(diff(selected, "unstaged")).resolves.toEqual({
    before: text,
    after: "",
    binary: false,
  });
  await expect(diff(workspace.id(path.join(root, destination)), "unstaged")).resolves.toEqual({
    before: text,
    after: text,
    binary: false,
    notice: `移動・名前変更: ${middle} → ${destination}（本文の変更なし）`,
  });
  expect(await readFile(index)).toEqual(before);
});

it("shows an empty staged deletion when the working file moves back with intent to add", async () => {
  const root = await repo();
  const top = path.join(root, "表示 範囲");
  const source = "表示 範囲/原本.txt";
  const middle = "別領域/中間.txt";
  const restored = path.join(root, source);
  await mkdir(top);
  await mkdir(path.dirname(path.join(root, middle)));
  await writeFile(restored, "");
  git(root, "config", "status.renames", "true");
  git(root, "add", "--", source);
  git(root, "commit", "-qm", "Track the empty file");
  git(root, "mv", "--", source, middle);
  await rename(path.join(root, middle), restored);
  git(root, "add", "-N", "--", source);
  expect(git(root, "status", "--porcelain=v1", "-z", "--", "表示 範囲")).toBe(
    "DA " + source + "\0",
  );
  const index = path.join(root, ".git", "index");
  const before = await readFile(index);
  const key = Buffer.alloc(32, 68);
  const operation = createViewerOperation({ home: root }, key);
  const empty = { before: "", after: "", binary: false };
  for (const scope of [root, top]) {
    const workspace = new Workspace(root, key);
    await workspace.open(scope);
    const id = workspace.id(restored);
    const context = { root: scope, selected: id, diffMode: true };
    await expect(operation({ op: "diff-stages", context, id })).resolves.toEqual({
      stages: ["unstaged", "staged"],
    });
    await expect(operation({ op: "diff", context, id, stage: "staged" })).resolves.toEqual({
      ...empty,
      notice: "空のファイルを削除（本文の変更なし）",
    });
    await expect(operation({ op: "diff", context, id, stage: "unstaged" })).resolves.toEqual({
      ...empty,
      notice:
        scope === root
          ? `移動・名前変更: ${middle} → ${source}（本文の変更なし）`
          : "空のファイルを追加（本文の変更なし）",
    });
  }
  expect(await readFile(index)).toEqual(before);
});

it.each(["txt", "pdf", "png"])(
  "displays the visible destination independently of an out-of-scope .%s rename source",
  async (extension) => {
    const root = await repo();
    const sub = path.join(root, "visible");
    await mkdir(sub);
    const original = path.join(root, `private-old.${extension}`),
      moved = path.join(sub, "moved.txt");
    await writeFile(original, "common one\ncommon two\ncommon three\nprivate-old-secret\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "base");
    await rename(original, moved);
    await writeFile(moved, "common one\ncommon two\ncommon three\npublic current\n");
    git(root, "add", "-A");
    const scoped = await getStatus(root, sub);
    const all = await getStatus(root, root);
    expect(all.find((change) => change.path === moved)?.originalPath).toBe(original);
    const scopedDiff = await readDiff(root, moved, "staged", scoped, sub);
    expect(scopedDiff.before).not.toContain("private-old-secret");
    expect(scopedDiff.after).toContain("public current");
    // Defensive enforcement still holds if a Git version/status provider includes
    // the original path even for a destination-only subtree query.
    const defensive = await readDiff(
      root,
      moved,
      "staged",
      all.filter((change) => change.path === moved),
      sub,
    );
    expect(defensive.before).toBe("");
    expect(defensive.after).toContain("public current");
    expect(defensive.notice).toContain("表示範囲外");
    await expect(readDiff(root, original, "staged", all, sub)).rejects.toThrow();
  },
);

it("never lazy-fetches missing promisor blobs or writes objects when reading a partial clone", async () => {
  const origin = await repo();
  await writeFile(path.join(origin, "file.txt"), "synthetic offline fixture\n");
  git(origin, "add", ".");
  git(origin, "commit", "-qm", "fixture");
  git(origin, "config", "uploadpack.allowFilter", "true");
  const container = await mkdtemp(path.join(os.tmpdir(), "ev-promisor-"));
  dirs.push(container);
  const clone = path.join(container, "clone");
  // file:// is used only to create a synthetic fixture, never an external remote.
  git(origin, "clone", "--quiet", "--filter=blob:none", "--no-checkout", `file://${origin}`, clone);
  const oid = git(origin, "rev-parse", "HEAD:file.txt").trim();
  const missing = () =>
    git(clone, "rev-list", "--objects", "--all", "--missing=print").includes(`?${oid}`);
  expect(missing()).toBe(true);
  const pack = path.join(clone, ".git", "objects", "pack");
  const before = (await readdir(pack)).sort();
  await expect(readDiff(clone, path.join(clone, "file.txt"), "staged", [], clone)).rejects.toThrow(
    "自動取得はしません",
  );
  await getStatus(clone, clone);
  expect(missing()).toBe(true);
  expect((await readdir(pack)).sort()).toEqual(before);
});
it("treats Git pathspec characters as literal filenames", async () => {
  const root = await repo();
  const file = path.join(root, ":(glob)*.txt");
  await writeFile(file, "literal before");
  git(root, "--literal-pathspecs", "add", ".");
  git(root, "commit", "-qm", "literal");
  await writeFile(file, "literal after");
  expect(await readDiff(root, file, "unstaged", await getStatus(root, root), root)).toMatchObject({
    before: "literal before",
    after: "literal after",
  });
});

for (const filter of ["clean", "process"])
  it(`refuses status before executing a configured ${filter} filter`, async () => {
    const root = await repo();
    const file = path.join(root, "file.txt");
    await writeFile(file, "before\n");
    await writeFile(path.join(root, ".gitattributes"), "file.txt filter=audit\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "fixture");
    const marker = path.join(root, "executed");
    const helper = path.join(root, "helper.cjs");
    await writeFile(
      helper,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "executed"); process.stdin.pipe(process.stdout);`,
    );
    git(root, "config", `filter.audit.${filter}`, `"${process.execPath}" "${helper}"`);
    await writeFile(file, "change\n"); // Equal size: status must compare content, not only stat.
    const before = await readFile(path.join(root, ".git", "index"));
    await expect(getStatus(root, root)).rejects.toThrow("外部Gitフィルター");
    await expect(stat(marker)).rejects.toThrow();
    expect(await readFile(path.join(root, ".git", "index"))).toEqual(before);
    expect(await readDiff(root, file, "unstaged", [], root)).toMatchObject({
      before: "before\n",
      after: "change\n",
    });
  });
it("does not recurse into a submodule or execute its clean filter during parent status", async () => {
  const root = await repo();
  const origin = await repo();
  await writeFile(path.join(origin, "file.txt"), "before\n");
  await writeFile(path.join(origin, ".gitattributes"), "file.txt filter=audit\n");
  git(origin, "add", ".");
  git(origin, "commit", "-qm", "fixture");
  git(root, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", origin, "sub");
  git(root, "commit", "-qm", "submodule fixture");
  const sub = path.join(root, "sub");
  const marker = path.join(root, "executed");
  const helper = path.join(root, "helper.cjs");
  await writeFile(
    helper,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "executed"); process.stdin.pipe(process.stdout);`,
  );
  git(sub, "config", "filter.audit.clean", `"${process.execPath}" "${helper}"`);
  git(root, "config", "status.submoduleSummary", "true");
  await writeFile(path.join(sub, ".gitignore"), "*.log\n");
  await writeFile(path.join(sub, "ignored.log"), "ignored");
  await writeFile(path.join(sub, "file.txt"), "change\n");
  const before = await readFile(path.join(root, ".git", "index"));
  await getStatus(root, root);
  expect(await ignoredNames(root, root, ["sub"])).toEqual(new Set());
  expect(await ignoredNames(root, sub, ["file.txt", "ignored.log", ".git"])).toEqual(
    new Set(["ignored.log"]),
  );
  await expect(stat(marker)).rejects.toThrow();
  expect(await readFile(path.join(root, ".git", "index"))).toEqual(before);
});

it("keeps submodule pointer updates out of parent diffs and compares files in an explicitly opened submodule", async () => {
  const root = await repo();
  const origin = await repo();
  const name = "notes.txt";
  await writeFile(path.join(origin, name), "Original nested notes.\n");
  git(origin, "add", "--", name);
  git(origin, "commit", "-qm", "Nested notes");
  const original = git(origin, "rev-parse", "HEAD").trim();
  git(root, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", origin, "sub");
  const sub = path.join(root, "sub");
  const nested = path.join(sub, name);
  const sibling = path.join(root, name);
  await writeFile(sibling, "Original parent notes.\n");
  git(root, "add", "--", name);
  git(root, "commit", "-qm", "Parent notes and original submodule");
  git(
    sub,
    "-c",
    "user.name=Miru test",
    "-c",
    "user.email=miru@example.test",
    "commit",
    "--allow-empty",
    "-qm",
    "Advance only the submodule pointer",
  );
  const next = git(sub, "rev-parse", "HEAD").trim();
  expect(next).not.toBe(original);

  const key = Buffer.alloc(32, 29);
  const workspace = new Workspace(root, key);
  await workspace.open(root);
  const parent = { root, diffMode: true, selected: null };
  const operation = createViewerOperation({ home: root }, key);
  const parentId = workspace.id(root);
  const subId = workspace.id(sub);
  const siblingId = workspace.id(sibling);
  const parentGit = () => operation({ op: "tree-git", context: parent, ids: [parentId] });

  expect(git(root, "status", "--porcelain=v1", "--ignore-submodules=dirty")).toBe(" M sub\n");
  await expect(parentGit()).resolves.toMatchObject({
    git: "ready",
    folders: { [parentId]: { changedIds: [], deleted: [] } },
  });
  git(root, "add", "--", "sub");
  expect(git(root, "status", "--porcelain=v1", "--ignore-submodules=dirty")).toBe("M  sub\n");
  expect(git(root, "ls-tree", "HEAD", "--", "sub")).toBe(`160000 commit ${original}\tsub\n`);
  expect(git(root, "ls-files", "--stage", "--", "sub")).toBe(`160000 ${next} 0\tsub\n`);

  await writeFile(sibling, "Revised parent notes.\n");
  await writeFile(nested, "Revised nested notes.\n");
  const parentIndex = path.join(root, ".git", "index");
  const nestedIndex = path.resolve(sub, git(sub, "rev-parse", "--git-path", "index").trim());
  const before = [await readFile(parentIndex), await readFile(nestedIndex)];
  await expect(parentGit()).resolves.toMatchObject({
    git: "ready",
    folders: { [parentId]: { changedIds: [siblingId], deleted: [] } },
  });
  await expect(
    operation({ op: "diff", context: parent, id: siblingId, stage: "unstaged" }),
  ).resolves.toEqual({
    before: "Original parent notes.\n",
    after: "Revised parent notes.\n",
    binary: false,
  });

  const opened = await operation({ op: "top", context: parent, id: subId });
  expect(opened).toMatchObject({ root: { displayPath: sub } });
  await workspace.open(sub);
  const id = workspace.id(nested);
  const context = { root: sub, diffMode: true, selected: id };
  await expect(operation({ op: "diff-stages", context, id })).resolves.toEqual({
    stages: ["unstaged"],
  });
  await expect(operation({ op: "diff", context, id, stage: "unstaged" })).resolves.toEqual({
    before: "Original nested notes.\n",
    after: "Revised nested notes.\n",
    binary: false,
  });
  expect([await readFile(parentIndex), await readFile(nestedIndex)]).toEqual(before);
});

it("fails closed for a filter inherited only from global configuration", async () => {
  const root = await repo();
  const config = path.join(root, "synthetic-global-config");
  await writeFile(config, '[filter "unused"]\n\tclean = must-not-execute\n');
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  try {
    await expect(getStatus(root, root)).rejects.toThrow("外部Gitフィルター");
  } finally {
    vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  }
});
