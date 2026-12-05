import { afterEach, expect, it, vi } from "vite-plus/test";
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createViewerOperation } from "../src/server/viewer-operations";
import { isNavigationState } from "../src/shared/viewer-api";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function fixture() {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-operations-")));
  homes.push(home);
  const folder = path.join(home, "visible");
  const file = path.join(folder, "page.html");
  await mkdir(folder);
  await writeFile(file, "<h1>Local</h1>");
  const opener = vi.fn(async (_target: string, _isFile?: boolean) => {});
  const operation = createViewerOperation(
    { home, target: file, diff: true, opener },
    Buffer.alloc(32, 7),
  );
  return { home, folder, file, opener, operation };
}

it("directs a tab to reopen a renamed or replaced directory without disabling preferences", async () => {
  const { home, folder, operation } = await fixture();
  const nested = path.join(folder, "nested");
  await mkdir(nested);
  const context = { root: nested, selected: null, diffMode: true };
  await expect(operation({ op: "state", context })).resolves.toMatchObject({
    root: { displayPath: nested },
  });

  const moved = path.join(home, "moved");
  await rename(folder, moved);
  const reopen = "ターミナルから miru <path> で開き直してください。";
  await expect(operation({ op: "state", context })).rejects.toThrow(reopen);
  await expect(operation({ op: "refresh", context })).rejects.toThrow(reopen);
  await expect(operation({ op: "search", query: "page", context })).rejects.toThrow(reopen);

  // A parent component may now be an ordinary file rather than a directory.
  await writeFile(folder, "new file");
  await expect(operation({ op: "state", context })).rejects.toThrow(reopen);
  await expect(
    operation({ op: "state", target: path.join(moved, "nested") }),
  ).resolves.toMatchObject({
    root: { displayPath: path.join(moved, "nested") },
  });
  await expect(operation({ op: "preferences", context })).resolves.toEqual({});
  await expect(operation({ op: "home", context })).resolves.toMatchObject({
    root: { displayPath: home },
    diffMode: false,
  });
  await expect(operation({ op: "preferences", context: { root: null } })).rejects.toThrow(
    "表示情報が不正",
  );
});

it("keeps the launch default, entry validation and opener dispatch request-local", async () => {
  const { home, folder, file, opener, operation } = await fixture();
  const initial = (await operation({ op: "state" })) as {
    root: { displayPath: string };
    selected: { id: string; name: string };
    diffMode: boolean;
  };
  expect(initial).toMatchObject({
    root: { displayPath: folder },
    selected: { name: "page.html" },
    diffMode: true,
  });
  const id = initial.selected.id;
  const context = { root: folder, selected: id, diffMode: true };
  await expect(
    operation({ op: "external", id, context: { root: home, selected: null, diffMode: false } }),
  ).rejects.toThrow("表示範囲から外れました");
  expect(opener).not.toHaveBeenCalled();
  await expect(operation({ op: "read", id, context })).resolves.toMatchObject({
    text: "<h1>Local</h1>",
  });
  await expect(operation({ op: "external", id, context })).resolves.toEqual({ ok: true });
  expect(opener).toHaveBeenCalledExactlyOnceWith(file);
  expect(await operation({ op: "refresh", context })).toEqual(initial);
});

it.skipIf(process.platform === "win32")(
  "refreshes the original source after the local folder shortcut used at launch is moved",
  async () => {
    const { home, folder } = await fixture();
    const name = "作業メモ.txt";
    const other = path.join(home, "shared");
    await mkdir(other);
    await writeFile(path.join(folder, name), "下書きの本文。");
    await writeFile(path.join(other, name), "共有メモの本文。");
    const alias = path.join(home, "current-notes");
    await symlink(path.basename(folder), alias, "dir");
    const location = { from: 1, to: 1 };
    const operation = createViewerOperation(
      { home, target: path.join(alias, name), location },
      Buffer.alloc(32, 12),
    );
    const neighbor = await operation({ op: "state", target: path.join(other, name) });
    const opened = await operation({ op: "state" });
    expect(opened).toMatchObject({ location });
    expect(neighbor).not.toHaveProperty("location");
    await rename(alias, path.join(home, "old-shortcut"));
    for (const [state, root, text] of [
      [opened, folder, "下書きの本文。"],
      [neighbor, other, "共有メモの本文。"],
    ] as const) {
      if (!isNavigationState(state) || !state.selected) throw new Error("Expected a selected file");
      expect(state.root?.displayPath).toBe(root);
      expect(state.selected.path).toBe(path.join(root, name));
      const context = { root, selected: state.selected.id, diffMode: false };
      const refreshed = await operation({ op: "refresh", context });
      expect(refreshed).toMatchObject({ root: state.root, selected: state.selected });
      expect(refreshed).not.toHaveProperty("location");
      expect(await operation({ op: "read", id: state.selected.id, context })).toMatchObject({
        text,
        relativePath: name,
      });
    }
  },
);

