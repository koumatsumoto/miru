import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { startServer } from "../src/server/server";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

async function withSettingsServer(
  home: string,
  check: (api: (body: Record<string, string>) => Promise<Response>) => Promise<void>,
) {
  const server = await startServer({
    home,
    loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
  });
  try {
    const token = await (await fetch(server.url)).text();
    await check((body) =>
      fetch(server.url + "/api", {
        method: "POST",
        headers: {
          Origin: server.url,
          "X-EV-Session": token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
  } finally {
    await server.close();
  }
}

it("uses the default when settings are moved aside during a read, leaving the backup and the viewer usable", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "miru-settings-reset-"));
  try {
    await withSettingsServer(home, async (api) => {
      expect(await (await api({ op: "set-theme", theme: "dark" })).json()).toEqual({
        theme: "dark",
      });
      const file = path.join(home, ".miru", "settings.json");
      const backup = file + ".backup";
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(open).mockImplementation(async (name, flags, mode) => {
        if (typeof name === "string" && path.basename(name) === "settings.json") {
          vi.mocked(open).mockImplementation(fs.open);
          await rename(file, backup);
        }
        return fs.open(name, flags, mode);
      });
      const reset = await api({ op: "preferences" });
      expect(reset.status).toBe(200);
      expect(await reset.json()).toEqual({});
      expect(await (await api({ op: "set-theme", theme: "light" })).json()).toEqual({
        theme: "light",
      });
      expect(await (await api({ op: "preferences" })).json()).toEqual({ theme: "light" });
      expect(await readFile(backup, "utf8")).toBe('{"theme":"dark"}\n');
    });
  } finally {
    vi.mocked(open).mockReset();
    await rm(home, { recursive: true, force: true });
  }
});

it.each(["", '{"theme":'] as const)(
  "starts with defaults for an empty or incomplete settings file (%j) and only repairs it on explicit save",
  async (contents) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "miru-settings-launch-"));
    const file = path.join(home, ".miru", "settings.json");
    try {
      await mkdir(path.dirname(file), { mode: 0o700 });
      await writeFile(file, contents, { mode: 0o600 });
      await withSettingsServer(home, async (api) => {
        const prefs = await api({ op: "preferences" });
        expect(prefs.status).toBe(200);
        expect(await prefs.json()).toEqual({});
        expect((await api({ op: "state" })).status).toBe(200);
        expect(await readFile(file, "utf8")).toBe(contents);
        const saved = await api({ op: "set-theme", theme: "dark" });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ theme: "dark" });
      });
      await withSettingsServer(home, async (api) => {
        expect(await (await api({ op: "preferences" })).json()).toEqual({ theme: "dark" });
        expect(await readFile(file, "utf8")).toBe('{"theme":"dark"}\n');
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
