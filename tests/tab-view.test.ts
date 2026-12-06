import { afterEach, expect, it, vi } from "vite-plus/test";
import type { State } from "../src/shared/viewer-api";
import { createTabSession } from "../src/web/tab-session";
import { createTabView } from "../src/web/tab-view";
import {
  classifySource,
  createModePreference,
  externalKind,
  resolveMode,
} from "../src/web/file-modes";

const token = "a".repeat(64);
const state: State = {
  root: { id: "root-id", name: "work", displayPath: "/work", canParent: true },
  selected: { id: "file-id", name: "file.txt" },
  diffMode: false,
};

afterEach(() => vi.unstubAllGlobals());

it("restores supported display modes and falls back to preview for unknown stored ones", () => {
  const context = { root: "/work", selected: null, diffMode: false };
  for (const [mode, expected] of [
    ["code", "code"],
    ["diff", "diff"],
    ["edit", "preview"],
    [null, "preview"],
  ]) {
    const session = createTabSession(undefined, undefined, () => ({
      getItem: () => JSON.stringify({ token, view: { context, mode } }),
      setItem: vi.fn(),
    }));
    expect(session.restoredView?.mode).toBe(expected);
  }
});

it("restores the existing miru.tab.v1 record, including a legacy filter preference", async () => {
  const context = { root: "/work", selected: "file-id", diffMode: false };
  const getItem = vi.fn(() =>
    JSON.stringify({
      token,
      view: {
        context,
        mode: "diff",
        stage: "staged",
        expanded: ["folder-id"],
        filters: { excludeIgnored: true, changedOnly: false },
      },
    }),
  );
  const setItem = vi.fn();
  const fetch = vi.fn(async () => Response.json(state));
  vi.stubGlobal("fetch", fetch);
  const session = createTabSession(undefined, undefined, () => ({ getItem, setItem }));
  const tab = createTabView(session.restoredView, session.rememberView);
  expect(getItem).toHaveBeenCalledWith("miru.tab.v1");
  expect(await session.initialState()).toEqual(state);
  expect(fetch).toHaveBeenCalledWith(
    "/api",
    expect.objectContaining({
      body: JSON.stringify({ op: "state", context }),
    }),
  );
  expect(tab.apply(state, true).view).toEqual({
    context,
    mode: "diff",
    stage: "staged",
    expanded: ["folder-id"],
    filters: { excludeGit: true, excludeIgnored: true, changedOnly: false },
  });
  expect(setItem).toHaveBeenCalledWith(
    "miru.tab.v1",
    JSON.stringify({ token, view: tab.current() }),
  );

  const moved = { ...state, root: { ...state.root!, displayPath: "/other" }, selected: null };
  expect(tab.apply(moved, true)).toMatchObject({
    sameFolder: false,
    keepContent: false,
    view: { mode: "preview", stage: "staged", expanded: [], filters: { excludeIgnored: true } },
  });
});

it("keeps extra expanded folders live and only restores the bounded saved subset", () => {
  let saved: string | null = null;
  const setItem = vi.fn((_key: string, value: string) => {
    saved = value;
  });
  const storage = () => ({ getItem: () => saved, setItem });
  const session = createTabSession(undefined, token, storage);
  const tab = createTabView(session.restoredView, session.rememberView);
  tab.apply(state, false);
  setItem.mockClear();
  const folders = Array.from({ length: 33 }, (_, index) => `folder-${index}`);
  for (const folder of folders) tab.rememberFolder(folder, true);
  const restored = () => createTabSession(undefined, token, storage).restoredView?.expanded;
  expect([...tab.expanded()]).toEqual(folders);
  expect(setItem).toHaveBeenCalledTimes(32);
  tab.rememberFolder("folder-32", false);
  expect(tab.expanded().has("folder-32")).toBe(false);
  tab.rememberFolder("folder-32", true);
  expect(setItem).toHaveBeenCalledTimes(32);
  expect(JSON.parse(saved ?? "null")).toMatchObject({ view: { expanded: folders.slice(0, 32) } });
  expect(restored()).toEqual(folders.slice(0, 32));
  tab.rememberFolder("folder-0", false);
  expect(restored()).toEqual(folders.slice(1));
  expect(setItem).toHaveBeenCalledTimes(33);
});

