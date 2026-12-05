import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { createViewerOperation } from "../src/server/viewer-operations";
import { isNavigationState } from "../src/shared/viewer-api";

it("opens the file under the current top when a portable search path contains Japanese and spaces", async () => {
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

    const operation = createViewerOperation({ home, target: top }, Buffer.alloc(32, 9));
    const start = await operation({ op: "state" });
    if (!isNavigationState(start) || !start.root) throw new Error("Expected the current top");
    expect(start.root.displayPath).toBe(top);
    const context = { root: start.root.displayPath, selected: null, diffMode: false };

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
});
