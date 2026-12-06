import { afterAll, afterEach, beforeAll, expect, vi } from "vite-plus/test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../../src/server/server";

beforeAll(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
});
afterAll(() => vi.unstubAllEnvs());

export const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});
export type Snapshot = {
  root: { displayPath: string };
  selected: { id: string } | null;
  pendingSelection?: string;
  diffMode: boolean;
};
export function tabClient(url: string, headers: Record<string, string>) {
  let context: { root: string; selected: string | null; diffMode: boolean } | undefined;
  return async (op: string, data: Record<string, unknown> = {}) => {
    const response = await fetch(url + "/api", {
      method: "POST",
      headers,
      body: JSON.stringify({ op, context, ...data }),
    });
    if (
      response.ok &&
      ["state", "home", "parent", "top", "openSearch", "openEntry", "refresh"].includes(op)
    ) {
      const result = (await response.clone().json()) as Snapshot;
      context = {
        root: result.root.displayPath,
        selected: result.selected?.id ?? result.pendingSelection ?? null,
        diffMode: result.diffMode,
      };
    }
    return response;
  };
}
export async function fixture(withTarget = true) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ev-http-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "web"));
  await mkdir(path.join(root, "web", "assets"));
  await writeFile(
    path.join(root, "web", "index.html"),
    '<meta name="ev-session" content="__EV_SESSION__"><script type="module" src="/assets/view.js"></script>',
  );
  await writeFile(path.join(root, "web", "assets", "view.js"), "export {};");
  await mkdir(path.join(root, "files"));
  await mkdir(path.join(root, "other"));
  await writeFile(path.join(root, "files", "test.md"), "# Local");
  await writeFile(path.join(root, "other", "secret"), "secret");
  const opened: string[] = [];
  const revealed: string[] = [];
  const foldersOpened: string[] = [];
  const edited: string[] = [];
  const server = await startServer({
    ...(withTarget && { target: path.join(root, "files") }),
    home: root,
    webRoot: path.join(root, "web"),
    editor: async (target) => {
      edited.push(target);
    },
    directoryOpener: async (target) => {
      foldersOpened.push(target);
    },
    revealer: async (target) => {
      revealed.push(target);
    },
    opener: async (target) => {
      opened.push(target);
    },
  });
  cleanup.push(() => server.close());
  const html = await (await fetch(server.url)).text();
  const token = html.match(/content="([a-f0-9]+)"/)![1];
  const headers = { Origin: server.url, "X-EV-Session": token, "Content-Type": "application/json" };
  const newTab = () => tabClient(server.url, headers);
  return { root, server, headers, api: newTab(), newTab, opened, revealed, foldersOpened, edited };
}

export async function mutationEntries(api: ReturnType<typeof tabClient>, id: string) {
  const response = await api("list", { id, phase: "plain" });
  expect(response.status).toBe(200);
  const { entries } = (await response.json()) as { entries: { id: string; name: string }[] };
  return new Map(entries.map((entry) => [entry.name, entry.id]));
}