it("connects and renders in memory when the browser denies tab storage", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ token, target: "/work", diff: false }))
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ theme: "light" }));
  vi.stubGlobal("fetch", fetch);
  const session = createTabSession("b".repeat(64), undefined, () => {
    throw new Error("Access denied");
  });
  const tab = createTabView(session.restoredView, session.rememberView);
  const [initial, preferences] = await Promise.all([
    session.initialState(),
    session.api("preferences", {}),
  ]);
  expect(preferences).toEqual({ theme: "light" });
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body).op)).toEqual([
    "connect",
    "state",
    "preferences",
  ]);
  tab.apply(initial, true);
  tab.rememberFolder("folder-id", true);
  expect(tab.current()).toMatchObject({
    expanded: ["folder-id"],
    context: { selected: "file-id" },
  });
});

it("does not resend a rejected launch grant on retry, but a new launch can connect", async () => {
  const expired = "1".repeat(64);
  const fresh = "2".repeat(64);
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ token, diff: false }))
    .mockResolvedValueOnce(Response.json(state));
  vi.stubGlobal("fetch", fetch);

  const oldTab = createTabSession(expired, undefined, () => storage);
  await expect(oldTab.initialState()).rejects.toThrow("もう一度");
  await expect(oldTab.initialState()).rejects.toThrow("もう一度");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(storage.setItem).not.toHaveBeenCalled();

  const newTab = createTabSession(fresh, undefined, () => storage);
  expect(await newTab.initialState()).toEqual(state);
  expect(
    fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("X-EV-Session")),
  ).toEqual([expired, fresh, token]);
});

it("preserves a staged comparison for a deferred deleted selection without keeping stale content", () => {
  const context = { root: "/work", selected: "missing-file-id", diffMode: false };
  const save = vi.fn();
  const tab = createTabView({ context, mode: "diff", stage: "staged", expanded: [] }, save);
  const view = tab.apply({ ...state, selected: null, pendingSelection: "missing-file-id" }, true);
  expect(view).toMatchObject({
    sameFolder: true,
    keepContent: false,
    view: { context, mode: "diff", stage: "staged" },
  });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ context }));
});

it("can show the Git diff for a deleted selection without replacing the tab's requested mode", () => {
  const file = { id: "file-id", name: "notes.md" };
  const context = { root: "/work", selected: file.id, diffMode: false };
  for (const mode of ["preview", "code"] as const) {
    const tab = createTabView({ context, mode, stage: "staged", expanded: [] }, vi.fn());
    const pending = tab.apply({ ...state, selected: null, pendingSelection: file.id }, true);
    expect(pending.keepContent).toBe(false);
    expect(resolveMode({ stages: ["unstaged"] }, mode, pending.view.stage)).toEqual({
      mode: "diff",
      stage: "unstaged",
    });
    expect(tab.current()).toMatchObject({ mode, stage: "staged" });
    const refreshed = tab.apply({ ...state, selected: file }, true);
    expect(
      resolveMode({ ...markdownSource, stages: [] }, refreshed.view.mode, refreshed.view.stage),
    ).toMatchObject({ mode });
    expect(refreshed.view.stage).toBe("staged");
  }
});

it("offers the default app only for existing HTML and PDF, using the resolved kind of aliases", () => {
  expect(externalKind({ id: "legacy", name: "report.html" })).toBe("html");
  expect(externalKind({ id: "legacy", name: "report.pdf" })).toBe("pdf");
  expect(externalKind({ id: "alias", name: "report.pdf", externalKind: null })).toBeNull();
  expect(externalKind({ id: "alias", name: "notes.txt", externalKind: "pdf" })).toBe("pdf");
  expect(externalKind({ id: "missing", name: "file.html", deleted: true })).toBeNull();
});

const markdownSource = classifySource({
  mime: "text/markdown",
  data: "",
  binary: false,
  text: "# Notes",
});
const pngSource = classifySource({ mime: "image/png", data: "cG5n", binary: false, text: "" });

it("routes Markdown and raster to their preview; HTML and SVG stay source-only", () => {
  expect(markdownSource).toEqual({
    preview: { kind: "markdown", text: "# Notes" },
    code: { kind: "text", text: "# Notes" },
  });
  expect(pngSource).toEqual({ preview: { kind: "raster", mime: "image/png", data: "cG5n" } });
  expect(
    classifySource({
      mime: "text/html",
      binary: false,
      text: "<h1>Hello</h1>",
      data: "",
      relativePath: "docs/index.html",
    }),
  ).toEqual({ code: { kind: "text", text: "<h1>Hello</h1>" }, relativePath: "docs/index.html" });
  expect(classifySource({ mime: "image/svg+xml", binary: false, text: "", data: "c3Zn" })).toEqual({
    code: { kind: "svg", data: "c3Zn" },
  });
});

