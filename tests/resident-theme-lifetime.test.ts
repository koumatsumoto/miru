import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { isRecord } from "../src/shared/viewer-api";
import { startServer } from "../src/server/server";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

let home: string;
let viewer: Awaited<ReturnType<typeof startServer>> | undefined;
const grant = "1".repeat(64);
const options = {
  resident: {
    secret: "0".repeat(64),
    redeemGrant: (supplied: string) => (supplied === grant ? { diff: false } : undefined),
  },
  loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
};

function post(url: string, token: string, body: object) {
  return fetch(`${url}/api`, {
    method: "POST",
    headers: { Origin: url, "X-EV-Session": token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function open() {
  viewer = await startServer({ ...options, home });
  const { url } = viewer;
  const opened: unknown = await (await post(url, grant, { op: "connect" })).json();
  if (!isRecord(opened) || typeof opened["token"] !== "string") throw new Error("No session");
  const token = opened["token"];
  return { url, send: (body: object) => post(url, token, body) };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "miru-resident-theme-"));
});
afterEach(async () => {
  await viewer?.close();
  viewer = undefined;
  vi.mocked(rename).mockReset();
  await rm(home, { recursive: true, force: true });
});

it("lets the next listener use the same port and session while an accepted old save finishes", async () => {
  const { url, send } = await open();
  await expect((await send({ op: "set-theme", theme: "light" })).json()).resolves.toEqual({
    theme: "light",
  });

  let allow!: () => void;
  const allowed = new Promise<void>((resolve) => {
    allow = resolve;
  });
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    enter();
    await allowed;
    await fs.rename(from, to);
  });
  const save = send({ op: "set-theme", theme: "dark" }).then(
    () => "answered",
    () => "disconnected",
  );

  try {
    await entered;
    await viewer?.close();
    viewer = undefined;
    expect(await save).toBe("disconnected");
    viewer = await startServer({ ...options, home, port: Number(new URL(url).port) });
    expect(viewer.url).toBe(url);
    expect(await (await send({ op: "preferences" })).json()).toEqual({ theme: "light" });
  } finally {
    allow();
  }
  await vi.waitFor(async () =>
    expect(await (await send({ op: "preferences" })).json()).toEqual({ theme: "dark" }),
  );
});

it.each(["ENOSPC", "EDQUOT"])(
  "explains how to retry a save after %s without losing the previous preference",
  async (code) => {
    const { send } = await open();
    const save = (theme: string) => send({ op: "set-theme", theme });
    expect(await (await save("light")).json()).toEqual({ theme: "light" });
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error(code), { code }));
    const failure = await save("dark");
    expect(failure.status).toBe(400);
    expect(await failure.json()).toEqual({
      error:
        "テーマを保存できませんでした。ホームフォルダーの空き容量または使用量の上限を確認し、もう一度選んでください。",
    });
    expect(await readdir(path.join(home, ".miru"))).toEqual(["settings.json"]);
    expect(await (await send({ op: "preferences" })).json()).toEqual({ theme: "light" });
    expect(await (await save("dark")).json()).toEqual({ theme: "dark" });
    expect(await (await send({ op: "preferences" })).json()).toEqual({ theme: "dark" });
  },
);
