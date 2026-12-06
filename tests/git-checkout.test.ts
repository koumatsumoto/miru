import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { checkoutEnvironment } from "../src/server/git-environment";
import { createViewerOperation } from "../src/server/viewer-operations";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
  });
}

it.each([
  { autocrlf: "false", ending: "\n" },
  { autocrlf: "true", ending: "\r\n" },
])(
  "compares original bytes from a Japanese-path checkout with core.autocrlf=$autocrlf",
  async ({ autocrlf, ending }) => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-checkout-")));
    try {
      // Use a real empty file: Git for Windows cannot open Node's os.devNull here.
      const config = path.join(base, "gitconfig");
      await writeFile(config, "");
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_GLOBAL", config);
      const source = path.join(base, "元のリポジトリ");
      const checkout = path.join(base, "日本語 checkout");
      const name = "四半期 日報.txt";
      const baseText = "集計: Café\n備考: 確認中\n";
      const stagedText = "集計: Cafe\u0301\n備考: 確認中\n";
      const workingText = "集計: Cafe\u0301\n備考: 確認済み\n";
      const worktreeSpelling = (text: string) => text.replaceAll("\n", ending);
      await mkdir(source);
      git(source, "init", "-q");
      git(source, "config", "user.name", "Miru test");
      git(source, "config", "user.email", "miru@example.test");
      git(source, "config", "core.autocrlf", "false");
      await writeFile(path.join(source, ".gitattributes"), "*.txt text\n");
      await writeFile(path.join(source, name), baseText);
      git(source, "add", ".");
      git(source, "commit", "-qm", "Base text");
      // Pin the otherwise platform-native ending; autocrlf=true still selects CRLF.
      git(
        base,
        "clone",
        "-q",
        "--config",
        "core.eol=lf",
        "--config",
        "core.autocrlf=" + autocrlf,
        source,
        checkout,
      );
      const file = path.join(checkout, name);
      expect(await readFile(file)).toEqual(Buffer.from(worktreeSpelling(baseText)));
      expect(git(checkout, "show", "HEAD:" + name)).toEqual(Buffer.from(baseText));

      const operation = createViewerOperation({ home: base, target: file }, Buffer.alloc(32, 3));
      const state = await operation({ op: "state" });
      if (!("root" in state) || !state.root || !state.selected) throw new Error("Expected file");
      const { id } = state.selected;
      const context = { root: state.root.displayPath, selected: id, diffMode: false };
      const stages = () => operation({ op: "diff-stages", context, id });
      expect(await stages()).toEqual({ stages: [] });

      await writeFile(file, worktreeSpelling(stagedText));
      git(checkout, "add", "--", name);
      expect(git(checkout, "show", ":" + name)).toEqual(Buffer.from(stagedText));
      expect(await stages()).toEqual({ stages: ["staged"] });
      await writeFile(file, worktreeSpelling(workingText));
      const index = path.join(checkout, ".git", "index");
      const beforeRead = await readFile(index);
      expect(await stages()).toEqual({ stages: ["unstaged", "staged"] });
      expect(await operation({ op: "diff", context, id, stage: "staged" })).toEqual({
        before: baseText,
        after: stagedText,
        binary: false,
      });
      expect(await operation({ op: "diff", context, id, stage: "unstaged" })).toEqual({
        before: stagedText,
        after: worktreeSpelling(workingText),
        binary: false,
      });
      expect(await operation({ op: "read", context, id })).toMatchObject({
        text: worktreeSpelling(workingText),
      });
      expect(await readFile(index)).toEqual(beforeRead);
    } finally {
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "shows complete Git changes when Git is the only executable on the viewer's PATH",
  async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-only-")));
    try {
      const root = path.join(base, "checkout");
      const bin = path.join(base, "bin");
      await Promise.all([mkdir(root), mkdir(bin)]);
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
      git(root, "init", "-q");
      const file = path.join(root, "notes.txt");
      await writeFile(file, "staged text\n");
      git(root, "add", "--", "notes.txt");
      await writeFile(file, "working text\n");
      const gitExecutable = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" });
      await symlink(gitExecutable.replace(/\n$/u, ""), path.join(bin, "git"));
      vi.stubEnv("PATH", bin);
      const operation = createViewerOperation({ home: base, target: file }, Buffer.alloc(32, 3));
      const state = await operation({ op: "state" });
      if (!("root" in state) || !state.root || !state.selected) throw new Error("Expected file");
      const context = { root, selected: state.selected.id, diffMode: true };
      const result = await operation({ op: "tree-git", ids: [state.root.id], context });
      expect(result).toMatchObject({
        git: "ready",
        folders: { [state.root.id]: { changedIds: [state.selected.id] } },
      });
      expect(result).not.toHaveProperty("gitMessage");
    } finally {
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    }
  },
);

