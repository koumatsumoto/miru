import { afterEach, expect, it, vi } from "vite-plus/test";
import { request } from "../src/web/api";
import type { State } from "../src/shared/viewer-api";

afterEach(() => vi.unstubAllGlobals());

const navigation = [
  () => request("session", "state", {}),
  () => request("session", "home", {}),
  () => request("session", "parent", {}),
  () => request("session", "refresh", {}),
  () => request("session", "top", { id: "folder" }),
  () => request("session", "openEntry", { id: "file" }),
  () => request("session", "openSearch", { id: "file" }),
];
const state: State = {
  root: { id: "folder", name: "作業", displayPath: "/作業", canParent: true },
  selected: {
    id: "file",
    name: "本文.html",
    path: "/作業/本文.html",
    externalKind: "html",
    deleted: false,
  },
  diffMode: false,
  location: { from: 2, to: 4 },
};

function reply(value: unknown, status = 200) {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(value, { status })));
}

it("sends the session only in a header to the local API, without cookies, redirects, referrers or caching", async () => {
  const sent: Request[] = [];
  vi.stubGlobal("fetch", (target: string, init: RequestInit) => {
    sent.push(new Request(new URL(target, "http://127.0.0.1:43210"), init));
    return Promise.resolve(Response.json(state));
  });
  await expect(request("example-session", "state", {})).resolves.toEqual(state);
  expect(sent).toHaveLength(1);
  const [outgoing] = sent;
  expect(outgoing).toMatchObject({
    url: "http://127.0.0.1:43210/api",
    method: "POST",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  });
  expect(outgoing?.headers.get("X-EV-Session")).toBe("example-session");
  expect(await outgoing?.json()).toEqual({ op: "state" });
});

it("offers a retry for a temporary connection loss and a relaunch for a stopped viewer", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await expect(request("session", "refresh", {})).rejects.toThrow(
    "Miruに接続できません。起動中なら再試行し、終了していたら同じコマンドで開き直してください。",
  );
  reply(state);
  await expect(request("session", "refresh", {})).resolves.toEqual(state);
});

it("every navigation rejects an object from another operation before restoring the view", async () => {
  reply({ results: [], truncated: false });
  for (const read of navigation) await expect(read()).rejects.toThrow("有効な応答");
});

it("keeps complete navigation state, including legitimate null and optional values", async () => {
  for (const valid of [
    state,
    { root: null, selected: null, diffMode: false },
    { ...state, selected: { id: "file", name: "file", externalKind: null } },
    { ...state, selected: { id: "file", name: "deleted.pdf", deleted: true, externalKind: "pdf" } },
    { root: state.root, selected: null, diffMode: true, pendingSelection: "missing" },
  ]) {
    reply(valid);
    for (const read of navigation) await expect(read()).resolves.toEqual(valid);
  }
});

it("rejects malformed nested state and invalid one-based ranges", async () => {
  for (const invalid of [
    { root: null, diffMode: false },
    { ...state, root: { ...state.root, canParent: 0 } },
    { ...state, root: { id: "folder", name: "作業", canParent: true } },
    { ...state, selected: { id: 17, name: "wrong.txt" } },
    { ...state, selected: { ...state.selected, path: 42 } },
    { ...state, selected: { ...state.selected, externalKind: "script" } },
    { ...state, selected: { ...state.selected, deleted: "false" } },
    { ...state, diffMode: "false" },
    { ...state, pendingSelection: {} },
    { ...state, location: { from: 0, to: 1 } },
    { ...state, location: { from: 4, to: 2 } },
  ]) {
    reply(invalid);
    await expect(request("session", "state", {})).rejects.toThrow("有効な応答");
  }
});

it("keeps server error text and non-navigation response contracts separate", async () => {
  reply({ error: "再読み込みが必要です。" }, 422);
  await expect(request("session", "top", { id: "folder" })).rejects.toThrow(
    "再読み込みが必要です。",
  );
  reply({ results: [], truncated: false });
  await expect(request("session", "search", { query: "file" })).resolves.toEqual({
    results: [],
    truncated: false,
  });
});

it("distinguishes an incomplete file read from empty, binary and pathless content", async () => {
  const plain = { mime: "text/plain", binary: false, text: "原文\r\n", data: "" };
  for (const valid of [
    plain,
    { ...plain, mime: "text/markdown", text: "" },
    { ...plain, relativePath: "入れ子/原文.txt" },
    { mime: "application/octet-stream", binary: true, text: "", data: "" },
    { mime: "image/png", binary: false, text: "", data: "AQ==" },
  ]) {
    reply(valid);
    await expect(request("session", "read", { id: "file" })).resolves.toEqual(valid);
  }
  for (const invalid of [
    { mime: plain.mime, binary: false, data: "" },
    { ...plain, mime: undefined },
    { ...plain, binary: null },
    { ...plain, data: undefined },
    { ...plain, text: ["原文"] },
    { ...plain, relativePath: false },
  ]) {
    reply(invalid);
    await expect(request("session", "read", { id: "file" })).rejects.toThrow("有効な応答");
  }
});

it("accepts unset preferences only when reading, and validates a saved theme before applying it", async () => {
  reply({});
  await expect(request("session", "preferences", {})).resolves.toEqual({});
  await expect(request("session", "set-theme", { theme: "dark" })).rejects.toThrow("有効な応答");
  for (const invalid of ["auto", "Dark", "", null, false, 1, { name: "dark" }]) {
    reply({ theme: invalid });
    await expect(request("session", "preferences", {})).rejects.toThrow("有効な応答");
    await expect(request("session", "set-theme", { theme: "dark" })).rejects.toThrow("有効な応答");
  }
  for (const theme of ["light", "dark"] as const) {
    reply({ theme });
    await expect(request("session", "set-theme", { theme })).resolves.toEqual({ theme });
    await expect(request("session", "preferences", {})).resolves.toEqual({ theme });
  }
});

it("requires explicit completion before reporting a file mutation or desktop handoff as successful", async () => {
  const target = { id: "entry" };
  const actions = [
    () => request("session", "create-entry", { ...target, name: "notes", directory: false }),
    () => request("session", "delete-entry", { ...target, directory: false }),
    () => request("session", "edit", target),
    () => request("session", "reveal", target),
    () => request("session", "open-folder", target),
    () => request("session", "external", { ...target, expectedKind: "pdf" }),
  ];
  for (const invalid of [{}, { ok: false }, { ok: "true" }, { error: "unfinished" }]) {
    reply(invalid);
    for (const run of actions) await expect(run()).rejects.toThrow("有効な応答");
  }
  reply({ ok: true });
  for (const run of actions) await expect(run()).resolves.toEqual({ ok: true });
});
