import { mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { once } from "node:events";
import { createServer, Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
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

it.each(["published", "failed", "timed out"] as const)(
  "closes the foreground port immediately and reports whether the accepted theme save was %s",
  async (outcome) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "miru-shutdown-"));
    const entered = gate();
    const allowed = gate();
    try {
      const viewer = await startServer({
        home,
        loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
      });
      let stopping: Promise<void> | undefined;
      try {
        const server: unknown = vi.mocked(createServer).mock.results.at(-1)?.value;
        if (!(server instanceof Server)) throw new Error("Missing HTTP server fixture");
        const token = await (await fetch(viewer.url)).text();
        const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        vi.mocked(rename).mockImplementationOnce(async (from, to) => {
          entered.release();
          await allowed.reached;
          if (outcome === "failed") throw new Error("Controlled save failure");
          await fs.rename(from, to);
        });
        const save = fetch(`${viewer.url}/api`, {
          method: "POST",
          headers: {
            Origin: viewer.url,
            "X-EV-Session": token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ op: "set-theme", theme: "dark" }),
        }).then(
          () => "answered",
          () => "disconnected",
        );
        await entered.reached;
        const disconnected = once(server, "close");
        let finished = false;
        const close = viewer.close({ writeGraceMs: outcome === "timed out" ? 10 : 3000 });
        stopping = close.then(
          () => {
            finished = true;
          },
          () => {
            finished = true;
          },
        );
        await disconnected;
        expect(await save).toBe("disconnected");
        if (outcome !== "timed out") {
          expect(finished).toBe(false);
          allowed.release();
        }
        if (outcome === "published") {
          await close;
          const directory = path.join(home, ".miru");
          expect(await readdir(directory)).toEqual(["settings.json"]);
          expect(JSON.parse(await readFile(path.join(directory, "settings.json"), "utf8"))).toEqual(
            {
              theme: "dark",
            },
          );
        } else {
          await expect(close).rejects.toThrow("変更完了を確認できませんでした");
        }
      } finally {
        allowed.release();
        await (stopping ?? viewer.close());
        // In the timeout case only the test process continues after closing.
        if (outcome === "timed out") {
          await vi.waitFor(async () =>
            expect(await readdir(path.join(home, ".miru"))).toEqual(["settings.json"]),
          );
        }
        vi.mocked(rename).mockReset();
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
