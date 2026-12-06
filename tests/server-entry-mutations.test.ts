import { fileOpen } from "./fixtures/server-fs-pauses";
import { describe, expect, it } from "vite-plus/test";
import { chmod, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { isNavigationState } from "../src/shared/viewer-api";
import { fixture, mutationEntries } from "./fixtures/server-http";

describe("Explorer filesystem operations", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports an interrupted folder deletion, lists the actual remainder, and accepts an explicit retry",
    async () => {
      const { root, api } = await fixture();
      const parent = path.join(root, "files", "drafts");
      const child = path.join(parent, "notes");
      await mkdir(child, { recursive: true });
      await writeFile(path.join(child, "note.txt"), "draft");
      const state: unknown = await (await api("state")).json();
      if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
      const top = state.root.id;
      const drafts = (await mutationEntries(api, top)).get("drafts");
      if (!drafts) throw new Error("Missing fixture folder");
      const remove = () => api("delete-entry", { id: drafts, directory: true });
      // The file in notes can be removed, but its parent cannot remove the empty notes folder.
      await chmod(parent, 0o555);
      try {
        const stopped = await remove();
        expect(stopped.status).toBe(400);
        expect(await stopped.json()).toEqual({
          error: "削除は途中で止まりました。残っている項目を確認してください。",
        });
        expect(await readdir(child)).toEqual([]);
        const entries = await mutationEntries(api, drafts);
        expect([...entries.keys()]).toEqual(["notes"]);
        const notes = entries.get("notes");
        if (!notes) throw new Error("Missing remaining folder");
        expect((await mutationEntries(api, notes)).size).toBe(0);
      } finally {
        await chmod(parent, 0o755);
      }
      const retry = await remove();
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ ok: true });
      expect((await mutationEntries(api, top)).has("drafts")).toBe(false);
      expect(await readFile(path.join(root, "files", "test.md"), "utf8")).toBe("# Local");
    },
  );

  it("creates empty files and folders exclusively and deletes entries of the confirmed kind", async () => {
    const { root, api } = await fixture();
    const { root: top } = await (await api("state")).json();
    const folder = path.join(root, "files");
    const create = (name: string, directory: boolean, id = top.id) =>
      api("create-entry", { id, name, directory });
    expect(await (await create("日本語.md", false)).json()).toEqual({ ok: true });
    expect(await readFile(path.join(folder, "日本語.md"), "utf8")).toBe("");
    expect(await (await create("notes", true)).json()).toEqual({ ok: true });

    const entries = await mutationEntries(api, top.id);
    const notes = entries.get("notes");
    expect(notes).toBeDefined();
    expect(await (await create("child.md", false, notes)).json()).toEqual({ ok: true });
    expect((await create("test.md", false)).status).toBe(400);
    expect((await create("notes", true)).status).toBe(400);
    expect(await readFile(path.join(folder, "test.md"), "utf8")).toBe("# Local");
    const deleting = (id: unknown, directory: unknown) => api("delete-entry", { id, directory });
    expect((await deleting(top.id, true)).status).toBe(400);
    expect((await deleting(notes, false)).status).toBe(400);
    expect((await deleting(entries.get("日本語.md"), true)).status).toBe(400);
    expect((await deleting(entries.get("日本語.md"), "false")).status).toBe(400);
    expect(await (await deleting(entries.get("日本語.md"), false)).json()).toEqual({ ok: true });
    expect(await (await deleting(notes, true)).json()).toEqual({ ok: true });
    await expect(readFile(path.join(folder, "notes", "child.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await mutationEntries(api, top.id)).toEqual(
      new Map([["test.md", entries.get("test.md")]]),
    );
  });

  it.each([false, true])(
    "does not replace an Explorer item when two tabs create it with the same name (directory: %s)",
    async (directory) => {
      const { root, api: first, newTab } = await fixture();
      const second = newTab();
      const activeFirst: unknown = await (await first("state")).json();
      const activeSecond: unknown = await (await second("state")).json();
      if (!isNavigationState(activeFirst) || !activeFirst.root)
        throw new Error("Missing first tab root");
      if (!isNavigationState(activeSecond) || !activeSecond.root)
        throw new Error("Missing second tab root");
      const name = directory ? "調査メモ" : "調査メモ.md";
      const create = (tab: typeof first, id: string) =>
        tab("create-entry", { id, name, directory });
      const attempts = await Promise.all([
        create(first, activeFirst.root.id),
        create(second, activeSecond.root.id),
      ]);
      const results = await Promise.all(
        attempts.map(async (response) => ({
          status: response.status,
          body: (await response.json()) as unknown,
        })),
      );
      expect(results.sort((a, b) => a.status - b.status)).toEqual([
        { status: 200, body: { ok: true } },
        { status: 400, body: { error: "同じ名前の項目がすでにあります。" } },
      ]);

      const files = path.join(root, "files");
      expect((await readdir(files)).sort()).toEqual(["test.md", name].sort());
      expect(await readFile(path.join(files, "test.md"), "utf8")).toBe("# Local");
      for (const [tab, top] of [
        [first, activeFirst.root],
        [second, activeSecond.root],
      ] as const) {
        const refresh = await tab("refresh");
        expect(refresh.status).toBe(200);
        expect((await mutationEntries(tab, top.id)).get(name)).toBeDefined();
      }
      if (directory) expect(await readdir(path.join(files, name))).toEqual([]);
      else expect(await readFile(path.join(files, name), "utf8")).toBe("");
    },
  );

  it("reports an already removed folder to both tabs, then lets them refresh and continue without touching siblings", async () => {
    const { root, api: first, newTab } = await fixture();
    const second = newTab();
    const files = path.join(root, "files");
    const removed = path.join(files, "drafts");
    await mkdir(removed);
    await writeFile(path.join(removed, "unused.md"), "# Not retained");
    const state: unknown = await (await first("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing first tab root");
    const top = state.root.id;
    const initial = await mutationEntries(first, top);
    const drafts = initial.get("drafts");
    const retained = initial.get("test.md");
    if (!drafts || !retained) throw new Error("Missing fixture entries");
    expect((await second("state")).status).toBe(200);
    expect((await mutationEntries(second, top)).get("drafts")).toBe(drafts);
    const selection = await second("refresh", {
      context: { root: state.root.displayPath, selected: retained, diffMode: state.diffMode },
    });
    expect(await selection.json()).toMatchObject({ selected: { id: retained } });

    // The OS removes the folder before either confirmation reaches the server.
    await rm(removed, { recursive: true });
    const stale = await Promise.all([
      first("create-entry", { id: drafts, name: "today.md", directory: false }),
      second("delete-entry", { id: drafts, directory: true }),
    ]);
    for (const response of stale) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "項目が変わりました。ページを再読み込みして選び直してください。",
      });
    }
    for (const tab of [first, second]) {
      expect((await tab("refresh")).status).toBe(200);
      expect(await mutationEntries(tab, top)).toEqual(new Map([["test.md", retained]]));
    }
    expect(await (await second("read", { id: retained })).json()).toMatchObject({
      text: "# Local",
    });
    const created = await first("create-entry", { id: top, name: "today.md", directory: false });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ ok: true });
    expect((await mutationEntries(second, top)).has("today.md")).toBe(true);
    expect((await readdir(files)).sort()).toEqual(["test.md", "today.md"]);
    expect(await readFile(path.join(root, "other", "secret"), "utf8")).toBe("secret");
  });

  it("keeps both the renamed folder and the file at its former name when another tab confirms an old operation", async () => {
    const { root, api: stale, newTab } = await fixture();
    const fresh = newTab();
    const files = path.join(root, "files");
    const drafts = path.join(files, "drafts");
    await mkdir(drafts);
    await writeFile(path.join(drafts, "notes.md"), "Original notes");
    const state: unknown = await (await stale("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
    const top = state.root.id;
    const old = (await mutationEntries(stale, top)).get("drafts");
    if (!old) throw new Error("Missing drafts folder");

    await rename(drafts, path.join(files, "archive"));
    await writeFile(drafts, "Moved to archive");
    expect((await fresh("state")).status).toBe(200);
    const current = await mutationEntries(fresh, top);
    const archive = current.get("archive");
    if (!archive) throw new Error("Missing renamed folder");
    expect(await (await fresh("read", { id: current.get("drafts") })).json()).toMatchObject({
      text: "Moved to archive",
    });

    for (const response of [
      await stale("create-entry", { id: old, name: "new.md", directory: false }),
      await stale("delete-entry", { id: old, directory: true }),
    ]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "項目が変わりました。ページを再読み込みして選び直してください。",
      });
    }
    expect((await stale("refresh")).status).toBe(200);
    expect(await mutationEntries(stale, top)).toEqual(current);
    const inside = await mutationEntries(stale, archive);
    expect([...inside.keys()]).toEqual(["notes.md"]);
    expect(await (await stale("read", { id: inside.get("notes.md") })).json()).toMatchObject({
      text: "Original notes",
      relativePath: "archive/notes.md",
    });
    expect(await readFile(drafts, "utf8")).toBe("Moved to archive");
  });

  it.skipIf(process.platform === "win32").each([false, true])(
    "preserves trailing spaces and dots in ordinary Unicode POSIX names (directory: %s)",
    async (directory) => {
      const { root, api } = await fixture();
      const state: unknown = await (await api("state")).json();
      if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
      const top = state.root.id;
      const files = path.join(root, "files");
      const names = ["記録", "記録 ", "記録."];
      const contentPath = (name: string) => (directory ? `${name}/確認.txt` : name);
      for (const [index, name] of names.entries()) {
        const created = await api("create-entry", { id: top, name, directory });
        expect(created.status).toBe(200);
        expect(await created.json()).toEqual({ ok: true });
        const actual = path.join(files, name);
        if (directory) expect(await readdir(actual)).toEqual([]);
        else expect(await readFile(actual, "utf8")).toBe("");
        await writeFile(path.join(files, contentPath(name)), `内容 ${index + 1}`);
      }

      const entries = await mutationEntries(api, top);
      expect([...entries.keys()].sort()).toEqual(["test.md", ...names].sort());
      expect(new Set(entries.values()).size).toBe(entries.size);
      for (const [index, name] of names.entries()) {
        const id = entries.get(name);
        if (!id) throw new Error("Missing created entry");
        const readId = directory ? (await mutationEntries(api, id)).get("確認.txt") : id;
        const response = await api("read", { id: readId });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          text: `内容 ${index + 1}`,
          relativePath: contentPath(name),
        });
      }

      const remaining = new Set(names);
      for (const name of names.slice(1)) {
        const deleted = await api("delete-entry", { id: entries.get(name), directory });
        expect(deleted.status).toBe(200);
        expect(await deleted.json()).toEqual({ ok: true });
        remaining.delete(name);
        expect((await readdir(files)).sort()).toEqual(["test.md", ...remaining].sort());
        for (const [index, survivor] of names.entries()) {
          if (remaining.has(survivor))
            expect(await readFile(path.join(files, contentPath(survivor)), "utf8")).toBe(
              `内容 ${index + 1}`,
            );
        }
      }
    },
  );

  it("creates and reopens ordinary names containing a device-like first word", async () => {
    const { root, api, edited } = await fixture();
    const { root: top } = await (await api("state")).json();
    const name = "COM1 measurements.txt";
    const creation = await api("create-entry", { id: top.id, name, directory: false });
    expect(creation.status).toBe(200);
    expect(await readFile(path.join(root, "files", name), "utf8")).toBe("");
    const id = (await mutationEntries(api, top.id)).get(name);
    expect(id).toBeDefined();
    expect((await api("edit", { id })).status).toBe(200);
    expect(edited).toEqual([path.join(root, "files", name)]);
  });

  it("creates and reads a file in an explicitly expanded Node package without changing its installed file", async () => {
    const { root, api } = await fixture();
    const module = path.join(root, "files", "node_modules", "sample");
    await mkdir(module, { recursive: true });
    await writeFile(path.join(module, "index.js"), "export const value = 1;\n");
    const state: unknown = await (await api("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
    const top = state.root;
    const parent = (await mutationEntries(api, top.id)).get("node_modules");
    if (!parent) throw new Error("Missing dependency folder");
    const sample = (await mutationEntries(api, parent)).get("sample");
    if (!sample) throw new Error("Missing package folder");
    const before = await mutationEntries(api, sample);
    expect([...before.keys()]).toEqual(["index.js"]);

    const created = await api("create-entry", { id: sample, name: "notes.txt", directory: false });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ ok: true });
    const after = await mutationEntries(api, sample);
    const notes = after.get("notes.txt");
    expect([...after.keys()].sort()).toEqual(["index.js", "notes.txt"]);
    expect(after.get("index.js")).toBe(before.get("index.js"));
    expect(notes).toBeDefined();
    const read = await api("read", { id: notes });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      text: "",
      relativePath: "node_modules/sample/notes.txt",
    });
    expect(await readFile(path.join(module, "notes.txt"), "utf8")).toBe("");
    expect(await readFile(path.join(module, "index.js"), "utf8")).toBe("export const value = 1;\n");
  });

  it.skipIf(process.platform !== "linux")(
    "preserves an imported folder when a filename cannot be represented in its Explorer listing",
    async () => {
      const { root, api } = await fixture();
      const imported = path.join(root, "files", "archive");
      const nested = path.join(imported, "documents");
      await mkdir(nested, { recursive: true });
      const visible = path.join(imported, "keep.txt");
      const legacy = Buffer.concat([
        Buffer.from(nested + path.sep),
        Buffer.from("café.txt", "latin1"),
      ]);
      await writeFile(visible, "Readable");
      await writeFile(legacy, "Archive text");
      try {
        const view: unknown = await (await api("state")).json();
        if (!isNavigationState(view) || !view.root) throw new Error("Missing root");
        const id = (await mutationEntries(api, view.root.id)).get("archive");
        const nestedId = id && (await mutationEntries(api, id)).get("documents");
        if (!nestedId) throw new Error("Missing imported folder");
        expect((await mutationEntries(api, nestedId)).size).toBe(0);
        const response = await api("delete-entry", { id, directory: true });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          error: "UTF-8 で表示できない名前を含むフォルダは削除できません。",
        });
        expect(await readFile(visible, "utf8")).toBe("Readable");
        expect(await readFile(legacy, "utf8")).toBe("Archive text");
      } finally {
        await rm(legacy, { force: true });
      }
    },
  );

  it("updates an explicitly expanded Python dependency listing after deleting only its selected subfolder", async () => {
    const { root, api } = await fixture();
    const files = path.join(root, "files");
    const venv = path.join(files, ".venv");
    await mkdir(path.join(venv, "review"), { recursive: true });
    await writeFile(path.join(venv, "review", "notes.txt"), "local test input");
    await writeFile(path.join(venv, "pyvenv.cfg"), "include-system-site-packages = false");
    await mkdir(path.join(files, "review"));
    await writeFile(path.join(files, "review", "notes.txt"), "project copy");

    const state: unknown = await (await api("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
    const parents = await mutationEntries(api, state.root.id);
    const environment = parents.get(".venv");
    const projectReview = parents.get("review");
    if (!environment || !projectReview) throw new Error("Missing fixture folders");
    const expanded = await mutationEntries(api, environment);
    const localReview = expanded.get("review");
    if (!localReview) throw new Error("Missing local review folder");
    expect(localReview).not.toBe(projectReview);
    const deleted = await api("delete-entry", { id: localReview, directory: true });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });

    const batch = await api("list-batch", { ids: [environment, projectReview], phase: "plain" });
    expect(batch.status).toBe(200);
    expect(await batch.json()).toMatchObject({
      folders: {
        [environment]: { entries: [{ name: "pyvenv.cfg", id: expanded.get("pyvenv.cfg") }] },
        [projectReview]: { entries: [{ name: "notes.txt" }] },
      },
    });
    expect(await readdir(venv)).toEqual(["pyvenv.cfg"]);
    expect(await readFile(path.join(venv, "pyvenv.cfg"), "utf8")).toBe(
      "include-system-site-packages = false",
    );
    expect(await readFile(path.join(files, "review", "notes.txt"), "utf8")).toBe("project copy");
  });

  it("uses the explicitly focused NuGet folder for new items without moving a peer tab", async () => {
    const { root, api, newTab } = await fixture();
    const files = path.join(root, "files");
    const packages = path.join(files, ".nuget", "packages");
    await mkdir(path.join(packages, "sample"), { recursive: true });
    const other = newTab();
    const previous = await (await other("state", { target: path.join(files, "test.md") })).json();
    expect(previous).toMatchObject({ root: { displayPath: files }, selected: { name: "test.md" } });
    const state: unknown = await (await api("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
    const nuget = (await mutationEntries(api, state.root.id)).get(".nuget");
    if (!nuget) throw new Error("Missing NuGet folder");
    const dependency = (await mutationEntries(api, nuget)).get("packages");
    if (!dependency) throw new Error("Missing packages folder");
    const focused: unknown = await (await api("top", { id: dependency })).json();
    if (!isNavigationState(focused) || !focused.root) throw new Error("Missing focused root");
    expect(focused.root.displayPath).toBe(packages);
    expect([...(await mutationEntries(api, focused.root.id)).keys()]).toEqual(["sample"]);

    const created = await api("create-entry", {
      id: focused.root.id,
      name: "review",
      directory: true,
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ ok: true });
    expect([...(await mutationEntries(api, focused.root.id)).keys()]).toEqual(["review", "sample"]);
    expect(await readdir(path.join(packages, "review"))).toEqual([]);
    expect(await (await other("refresh")).json()).toEqual(previous);
    expect(await readdir(files)).not.toContain("review");
  });

  it.skipIf(process.platform !== "linux")(
    "explains an overlong component and lets the same tab create a shorter UTF-8 name",
    async () => {
      const { api } = await fixture();
      const { root: top } = await (await api("state")).json();
      const long = "長".repeat(256);
      for (const directory of [false, true]) {
        const failed = await api("create-entry", { id: top.id, name: long, directory });
        expect(failed.status).toBe(400);
        expect(await failed.json()).toEqual({
          error: "名前またはパスが長すぎます。短い名前または浅いフォルダを選んでください。",
        });
        const name = directory ? "短いフォルダ" : "短いファイル";
        expect(await (await api("create-entry", { id: top.id, name, directory })).json()).toEqual({
          ok: true,
        });
        const entries = await mutationEntries(api, top.id);
        expect(entries.has(name)).toBe(true);
        expect(entries.has(long)).toBe(false);
      }
    },
  );

  it("rejects unsafe names, missing entry kinds, and IDs issued for another root", async () => {
    const { root, api, newTab } = await fixture();
    const { root: top } = await (await api("state")).json();
    const other = newTab();
    const { root: outside } = await (
      await other("state", { target: path.join(root, "other") })
    ).json();
    const secret = (await mutationEntries(other, outside.id)).get("secret");
    const rejected = [
      "",
      ".",
      "..",
      "../escape",
      "/escape",
      "sub/name",
      "sub\\name",
      "a\0b",
      ".GIT",
    ];
    if (process.platform === "win32")
      rejected.push(
        "file:stream",
        "trailing ",
        "trailing.",
        "NUL.txt",
        "LPT².txt",
        "COM1",
        ".git. ",
        "git~1",
      );
    if (process.platform === "darwin") rejected.push(".g\u200cit");
    for (const name of rejected) {
      expect((await api("create-entry", { id: top.id, name, directory: false })).status, name).toBe(
        400,
      );
    }
    expect((await api("create-entry", { id: top.id, name: "untouched" })).status).toBe(400);
    expect(
      (await api("create-entry", { id: outside.id, name: "untouched", directory: false })).status,
    ).toBe(400);
    expect((await api("delete-entry", { id: secret, directory: false })).status).toBe(400);
    expect([...(await mutationEntries(api, top.id)).keys()]).toEqual(["test.md"]);
    expect(await readFile(path.join(root, "other", "secret"), "utf8")).toBe("secret");
  });

  it("protects Git metadata in a selected directory, nested repository, and Git browsing root", async () => {
    const { root, api } = await fixture();
    const folder = path.join(root, "files");
    const nested = path.join(folder, "nested");
    await mkdir(path.join(nested, ".git", "refs"), { recursive: true });
    await writeFile(path.join(nested, "keep.txt"), "ordinary contents");
    await writeFile(path.join(nested, ".git", "HEAD"), "Git metadata");
    const { root: top } = await (await api("state")).json();
    const nestedId = (await mutationEntries(api, top.id)).get("nested")!;
    const gitId = (await mutationEntries(api, nestedId)).get(".git");
    expect((await api("delete-entry", { id: gitId, directory: true })).status).toBe(400);
    expect((await api("delete-entry", { id: nestedId, directory: true })).status).toBe(400);
    expect(await readFile(path.join(nested, "keep.txt"), "utf8")).toBe("ordinary contents");

    const { root: git } = await (await api("state", { target: path.join(nested, ".git") })).json();
    const head = (await mutationEntries(api, git.id)).get("HEAD");
    expect((await api("create-entry", { id: git.id, name: "new", directory: false })).status).toBe(
      400,
    );
    expect((await api("delete-entry", { id: head, directory: false })).status).toBe(400);
    expect(await readFile(path.join(nested, ".git", "HEAD"), "utf8")).toBe("Git metadata");
  });

  it("never follows symlinks when creating or removing Explorer entries", async () => {
    const { root, api } = await fixture();
    const folder = path.join(root, "files", "folder");
    const outside = path.join(root, "other");
    await mkdir(folder);
    await writeFile(path.join(folder, "secret"), "temporary");
    const { root: top } = await (await api("state")).json();
    const folderId = (await mutationEntries(api, top.id)).get("folder")!;
    const fileId = (await mutationEntries(api, folderId)).get("secret");
    await rename(folder, path.join(root, "files", "moved"));
    await symlink(outside, folder, "junction");
    expect(
      (await api("create-entry", { id: folderId, name: "outside", directory: false })).status,
    ).toBe(400);
    expect((await api("delete-entry", { id: folderId, directory: true })).status).toBe(400);
    expect((await api("delete-entry", { id: fileId, directory: false })).status).toBe(400);

    const moved = path.join(root, "files", "moved");
    await symlink(outside, path.join(moved, "nested"), "junction");
    const movedId = (await mutationEntries(api, top.id)).get("moved");
    expect(await (await api("delete-entry", { id: movedId, directory: true })).json()).toEqual({
      ok: true,
    });
    expect(await readFile(path.join(outside, "secret"), "utf8")).toBe("secret");
    await expect(readFile(path.join(outside, "outside"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform !== "linux")(
    "rejects a creation parent replaced while it is opened",
    async () => {
      const { root, api } = await fixture();
      const folder = path.join(root, "files", "folder");
      const moved = path.join(root, "files", "moved");
      const outside = path.join(root, "other");
      await mkdir(folder);
      const { root: top } = await (await api("state")).json();
      const id = (await mutationEntries(api, top.id)).get("folder");
      fileOpen.afterOpen = async (target) => {
        if (target !== folder) return;
        await rename(folder, moved);
        await symlink(outside, folder, "dir");
      };
      try {
        const response = await api("create-entry", { id, name: "new.md", directory: false });
        expect(response.status).toBe(400);
      } finally {
        fileOpen.afterOpen = undefined;
      }
      for (const parent of [outside, moved])
        await expect(readFile(path.join(parent, "new.md"))).rejects.toMatchObject({
          code: "ENOENT",
        });
    },
  );
});
