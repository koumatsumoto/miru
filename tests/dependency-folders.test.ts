import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { dependencyFolderKind } from "../src/shared/dependency-folders";
import { searchContents } from "../src/server/search/content";
import { readContent } from "../src/server/file/read";
import { checkoutEnvironment } from "../src/server/git-environment";
import { listDirectory } from "../src/server/tree/directory";
import { searchWorktreePaths } from "../src/server/search/git-inventory";
import { searchInRoot } from "../src/server/search/paths";
import { parseTreeQuery, searchTree } from "../src/server/tree/filter";
import { Workspace } from "../src/server/workspace";

it("recognizes conventional install locations without claiming source or build folders", () => {
  expect(dependencyFolderKind("/repo/node_modules")).toBe("node");
  expect(dependencyFolderKind("/repo/.venv")).toBe("python");
  expect(dependencyFolderKind("/home/user/.nuget/packages")).toBe("nuget");
  expect(dependencyFolderKind("C:\\Users\\user\\.NUGET\\PACKAGES")).toBe("nuget");
  expect(dependencyFolderKind("\\\\computer\\share\\NODE_MODULES")).toBe("node");
  expect(dependencyFolderKind("C:\\repo\\.VENV")).toBe("python");
  for (const directory of [
    "/repo/NODE_MODULES",
    "/repo/.VENV",
    "/repo/.NUGET/packages",
    "/repo/.nuget/PACKAGES",
    "/repo/packages",
    "/repo/dist",
    "/repo/bin",
    "/repo/vendor",
    "/repo/site-packages",
    "/repo/.venv-example",
    "/repo/node_modules/nested",
    "/repo/example\\node_modules",
  ])
    expect(dependencyFolderKind(directory)).toBeUndefined();
});

it("keeps install folders visible while parent search does not consume their files", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "miru-install-folders-"));
  try {
    const files = [
      "node_modules/hidden/needle.js",
      ".venv/lib/needle.py",
      ".nuget/packages/one/needle.cs",
      "packages/needle.ts",
      "dist/needle.txt",
    ];
    for (const relative of files) {
      const file = path.join(temp, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "source");
    }
    const workspace = new Workspace(temp);
    await workspace.open(temp);
    const root = workspace.root!;
    const nodeRoot = path.join(root, "node_modules");
    const changed = path.join(nodeRoot, "hidden", "needle.js");
    const removed = path.join(nodeRoot, "hidden", "needle-deleted.js");
    const options = {
      repo: null,
      changes: [
        { path: changed, indexStatus: "M", worktreeStatus: " " },
        { path: removed, indexStatus: "D", worktreeStatus: " " },
      ],
      excludeIgnored: false,
      changedOnly: false,
    };
    const query = parseTreeQuery("needle");
    const initial = await listDirectory(workspace, root, []);
    expect(initial.filter((entry) => entry.directory).map(({ name }) => name)).toContain(
      "node_modules",
    );
    const normal = await searchTree(workspace, query, options);
    expect(normal.entries.map(({ displayPath }) => displayPath).sort()).toEqual([
      "dist/needle.txt",
      "packages/needle.ts",
    ]);
    expect(normal.truncated).toBe(false);
    const header = await searchInRoot(workspace, "needle");
    expect(header.results.map(({ displayPath }) => displayPath).sort()).toEqual([
      path.join("dist", "needle.txt"),
      path.join("packages", "needle.ts"),
    ]);
    const namedFolder = await searchInRoot(workspace, "node_modules");
    expect(namedFolder.results.map(({ name, directory }) => [name, directory])).toEqual([
      ["node_modules", true],
    ]);
    const changedOnly = await searchTree(workspace, query, { ...options, changedOnly: true });
    expect(changedOnly.entries.map(({ path }) => path).sort()).toEqual([removed, changed]);
    await workspace.open(nodeRoot, root);
    const focused = await searchTree(workspace, query, { ...options, changes: [] });
    expect(focused.entries.map(({ displayPath }) => displayPath)).toEqual(["hidden/needle.js"]);
    const focusedHeader = await searchInRoot(workspace, "needle");
    expect(focusedHeader.results.map(({ displayPath }) => displayPath)).toEqual([
      path.join("hidden", "needle.js"),
    ]);
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
});

it.skipIf(process.platform === "win32")(
  "finds source inside a differently cased POSIX folder",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "miru-install-case-"));
    try {
      const folder = path.join(root, "NODE_MODULES");
      await mkdir(folder);
      await writeFile(path.join(folder, "manual.txt"), "handwritten source");
      const workspace = new Workspace(root);
      await workspace.open(root);
      const names = await searchInRoot(workspace, "manual.txt");
      const content = await searchContents(workspace, "handwritten");
      expect(names.results.map(({ displayPath }) => displayPath)).toEqual([
        "NODE_MODULES/manual.txt",
      ]);
      expect(content.results.map(({ displayPath, line }) => [displayPath, line])).toEqual([
        ["NODE_MODULES/manual.txt", 1],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.each(["plain", "git"])(
  "searches ordinary files named like install directories in a %s workspace, not installed contents",
  async (mode) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "miru-install-name-files-"));
    try {
      const files = ["docs/node_modules", "docs/.venv", "docs/.nuget/packages"];
      const installed = [
        "project/node_modules/module/index.js",
        "project/.venv/lib/module.py",
        "project/.nuget/packages/package/readme.md",
      ];
      for (const relative of [...files, ...installed, "docs/.env.example"]) {
        const target = path.join(root, relative);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, "SearchMarker");
      }
      const workspace = new Workspace(root);
      await workspace.open(root);
      const top = workspace.root!;
      if (mode === "git") {
        const options = {
          cwd: root,
          env: {
            ...checkoutEnvironment(),
            GIT_CONFIG_COUNT: "0",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: os.devNull,
          },
        };
        execFileSync("git", ["init", "-q"], options);
        const inventory = await searchWorktreePaths(top, new AbortController().signal);
        expect(inventory?.incomplete).toBe(false);
        expect([...inventory!.paths].sort()).toEqual(files.toSorted());
        // A tracked dependency still cannot contribute content to search.
        execFileSync("git", ["add", "-f", "--", ...installed, files[0]!], options);
      }
      const search = await searchContents(workspace, "SearchMarker");
      expect(search.truncated).toBe(false);
      expect(search.results.map(({ displayPath }) => displayPath).sort()).toEqual(files.toSorted());
      // Search exclusion is not an exclusion from ordinary, explicit local-file viewing.
      const selected = path.join(top, "project", "node_modules", "module", "index.js");
      await workspace.open(selected, top);
      expect(workspace.selected).toBe(selected);
      const target = await workspace.resolve(workspace.id(selected));
      expect((await readContent(target, workspace.root!)).text).toBe("SearchMarker");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
