import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer, Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { isNavigationState } from "../src/shared/viewer-api";
import { startServer } from "../src/server/server";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});
vi.mock("node:http", async (load) => {
  const http = await load<typeof import("node:http")>();
  return { ...http, createServer: vi.fn(http.createServer) };
});

function gate() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

it("lets another tab read while saving and finishes the accepted save after its tab closes", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "miru-operation-lifetime-"));
  const pending = new AbortController();
  const renameStarted = gate();
  const renameAllowed = gate();
  const responseClosed = gate();
  try {
    const target = path.join(home, "サンプル.md");
    const original = "# 読みながら設定を保存\n";
    await writeFile(target, original);
    const viewer = await startServer({
      target,
      home,
      loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
    });
    try {
      const access = await (await fetch(viewer.url)).text();
      const send = (body: Record<string, unknown>, signal?: AbortSignal) =>
        fetch(`${viewer.url}/api`, {
          method: "POST",
          headers: {
            Origin: viewer.url,
            "X-EV-Session": access,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          ...(signal && { signal }),
        });
      const saved = await send({ op: "set-theme", theme: "dark" });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ theme: "dark" });

      const transport: unknown = vi.mocked(createServer).mock.results.at(-1)?.value;
      if (!(transport instanceof Server)) throw new Error("No loopback HTTP fixture");
      transport.once("request", (_, response) => response.once("close", responseClosed.release));
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(rename).mockImplementationOnce(async (from, to) => {
        renameStarted.release();
        await renameAllowed.reached;
        await fs.rename(from, to);
      });

      const saving = send({ op: "set-theme", theme: "light" }, pending.signal).then(
        () => null,
        (error: unknown) => error,
      );
      await renameStarted.reached;

      const existing = await send({ op: "preferences" });
      expect(existing.status).toBe(200);
      expect(await existing.json()).toEqual({ theme: "dark" });

      const state: unknown = await (await send({ op: "state" })).json();
      if (!isNavigationState(state) || !state.root || !state.selected)
        throw new Error("The viewer did not open the fixture file");
      const id = state.selected.id;
      const read = await send({
        op: "read",
        id,
        context: { root: state.root.displayPath, selected: id, diffMode: false },
      });
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ text: original, relativePath: "サンプル.md" });

      pending.abort();
      expect(await saving).toMatchObject({ name: "AbortError" });
      await responseClosed.reached;
      renameAllowed.release();
      await vi.waitFor(async () => {
        const result = await send({ op: "preferences" });
        expect(result.status).toBe(200);
        expect(await result.json()).toEqual({ theme: "light" });
        expect(await readdir(path.join(home, ".miru"))).toEqual(["settings.json"]);
      });
    } finally {
      pending.abort();
      renameAllowed.release();
      vi.mocked(rename).mockReset();
      await viewer.close();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
