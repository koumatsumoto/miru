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
  selected: { id: "file", name: "本文.html", externalKind: "html", deleted: false },
  diffMode: false,
  location: { from: 2, to: 4 },
};

function reply(value: unknown, status = 200) {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(value, { status })));
}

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
