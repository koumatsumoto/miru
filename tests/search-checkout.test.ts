import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { checkoutEnvironment } from "../src/server/git-environment";
import { createViewerOperation } from "../src/server/viewer-operations";
import { isNavigationState } from "../src/shared/viewer-api";
import { Workspace } from "../src/server/workspace";

it.each(["ordinary folder", "Git worktree"] as const)(
  "keeps name and full-text search under the selected %s top with Japanese and spaces",
  async (scope) => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-filename-search-")));
    try {
      const top = path.join(home, "閲覧 Top");
      const parts = ["記録 Archive", "第1期", "確認 日報.txt"];
      const file = path.join(top, ...parts);
      const outside = path.join(home, ...parts);
      for (const [target, text] of [
        [file, "表示対象の原文\n"],
        [outside, "別フォルダの原文\n"],
      ]) {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, text);
      }

      if (scope === "Git worktree") {
        const globalConfig = path.join(home, "fixture.gitconfig");
        await writeFile(globalConfig, "");
        execFileSync("git", ["-C", home, "init", "-q"], {
          env: {
            ...checkoutEnvironment(),
            GIT_CONFIG_GLOBAL: globalConfig,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_COUNT: "0",
          },
        });
      }

      const operation = createViewerOperation({ home, target: top }, Buffer.alloc(32, 9));
      const start = await operation({ op: "state" });
      if (!isNavigationState(start) || !start.root) throw new Error("Expected the current top");
      expect(start.root.displayPath).toBe(top);
      const context = { root: start.root.displayPath, selected: null, diffMode: false };

      const bodyMatches = await operation({ op: "content-search", context, query: "原文" });
      expect(bodyMatches).toEqual({
        results: [
          {
            id: expect.any(String),
            displayPath: parts.join("/"),
            line: 1,
            snippet: "表示対象の原文",
          },
        ],
        truncated: false,
      });

      const matches = await operation({ op: "search", context, query: parts.join("/") });
      expect(matches).toEqual({
        results: [
          {
            id: expect.any(String),
            name: "確認 日報.txt",
            displayPath: path.join(...parts),
            directory: false,
          },
        ],
        truncated: false,
      });
      if (!("results" in matches)) throw new Error("Expected filename results");
      const opened = await operation({ op: "openSearch", context, id: matches.results[0].id });
      if (!isNavigationState(opened) || !opened.root || !opened.selected)
        throw new Error("Expected the found file");
      expect(opened.root.displayPath).toBe(path.dirname(file));
      expect(opened.selected.path).toBe(file);
      await expect(
        operation({
          op: "read",
          context: { root: opened.root.displayPath, selected: opened.selected.id, diffMode: false },
          id: opened.selected.id,
        }),
      ).resolves.toMatchObject({ binary: false, text: "表示対象の原文\n" });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("does not navigate to a folder in place of a full-text search result's line", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-line-search-")));
  try {
    const file = path.join(home, "確認-note.txt");
    const previous = path.join(home, "previous.txt");
    await writeFile(file, "beginning\nline from the full-text result\n");
    await writeFile(previous, "the previously selected file");
    const operation = createViewerOperation({ home }, Buffer.alloc(32, 2));
    const before = await operation({ op: "state", target: previous });
    if (!isNavigationState(before) || !before.root || !before.selected)
      throw new Error("Expected the previous selection");
    const context = {
      root: before.root.displayPath,
      selected: before.selected.id,
      diffMode: false,
    };
    const matches = await operation({ op: "content-search", query: "full-text result", context });
    if (!("results" in matches) || matches.results.length !== 1)
      throw new Error("Expected one full-text result");
    const result = matches.results[0];
    expect(result).toMatchObject({ displayPath: "確認-note.txt", line: 2 });

    const open = Workspace.prototype.open;
    const replaced = vi.spyOn(Workspace.prototype, "open").mockImplementationOnce(async function (
      this: Workspace,
      target,
      boundary,
    ) {
      // The user finished another interactive file operation after the server resolved the search hit.
      expect(target).toBe(file);
      await rename(file, path.join(home, "archived.txt"));
      await mkdir(file);
      return open.call(this, target, boundary);
    });
    try {
      await expect(
        operation({
          op: "openSearch",
          id: result.id,
          location: { from: 2, to: 2 },
          context,
        }),
      ).rejects.toThrow("もう一度検索してください");
      expect(replaced).toHaveBeenCalledOnce();
    } finally {
      replaced.mockRestore();
    }
    expect(await operation({ op: "refresh", context })).toEqual(before);

    const folders = await operation({ op: "search", query: "確認-note", context });
    if (!("results" in folders) || folders.results.length !== 1)
      throw new Error("Expected the replacement to be listed as a folder");
    expect(folders.results[0]).toMatchObject({ directory: true, name: "確認-note.txt" });
    const opened = await operation({ op: "openSearch", id: folders.results[0].id, context });
    expect(opened).toMatchObject({ root: { displayPath: file }, selected: null });
    expect(opened).not.toHaveProperty("location");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