it("uses the selected checkout's index and ignore rules when both checkouts have a Git metadata file", async () => {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-worktree-")));
  try {
    const config = path.join(base, "gitconfig");
    await writeFile(config, "");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", config);

    const primary = path.join(base, "原本 リポジトリ");
    const linked = path.join(base, "別の 作業ツリー");
    const metadata = path.join(base, "共有 Git 管理");
    const name = "同じ 名前.txt";
    const initial = "Committed text.\n";
    const rows = [
      {
        root: primary,
        ignored: "調査-原本.txt",
        visible: "調査-別.txt",
        staged: "Primary index.\n",
      },
      { root: linked, ignored: "調査-別.txt", visible: "調査-原本.txt", staged: "Linked index.\n" },
    ];
    await mkdir(primary);
    git(primary, "init", "-q", "--separate-git-dir=" + metadata);
    await writeFile(path.join(primary, name), initial);
    git(primary, "add", "--", name);
    git(
      primary,
      "-c",
      "user.name=Miru test",
      "-c",
      "user.email=miru@example.test",
      "commit",
      "-qm",
      "Base",
    );
    git(primary, "worktree", "add", "-q", "--detach", linked);
    git(primary, "config", "extensions.worktreeConfig", "true");

    const operation = createViewerOperation({ home: base }, Buffer.alloc(32, 18));
    const contexts = [];
    for (const row of rows) {
      expect(await readFile(path.join(row.root, ".git"), "utf8")).toMatch(/^gitdir: /u);
      const excludes = path.join(base, path.basename(row.root) + ".ignore");
      await writeFile(excludes, row.ignored + "\n");
      git(row.root, "config", "--worktree", "core.excludesFile", excludes);
      await writeFile(path.join(row.root, name), row.staged);
      git(row.root, "add", "--", name);
      await writeFile(path.join(row.root, row.ignored), "Research memo, ignored here.\n");
      await writeFile(path.join(row.root, row.visible), "Research memo, visible here.\n");
      const index = path.resolve(
        row.root,
        git(row.root, "rev-parse", "--git-path", "index")
          .toString("utf8")
          .replace(/\r?\n$/u, ""),
      );
      const state = await operation({ op: "state", target: path.join(row.root, name) });
      if (!("root" in state) || !state.root || !state.selected) throw new Error("Expected file");
      const context = { root: state.root.displayPath, selected: state.selected.id, diffMode: true };
      contexts.push({ row, id: state.selected.id, context, index, bytes: await readFile(index) });
    }
    expect(new Set(contexts.map(({ index }) => index)).size).toBe(2);

    await Promise.all(
      contexts.map(async ({ row, id, context }) => {
        await expect(operation({ op: "diff", stage: "staged", id, context })).resolves.toEqual({
          before: initial,
          after: row.staged,
          binary: false,
        });
        await expect(
          operation({
            op: "tree-search",
            query: "調査",
            excludeIgnored: true,
            changedOnly: false,
            context,
          }),
        ).resolves.toMatchObject({
          git: "ready",
          entries: [{ path: path.join(row.root, row.visible) }],
          truncated: false,
        });
      }),
    );
    for (const { row, context } of contexts) {
      await expect(
        operation({ op: "content-search", query: "Research memo", context }),
      ).resolves.toMatchObject({
        results: [{ displayPath: row.visible }],
        truncated: false,
      });
    }
    for (const { index, bytes } of contexts) expect(await readFile(index)).toEqual(bytes);
  } finally {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "win32")(
  "reads both Git stages after an external case-only rename without altering the index",
  async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-checkout-case-")));
    const config = path.join(root, ".git", "fixture-global-config");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", config);
    try {
      git(root, "init", "-q");
      await writeFile(config, "");
      git(root, "config", "core.ignoreCase", "true");
      git(root, "config", "core.autocrlf", "false");
      const old = path.join(root, "notes.txt");
      const live = path.join(root, "Notes.txt");
      await writeFile(old, "committed\n");
      git(root, "add", "--", "notes.txt");
      git(
        root,
        "-c",
        "user.name=Miru test",
        "-c",
        "user.email=miru@example.test",
        "commit",
        "-qm",
        "Base",
      );
      await writeFile(old, "staged\n");
      git(root, "add", "--", "notes.txt");
      // Rename outside Git. The directory lists Notes.txt; the index still records notes.txt.
      const temporary = path.join(root, "temporary.txt");
      await rename(old, temporary);
      await rename(temporary, live);
      await writeFile(live, "working\n");
      expect(git(root, "ls-files", "-z").toString()).toBe("notes.txt\0");
      const index = path.join(root, ".git", "index");
      const snapshot = await readFile(index);

      const api = createViewerOperation({ target: root }, Buffer.alloc(32, 71));
      const state = await api({ op: "state" });
      if (!("root" in state) || !state.root) throw new Error("Expected the browse root");
      const context = { root: state.root.displayPath, selected: null, diffMode: false };
      const listing = await api({ op: "list", id: state.root.id, phase: "plain", context });
      if (!("entries" in listing)) throw new Error("Expected Explorer entries");
      const row = listing.entries.find(({ name }) => name === "Notes.txt");
      if (!row) throw new Error("Expected the on-disk name in Explorer");
      const id = row.id;
      const overlay = await api({ op: "tree-git", ids: [state.root.id], context });
      if (!("git" in overlay)) throw new Error("Expected Explorer Git metadata");
      expect(overlay.git, overlay.gitMessage).toBe("ready");
      expect(overlay).toMatchObject({
        folders: { [state.root.id]: { changedIds: [id] } },
      });
      await expect(api({ op: "read", id, context })).resolves.toMatchObject({ text: "working\n" });
      await expect(api({ op: "diff-stages", id, context })).resolves.toMatchObject({
        stages: ["unstaged", "staged"],
      });
      await expect(api({ op: "diff", stage: "unstaged", id, context })).resolves.toMatchObject({
        before: "staged\n",
        after: "working\n",
      });
      await expect(api({ op: "diff", stage: "staged", id, context })).resolves.toMatchObject({
        before: "committed\n",
        after: "staged\n",
      });
      expect(await readFile(index)).toEqual(snapshot);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