it("reports missing explicit launch paths without changing an existing file view", async () => {
  const { folder, file, operation } = await fixture();
  const { selected } = (await operation({ op: "state" })) as {
    selected: { id: string };
  };
  const context = { root: folder, selected: selected.id, diffMode: false };

  for (const target of [path.join(folder, "missing.txt"), path.join(file, "child.txt")]) {
    await expect(operation({ op: "state", target })).rejects.toThrow(
      "指定されたファイル・フォルダが見つかりません。",
    );
  }
  await expect(operation({ op: "read", id: selected.id, context })).resolves.toMatchObject({
    text: "<h1>Local</h1>",
  });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "reports a genuinely unreadable explicit launch path as a permission error",
  async () => {
    const { folder, operation } = await fixture();
    const inaccessible = path.join(folder, "restricted");
    const target = path.join(inaccessible, "report.txt");
    await mkdir(inaccessible);
    await writeFile(target, "draft");
    try {
      await chmod(inaccessible, 0);
      await expect(operation({ op: "state", target })).rejects.toThrow("開く権限がありません。");
    } finally {
      await chmod(inaccessible, 0o700);
    }
    await expect(operation({ op: "state", target })).resolves.toMatchObject({
      root: { displayPath: inaccessible },
      selected: { name: "report.txt" },
    });
  },
);

it("reserves source-line paths for text and SVG, not for an empty raster", async () => {
  const { folder, operation } = await fixture();
  for (const [name, mime, source] of [
    ["empty", "text/plain", true],
    ["empty.svg", "image/svg+xml", true],
    ["empty.png", "image/png", false],
  ] as const) {
    const file = path.join(folder, name);
    await writeFile(file, "");
    const { selected } = (await operation({ op: "state", target: file })) as {
      selected: { id: string };
    };
    const context = { root: folder, selected: selected.id, diffMode: false };
    const content = await operation({ op: "read", id: selected.id, context });
    expect(content).toMatchObject({ mime, binary: false, text: "", data: "" });
    if (source) expect(content).toHaveProperty("relativePath", name);
    else expect(content).not.toHaveProperty("relativePath");
  }
});

it("reports stale Explorer actions when a folder ancestor becomes an ordinary file", async () => {
  const { home, folder, file } = await fixture();
  const team = path.join(folder, "team");
  const reports = path.join(team, "reports");
  const report = path.join(reports, "report.html");
  await mkdir(reports, { recursive: true });
  await writeFile(report, "<p>Draft</p>");
  const openFolder = vi.fn(async (_target: string) => {});
  const reveal = vi.fn(async (_target: string) => {});
  const operation = createViewerOperation(
    { home, target: file, directoryOpener: openFolder, revealer: reveal },
    Buffer.alloc(32, 7),
  );
  const initial = (await operation({ op: "state" })) as {
    root: { id: string };
    selected: { id: string };
  };
  const context = { root: folder, selected: initial.selected.id, diffMode: false };
  async function entry(folderId: string | undefined, name: string) {
    const listing = (await operation({
      op: "list",
      context,
      id: folderId,
      phase: "plain",
    })) as { entries: Array<{ id: string; name: string }> };
    return listing.entries.find((item) => item.name === name)?.id;
  }
  const teamId = await entry(initial.root.id, "team");
  const reportsId = await entry(teamId, "reports");
  const reportId = await entry(reportsId, "report.html");
  await expect(operation({ op: "open-folder", id: reportsId, context })).resolves.toEqual({
    ok: true,
  });
  expect(openFolder).toHaveBeenCalledExactlyOnceWith(reports);

  const archive = path.join(folder, "archive");
  await rename(team, archive);
  await writeFile(team, "A regular file with the previous folder name");
  const stale = "この項目は見つかりません。ページを再読み込みしてください。";
  await expect(operation({ op: "open-folder", id: reportsId, context })).rejects.toThrow(stale);
  await expect(operation({ op: "reveal", id: reportId, context })).rejects.toThrow(stale);
  expect(openFolder).toHaveBeenCalledExactlyOnceWith(reports);
  expect(reveal).not.toHaveBeenCalled();
  await expect(operation({ op: "read", id: initial.selected.id, context })).resolves.toMatchObject({
    text: "<h1>Local</h1>",
  });

  await rm(team);
  await rename(archive, team);
  await expect(operation({ op: "reveal", id: reportId, context })).resolves.toEqual({ ok: true });
  expect(reveal).toHaveBeenCalledExactlyOnceWith(report);
});

it("dispatches only declared viewer operations", async () => {
  const { opener, folder, operation } = await fixture();
  const context = { root: folder, selected: null, diffMode: false };
  for (const op of ["toString", "constructor", "connect", 0]) {
    await expect(operation({ op, context })).rejects.toThrow("不明な操作");
  }
  expect(opener).not.toHaveBeenCalled();
});
