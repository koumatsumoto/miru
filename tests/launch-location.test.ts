import { afterEach, expect, it, vi } from "vite-plus/test";
import type { State } from "../src/shared/viewer-api";
import { createTabSession } from "../src/web/tab-session";

afterEach(() => vi.unstubAllGlobals());

it("uses a resident location for only the selected initial state, never browser storage", async () => {
  const setItem = vi.fn<(key: string, value: string) => void>();
  const bodies: unknown[] = [];
  const state: State = {
    root: { id: "project", name: "project", displayPath: "/project", canParent: true },
    selected: { id: "selected", name: "日本 語.ts" },
    diffMode: false,
  };
  const target = "/project/日本 語.ts";
  const location = { from: 42, to: 48 };
  const token = "a".repeat(64);
  vi.stubGlobal(
    "fetch",
    vi.fn((_: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body));
      bodies.push(body);
      return Promise.resolve(
        Response.json(body.op === "connect" ? { token, target, diff: false, location } : state),
      );
    }),
  );
  const tab = createTabSession("b".repeat(64), undefined, () => ({
    getItem: () => null,
    setItem,
  }));
  const results = await Promise.all([tab.initialState(), tab.initialState()]);
  expect(results.filter((state) => state.location)).toEqual([{ ...state, location }]);
  expect(bodies).toEqual([{ op: "connect" }, { op: "state", target }, { op: "state", target }]);
  expect(setItem.mock.calls.map(([key, value]) => [key, JSON.parse(value)])).toEqual([
    ["miru.tab.v1", { token, launch: { target } }],
  ]);
});

it("opens a diff launch with no source location", async () => {
  const target = "/project";
  const state: State = {
    root: { id: "project", name: "project", displayPath: target, canParent: true },
    selected: null,
    diffMode: true,
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ token: "a".repeat(64), target, diff: true }))
    .mockResolvedValueOnce(Response.json(state));
  vi.stubGlobal("fetch", fetch);
  const tab = createTabSession("b".repeat(64), undefined, () => ({
    getItem: () => null,
    setItem: vi.fn(),
  }));
  await expect(tab.initialState()).resolves.toEqual(state);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { op: "connect" },
    { op: "state", target, diffMode: true },
  ]);
});

it("rejects malformed ranges and ranges on a missing target or a diff launch before reading state", async () => {
  for (const result of [
    {
      token: "a".repeat(64),
      target: "/project/test.ts",
      diff: false,
      location: { from: 4, to: 3 },
    },
    { token: "a".repeat(64), target: "/project/test.ts", diff: false, location: null },
    { token: "a".repeat(64), target: "/project/test.ts", diff: true, location: { from: 1, to: 1 } },
    { token: "a".repeat(64), diff: false, location: { from: 1, to: 1 } },
  ]) {
    const request = vi.fn(() => Promise.resolve(Response.json(result)));
    vi.stubGlobal("fetch", request);
    const tab = createTabSession("b".repeat(64), undefined, () => ({
      getItem: () => null,
      setItem: vi.fn(),
    }));
    await expect(tab.initialState()).rejects.toThrow("接続情報");
    expect(request).toHaveBeenCalledTimes(1);
  }
});