it("does not render empty raster or PDF, and does not interpret arbitrary MIME bytes as an image", () => {
  expect(classifySource({ mime: "image/png", binary: false, text: "", data: "" })).toEqual({
    notice: "画像ファイルが空です。",
  });
  expect(classifySource({ mime: "application/pdf", binary: true, text: "", data: "" })).toEqual({});
  expect(classifySource({ mime: "image/unknown", binary: false, text: "", data: "eA==" })).toEqual({
    code: { kind: "unavailable", text: "この画像・バイナリのソースは表示できません。" },
  });
});

it("prefers code to diff when Preview is unavailable and preview to diff when Code is unavailable", () => {
  expect(
    resolveMode(
      { code: { kind: "text", text: "source" }, stages: ["staged"] },
      "preview",
      "staged",
    ),
  ).toMatchObject({ mode: "code" });
  expect(resolveMode({ ...pngSource, stages: ["unstaged"] }, "code", "staged")).toMatchObject({
    mode: "preview",
  });
});

it("uses the other comparison stage when needed and prefers Preview to Code when there is no Diff", () => {
  const markdown = { ...markdownSource, stages: ["staged"] as const };
  expect(resolveMode(markdown, "diff", "unstaged")).toEqual({ mode: "diff", stage: "staged" });
  expect(resolveMode({ ...markdown, stages: ["staged", "unstaged"] }, "diff", "unstaged")).toEqual({
    mode: "diff",
    stage: "unstaged",
  });
  expect(resolveMode({ ...markdown, stages: [] }, "diff", "staged")).toMatchObject({
    mode: "preview",
  });
  expect(resolveMode({ stages: [] }, "diff", "staged")).toBeUndefined();
});

it("reads a shared preference on navigation while retaining the current tab's same-file mode on refresh", () => {
  let backing: string | null = "unexpected";
  const storage = () => ({
    getItem: () => backing,
    setItem: (_key: string, value: string) => {
      backing = value;
    },
  });
  const one = createModePreference(storage);
  const two = createModePreference(storage);
  const tab = createTabView(undefined, vi.fn());
  expect(tab.apply(state, false, one.read).view.mode).toBe("preview");
  two.write("code");
  expect(tab.apply(state, true, one.read).view.mode).toBe("preview");
  expect(tab.apply(state, false, one.read).view.mode).toBe("code");
  expect(tab.apply({ ...state, diffMode: true }, false, one.read).view.mode).toBe("diff");
  expect(two.read()).toBe("code");
});

it("remembers an explicit choice within the tab if writing local storage fails", () => {
  const pref = createModePreference(() => ({
    getItem: () => "preview",
    setItem: () => {
      throw new Error("Access denied");
    },
  }));
  expect(pref.read()).toBe("preview");
  pref.write("code");
  expect(pref.read()).toBe("code");
});

it("keeps the launch range until navigation returns a complete state", async () => {
  const location = { from: 2, to: 4 };
  const target = "/work/file.txt";
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ token, target, diff: false, location }))
    .mockResolvedValueOnce(Response.json({ error: "ローカルの読み取り失敗" }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ root: state.root, diffMode: false }))
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json(state));
  vi.stubGlobal("fetch", fetch);
  const setItem = vi.fn();
  const session = createTabSession("b".repeat(64), undefined, () => ({
    getItem: () => null,
    setItem,
  }));

  await expect(session.initialState()).rejects.toThrow("ローカルの読み取り失敗");
  await expect(session.initialState()).rejects.toThrow("有効な応答");
  await expect(session.initialState()).resolves.toEqual({ ...state, location });
  await expect(session.initialState()).resolves.toEqual(state);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { op: "connect" },
    { op: "state", target },
    { op: "state", target },
    { op: "state", target },
    { op: "state", target },
  ]);
  expect(setItem).toHaveBeenCalledExactlyOnceWith(
    "miru.tab.v1",
    JSON.stringify({ token, launch: { target } }),
  );
});

it("does not transfer a pending range to a newly chosen file", async () => {
  const location = { from: 2, to: 4 };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ token, target: "/work/file.txt", diff: false, location }),
    )
    .mockResolvedValueOnce(Response.json({ error: "読み取り失敗" }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ token, target: "/work/other.txt", diff: false }))
    .mockResolvedValueOnce(
      Response.json({ ...state, selected: { id: "other-id", name: "other.txt" } }),
    );
  vi.stubGlobal("fetch", fetch);
  const storage = () => ({ getItem: () => null, setItem: vi.fn() });
  const previous = createTabSession("b".repeat(64), undefined, storage);
  await expect(previous.initialState()).rejects.toThrow("読み取り失敗");

  const next = createTabSession("c".repeat(64), undefined, storage);
  const chosen = await next.initialState();
  expect(chosen.selected?.name).toBe("other.txt");
  expect(chosen.location).toBeUndefined();
});
