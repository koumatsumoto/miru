import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
  rm,
  symlink,
  rename,
} from "node:fs/promises";
import os from "node:os";
import { request } from "node:http";
import path from "node:path";
import { checkoutEnvironment } from "../src/server/git-environment";
import { loadWebAssets, startServer } from "../src/server/server";
import { randomBytes } from "node:crypto";
import { isNavigationState, type ViewerOutput } from "../src/shared/viewer-api";

const fileOpen = vi.hoisted(() => ({
  afterOpen: undefined as ((target: string) => Promise<void>) | undefined,
}));

const directoryOpen = vi.hoisted(() => ({
  afterOpen: undefined as ((target: string) => Promise<void>) | undefined,
}));

const fileStat = vi.hoisted(() => ({
  beforeStat: undefined as ((target: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const beforeStat = fileStat.beforeStat;
      if (beforeStat && typeof args[0] === "string") await beforeStat(args[0]);
      return actual.stat(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const afterOpen = fileOpen.afterOpen;
      if (!afterOpen || typeof args[0] !== "string") return handle;
      try {
        await afterOpen(args[0]);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      const handle = await actual.opendir(...args);
      const afterOpen = directoryOpen.afterOpen;
      if (!afterOpen || typeof args[0] !== "string") return handle;
      try {
        await afterOpen(args[0]);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
  };
});

// Test repositories and Miru see the same basic file-based Git configuration.
function fixtureGit(directory: string, ...args: string[]) {
  return execFileSync("git", ["-C", directory, ...args], {
    env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
    encoding: "utf8",
  });
}

beforeAll(() => {
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
});
afterAll(() => vi.unstubAllEnvs());

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});
type Snapshot = {
  root: { displayPath: string };
  selected: { id: string } | null;
  pendingSelection?: string;
  diffMode: boolean;
};
function tabClient(url: string, headers: Record<string, string>) {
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
async function fixture(withTarget = true) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ev-http-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "web"));
  await mkdir(path.join(root, "web", "assets"));
  await writeFile(
    path.join(root, "web", "index.html"),
    '<meta name="ev-session" content="__EV_SESSION__">',
  );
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
const incompleteBundleNotice =
  "表示用ファイルが不完全です。ソース版は再ビルドし、配布版は再インストールしてください。";

it("gives recovery steps for missing installed viewer files without confusing other IO errors", async () => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-incomplete-install-"));
  cleanup.push(() => rm(web, { recursive: true, force: true }));
  await expect(loadWebAssets(web)).rejects.toMatchObject({ message: incompleteBundleNotice });
  await writeFile(path.join(web, "index.html"), "__EV_SESSION__");
  await expect(loadWebAssets(web)).rejects.toMatchObject({ message: incompleteBundleNotice });
  const assets = path.join(web, "assets");
  await writeFile(assets, "not a directory");
  await expect(loadWebAssets(web)).rejects.toMatchObject({ code: "ENOTDIR" });
  await rm(assets);
  await mkdir(assets);
  await expect(loadWebAssets(web)).resolves.toMatchObject({ index: "__EV_SESSION__" });
});

it("requires exactly one session marker to load the built viewer", async () => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-built-viewer-"));
  cleanup.push(() => rm(web, { recursive: true, force: true }));
  await mkdir(path.join(web, "assets"));
  const index = path.join(web, "index.html");
  const template = (markers: number) =>
    `<meta name="ev-session" content="${"__EV_SESSION__".repeat(markers)}">`;
  for (const markers of [0, 2]) {
    await writeFile(index, template(markers));
    await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  }
  await writeFile(index, template(1));
  expect((await loadWebAssets(web)).index).toBe(template(1));
});

it("loads the viewer only when all assets declared by the built HTML are present and nonempty", async () => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-declared-assets-"));
  cleanup.push(() => rm(web, { recursive: true, force: true }));
  const assets = path.join(web, "assets");
  await mkdir(path.join(assets, "scripts"), { recursive: true });
  const entry = path.join(assets, "scripts", "app.js");
  const style = path.join(assets, "theme.css");
  await writeFile(
    path.join(web, "index.html"),
    '<meta name="ev-session" content="__EV_SESSION__"><link href="/assets/theme.css" rel="stylesheet"><script type="module" src="/assets/scripts/app.js"></script>',
  );
  await writeFile(style, ".visible {}");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(entry, "");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(entry, "export {};");
  await writeFile(style, "");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(style, ".visible {}");
  await writeFile(path.join(assets, "unused.txt"), "");
  const loaded = await loadWebAssets(web);
  expect(loaded.assets.get("/assets/scripts/app.js")?.toString()).toBe("export {};");
  expect(loaded.assets.get("/assets/theme.css")?.toString()).toBe(".visible {}");
});

it("writes theme only to the authenticated server home preference, independent of the active folder", async () => {
  const { root, server, headers, api, newTab } = await fixture();
  const settings = path.join(root, ".miru", "settings.json");
  expect(await (await api("preferences")).json()).toEqual({});
  expect((await api("set-theme", { theme: { light: true } })).status).toBe(400);
  for (const extra of [{ Origin: "https://untrusted.test" }, { "X-EV-Session": "wrong" }]) {
    const response = await fetch(server.url + "/api", {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify({ op: "set-theme", theme: "dark" }),
    });
    expect(response.status).toBe(403);
    await response.text();
  }
  await expect(readFile(settings)).rejects.toMatchObject({ code: "ENOENT" });
  await api("state");
  expect(await (await api("set-theme", { theme: "dark", path: "elsewhere" })).json()).toEqual({
    theme: "dark",
  });
  expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({ theme: "dark" });
  expect(await (await newTab()("preferences")).json()).toEqual({ theme: "dark" });
});
it("protects bootstrap and API from hostile Host/Origin, missing token, embedded/cross-site requests and paths in URL", async () => {
  const { server, headers } = await fixture();
  for (const extra of [
    { Origin: "https://attacker.test" },
    { Host: "attacker.test" },
    { "Sec-Fetch-Site": "cross-site" },
  ] as Record<string, string>[]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(server.url, { headers: extra }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  }
  expect(
    (
      await fetch(server.url + "/api", {
        method: "POST",
        headers: { ...headers, "X-EV-Session": "wrong" },
        body: '{"op":"state"}',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await fetch(server.url + "/api", {
        method: "POST",
        headers: { ...headers, Origin: "null" },
        body: '{"op":"state"}',
      })
    ).status,
  ).toBe(403);
  expect((await fetch(server.url + "/api")).status).toBe(405);
  expect((await fetch(server.url + "/?path=/etc/passwd")).status).toBe(404);
  const root = await fetch(server.url);
  expect(root.headers.get("X-Frame-Options")).toBe("DENY");
  expect(root.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  expect(root.headers.get("Access-Control-Allow-Origin")).toBeNull();
});
it("starts with an ordinary HOME directory tree and issues IDs bound to the selected root", async () => {
  const { root, api } = await fixture(false);
  const initial = await (await api("state")).json();
  expect(initial).not.toHaveProperty("launcher");
  expect(initial.root.displayPath).toBe(root);
  expect(initial.selected).toBeNull();
  const list = await (await api("list", { id: initial.root.id })).json();
  const folder = list.entries.find((entry: { name: string }) => entry.name === "files");
  const opened = await (await api("openEntry", { id: folder.id })).json();
  expect(opened.root.displayPath).toBe(path.join(root, "files"));
  expect((await api("list", { id: initial.root.id })).status).toBe(400);
  const items = await (await api("list", { id: opened.root.id })).json();
  const file = items.entries[0];
  const selected = await (await api("openEntry", { id: file.id })).json();
  expect(selected.selected.name).toBe("test.md");
  expect(file.id).toBe(selected.selected.id); // same root, no process-local ID rotation
  expect((await api("read", { id: file.id })).status).toBe(200);
  const home = await (await api("home")).json();
  expect(home.root.displayPath).toBe(root);
  expect(home.selected).toBeNull();
  expect((await api("read", { id: selected.selected.id })).status).toBe(400);
});

it.skipIf(process.platform !== "linux")(
  "distinguishes an absent target from a regular file used as a parent folder",
  async () => {
    const { root, api } = await fixture();
    const top = path.join(root, "files");
    const existing = path.join(top, "test.md");
    const opened: unknown = await (await api("state", { target: existing })).json();
    if (!isNavigationState(opened) || !opened.selected) throw new Error("Expected a selected file");

    const missing = await api("state", { target: path.join(top, "missing.txt") });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      error: "指定されたファイル・フォルダが見つかりません。パスを確認してください。",
    });
    const notDirectory = await api("state", { target: path.join(existing, "child.txt") });
    expect(notDirectory.status).toBe(400);
    expect(await notDirectory.json()).toEqual({
      error: "指定したパスにフォルダではない項目があります。パスを確認してください。",
    });
    expect(await (await api("refresh")).json()).toEqual(opened);
    expect(await (await api("read", { id: opened.selected.id })).json()).toMatchObject({
      text: "# Local",
    });
  },
);

it.skipIf(process.platform === "win32")(
  "identifies a circular local link both in the file tree and when opened by path",
  async () => {
    const { root, api } = await fixture();
    const folder = path.join(root, "files");
    const link = path.join(folder, "draft.md");
    await symlink("draft.md", link);
    const opened: unknown = await (
      await api("state", { target: path.join(folder, "test.md") })
    ).json();
    if (!isNavigationState(opened) || !opened.root || !opened.selected)
      throw new Error("Expected a selected file");
    const list: ViewerOutput<"list"> = await (
      await api("list", { id: opened.root.id, phase: "plain" })
    ).json();
    const entry = list.entries.find(({ name }) => name === "draft.md");
    if (!entry?.symlink) throw new Error("Expected a visible symlink");
    for (const response of [
      await api("state", { target: link }),
      await api("openEntry", { id: entry.id }),
    ]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "シンボリックリンクを解決できません。リンクの循環や段数を確認してください。",
      });
    }
    expect(await (await api("refresh")).json()).toEqual(opened);
    await rm(link);
    await symlink("test.md", link);
    expect(await (await api("openEntry", { id: entry.id })).json()).toMatchObject({
      selected: { id: opened.selected.id },
    });
  },
);
it.skipIf(process.platform === "win32")(
  "reports a circular replacement of the saved top and retries the same selection after repair",
  async () => {
    const { root, api } = await fixture();
    const folder = path.join(root, "files");
    const archived = path.join(root, "archived");
    const opened: unknown = await (
      await api("state", { target: path.join(folder, "test.md") })
    ).json();
    if (!isNavigationState(opened) || !opened.selected) throw new Error("Expected a selected file");
    await rename(folder, archived);
    await symlink(path.basename(folder), folder, "dir");
    for (const response of [await api("refresh"), await api("read", { id: opened.selected.id })]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "シンボリックリンクを解決できません。リンクの循環や段数を確認してください。",
      });
    }
    await rm(folder);
    await rename(archived, folder);
    expect(await (await api("refresh")).json()).toEqual(opened);
    expect(await (await api("read", { id: opened.selected.id })).json()).toMatchObject({
      text: "# Local",
    });
  },
);
it.skipIf(process.platform !== "linux")(
  "reports a filename exceeding the filesystem byte limit without losing the tab’s previous selection",
  async () => {
    const { root, api } = await fixture();
    const files = path.join(root, "files");
    const readable = path.join(files, "長".repeat(42) + ".md");
    await writeFile(readable, "# Local");
    const opened: unknown = await (await api("state", { target: readable })).json();
    if (!isNavigationState(opened) || !opened.selected) throw new Error("Expected a selected file");
    const response = await api("state", { target: path.join(files, "長".repeat(100) + ".md") });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "名前またはパスが長すぎます。短い名前または浅いフォルダを選んでください。",
    });
    expect(await (await api("refresh")).json()).toEqual(opened);
    expect(await (await api("read", { id: opened.selected.id })).json()).toMatchObject({
      text: "# Local",
    });
  },
);

it("reads an explicitly opened ignored file without changing another tab’s filtered results", async () => {
  const { root, api, newTab } = await fixture();
  const folder = path.join(root, "files");
  const generated = path.join(folder, "generated");
  await mkdir(generated);
  const name = "test.md";
  const target = path.join(generated, name);
  await writeFile(target, "# Generated copy");
  await writeFile(path.join(folder, ".gitignore"), "/generated/\n");
  fixtureGit(folder, "init", "-q", "--template=");
  await api("state");
  const search = async () => {
    const response = await api("tree-search", {
      query: name,
      excludeGit: true,
      excludeIgnored: true,
      changedOnly: false,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as ViewerOutput<"tree-search">;
  };
  const before = await search();
  expect(before.git).toBe("ready");
  expect(before.entries.map(({ displayPath }) => displayPath)).toEqual([name]);
  const peer = newTab();
  const opened: unknown = await (await peer("state", { target })).json();
  if (!isNavigationState(opened) || !opened.selected) throw new Error("Expected a selected file");
  expect(opened.root?.displayPath).toBe(generated);
  expect(await (await peer("read", { id: opened.selected.id })).json()).toMatchObject({
    text: "# Generated copy",
    relativePath: name,
  });
  expect(await (await peer("refresh")).json()).toEqual(opened);
  expect(await search()).toEqual(before);
  expect(await (await api("read", { id: before.entries[0]!.id })).json()).toMatchObject({
    text: "# Local",
    relativePath: name,
  });
});

it("excludes only Git-ignored entries on request, retaining changed or deleted rows and scoped IDs", async () => {
  const { root, api } = await fixture();
  const directory = path.join(root, "files");
  const git = (...args: string[]) => fixtureGit(directory, ...args);
  await writeFile(
    path.join(directory, ".gitignore"),
    "*.log\ngone/\nignored-contents/*\nignored-deep/**\nmixed/*\n!mixed/keep.txt\n",
  );
  for (const name of ["ignored-contents", "ignored-deep", "mixed"]) {
    await mkdir(path.join(directory, name));
    await writeFile(path.join(directory, name, "untracked.txt"), "ignored");
  }
  await writeFile(path.join(directory, "mixed", "keep.txt"), "explicitly unignored");
  await writeFile(path.join(directory, "ignored.log"), "ignored");
  let state = await (await api("state")).json();
  const list = async (id: string, excludeIgnored?: boolean) => {
    const response = await api("list", { id, excludeIgnored });
    expect(response.status).toBe(200);
    return (await response.json()) as {
      entries: { id: string; name: string; changed: boolean; deleted: boolean }[];
      gitMessage?: string;
    };
  };
  expect((await list(state.root.id, true)).entries.map((e) => e.name)).toContain("ignored.log");

  git("init", "-q");
  await mkdir(path.join(directory, "gone"));
  await writeFile(path.join(directory, "gone", "tracked.log"), "before");
  git("add", "-f", "gone/tracked.log", "test.md");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "base");
  git("rm", "-q", "gone/tracked.log");
  state = await (await api("refresh")).json();
  const all = await list(state.root.id);
  const visible = await list(state.root.id, true);
  expect(visible.gitMessage).toBeUndefined();
  expect(visible.entries).toEqual(
    all.entries.filter(
      (e) => !["ignored.log", "ignored-contents", "ignored-deep"].includes(e.name),
    ),
  );
  expect(visible.entries.map((e) => e.name)).toContain(".git");
  const gone = visible.entries.find((e) => e.name === "gone")!;
  expect(gone).toMatchObject({ changed: true, deleted: true });
  expect((await list(gone.id, true)).entries).toMatchObject([
    { name: "tracked.log", changed: true, deleted: true },
  ]);
  expect(await list(state.root.id, false)).toEqual(all);
  expect((await api("list", { id: state.root.id, excludeIgnored: "true" })).status).toBe(400);

  const filters = { excludeGit: true, excludeIgnored: true, changedOnly: true };
  const filtered = await (await api("list", { id: state.root.id, ...filters })).json();
  expect(filtered.filters).toEqual({ applied: filters, unavailable: {} });
  expect(filtered.entries).toEqual(visible.entries.filter((entry) => entry.changed));
  const ids = [state.root.id, gone.id, "invalid"];
  const batch = async () => (await api("list-batch", { ids, ...filters })).json();
  const firstBatch = await batch();
  expect(firstBatch.filters).toEqual(filtered.filters);
  expect(firstBatch.folders[state.root.id].entries).toEqual(filtered.entries);
  expect(firstBatch.folders[gone.id].entries).toEqual((await list(gone.id, true)).entries);
  expect(firstBatch.folders.invalid.error).toContain("表示範囲");
  await writeFile(path.join(directory, "test.md"), "external edit");
  await api("refresh");
  expect((await batch()).folders[state.root.id].entries).toContainEqual(
    expect.objectContaining({ name: "test.md", changed: true }),
  );
  git("restore", "test.md");
  expect((await api("list-batch", { ids: Array(33).fill(gone.id), ...filters })).status).toBe(400);
  const deleted = await (await api("tree-search", { query: "tracked.log", ...filters })).json();
  expect(deleted.filters).toEqual(filtered.filters);
  expect(deleted.entries).toMatchObject([{ name: "tracked.log", changed: true, deleted: true }]);
  const metadata = await (
    await api("tree-search", { query: ".git/config", ...filters, changedOnly: false })
  ).json();
  expect(metadata.entries).toEqual([]);
  expect((await api("list", { id: state.root.id, changedOnly: "true" })).status).toBe(400);

  // A list made after a config change reports the live status failure; the
  // independent check-ignore operation still works without invoking a filter.
  git("config", "filter.unused.clean", "must-not-run");
  const blocked = await list(state.root.id, true);
  expect(blocked.gitMessage).toContain("外部Gitフィルター");
  expect(blocked.entries.map((e) => e.name)).not.toContain("ignored.log");
  expect(blocked.entries.map((e) => e.name)).not.toContain("ignored-contents");
  expect(blocked.entries.map((e) => e.name)).toContain("mixed");
  const fallback = await (await api("list", { id: state.root.id, ...filters })).json();
  expect(fallback.filters).toEqual({
    applied: { ...filters, changedOnly: false },
    unavailable: { changedOnly: blocked.gitMessage },
  });
  expect(fallback.entries).toEqual(blocked.entries.filter((entry) => entry.name !== ".git"));
  const fallbackSearch = await (await api("tree-search", { query: "test.md", ...filters })).json();
  expect(fallbackSearch.filters).toEqual(fallback.filters);
  expect(fallbackSearch.entries).toMatchObject([{ name: "test.md", changed: false }]);
});
it("keeps same-named files distinct across plain expansion, full listing and tree filtering", async () => {
  const { root, api } = await fixture();
  const top = path.join(root, "files");
  const names = ["drafts", "empty", "shared"] as const;
  const filename = "作業メモ.txt";
  for (const folder of names) await mkdir(path.join(top, folder));
  await writeFile(path.join(top, "drafts", filename), "下書き");
  await writeFile(path.join(top, "shared", filename), "共有版");

  const start: unknown = await (await api("state")).json();
  if (!isNavigationState(start) || !start.root) throw new Error("Expected an Explorer root");
  const topId = start.root.id;
  const flags = { excludeGit: true, excludeIgnored: false, changedOnly: false };
  const getListing = async (phase?: "plain") => {
    const response = await api("list", { id: topId, ...flags, phase });
    expect(response.status).toBe(200);
    return (await response.json()) as ViewerOutput<"list">;
  };
  const plain = await getListing("plain");
  const full = await getListing();
  expect(plain).toMatchObject({ git: "pending", filters: { applied: flags } });
  expect(full).toMatchObject({ git: "unavailable", filters: { applied: flags } });
  expect(full.entries).toEqual(plain.entries);
  expect(plain.entries.map(({ name }) => name)).toEqual([...names, "test.md"]);
  const entry = (name: string) => {
    const found = plain.entries.find((item) => item.name === name);
    if (!found) throw new Error(`Explorer did not list ${name}`);
    return found.id;
  };

  const drafts = entry("drafts");
  const empty = entry("empty");
  const shared = entry("shared");
  const file = entry("test.md");
  const batched = await api("list-batch", {
    ids: [drafts, file, empty, shared, drafts],
    phase: "plain",
    ...flags,
  });
  expect(batched.status).toBe(200);
  const batch = (await batched.json()) as ViewerOutput<"list-batch">;
  expect(batch.git).toBe("pending");
  expect(new Set(Object.keys(batch.folders))).toEqual(new Set([drafts, file, empty, shared]));
  expect(batch.folders[file]).toEqual({ error: "表示できるフォルダを選んでください。" });
  expect(batch.folders[empty]).toEqual({ entries: [] });
  const draftsEntry = batch.folders[drafts];
  const sharedEntry = batch.folders[shared];
  if (!draftsEntry || !("entries" in draftsEntry) || !sharedEntry || !("entries" in sharedEntry))
    throw new Error("Expected both ordinary folder listings");
  const ids = [draftsEntry, sharedEntry].map(({ entries }) => {
    expect(entries).toMatchObject([{ name: filename, directory: false }]);
    return entries[0]!.id;
  });
  expect(ids[0]).not.toBe(ids[1]);

  const filtered = await api("tree-search", { query: filename, ...flags });
  expect(filtered.status).toBe(200);
  const result = (await filtered.json()) as ViewerOutput<"tree-search">;
  expect(result).toMatchObject({ git: "unavailable", truncated: false });
  expect(result.entries.map(({ id, displayPath }) => [id, displayPath])).toEqual([
    [ids[0], `drafts/${filename}`],
    [ids[1], `shared/${filename}`],
  ]);
  for (const [index, text] of ["下書き", "共有版"].entries()) {
    const read = await api("read", { id: ids[index] });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      text,
      relativePath: result.entries[index]!.displayPath,
    });
  }
  expect(await (await api("refresh")).json()).toEqual(start);
});

it("opens the intended same-named file through either search without changing a peer's view", async () => {
  const { root, newTab } = await fixture();
  const top = path.join(root, "files");
  const draft = path.join(top, "draft");
  const shared = path.join(top, "shared");
  const filename = "作業メモ.txt";
  await mkdir(draft);
  await mkdir(shared);
  await writeFile(path.join(draft, filename), "まだレビューしていない。");
  const reviewed = "1行目：見出し\n確認済みの共有メモ。\n";
  await writeFile(path.join(shared, filename), reviewed);
  const a = newTab();
  const b = newTab();
  for (const tab of [a, b]) {
    const response = await tab("state", { target: top, diffMode: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      root: { displayPath: top },
      selected: null,
      diffMode: true,
    });
  }
  const flags = { excludeGit: true, excludeIgnored: false, changedOnly: false };
  const sidebar = await a("tree-search", { query: `draft/${filename}`, ...flags });
  expect(sidebar.status).toBe(200);
  const tree = (await sidebar.json()) as ViewerOutput<"tree-search">;
  expect(tree.entries).toMatchObject([{ displayPath: `draft/${filename}` }]);
  const target = await a("openEntry", { id: tree.entries[0]!.id });
  expect(target.status).toBe(200);
  const draftState: unknown = await target.json();
  if (!isNavigationState(draftState) || !draftState.selected)
    throw new Error("Expected the draft to open");
  expect(draftState).toMatchObject({
    root: { displayPath: draft },
    selected: { name: filename },
    diffMode: true,
  });

  const header = await b("content-search", { query: "確認済みの共有メモ" });
  expect(header.status).toBe(200);
  const search = (await header.json()) as ViewerOutput<"content-search">;
  expect(search.results).toMatchObject([{ displayPath: `shared/${filename}`, line: 2 }]);
  const hit = search.results[0]!;
  const selected = await b("openSearch", {
    id: hit.id,
    location: { from: hit.line, to: hit.line },
  });
  expect(selected.status).toBe(200);
  const sharedState: unknown = await selected.json();
  if (!isNavigationState(sharedState) || !sharedState.selected)
    throw new Error("Expected the shared file to open");
  expect(sharedState).toMatchObject({
    root: { displayPath: shared },
    selected: { name: filename },
    diffMode: false,
    location: { from: 2, to: 2 },
  });
  expect(sharedState.selected.id).not.toBe(draftState.selected.id);
  expect(await (await b("read", { id: sharedState.selected.id })).json()).toMatchObject({
    text: reviewed,
    relativePath: filename,
  });
  expect(await (await a("refresh")).json()).toEqual(draftState);
  expect(await (await a("read", { id: draftState.selected.id })).json()).toMatchObject({
    text: "まだレビューしていない。",
    relativePath: filename,
  });

  expect(await (await b("parent")).json()).toMatchObject({
    root: { displayPath: top },
    selected: null,
    diffMode: false,
  });
  const reopened = await b("openSearch", { id: hit.id });
  expect(reopened.status).toBe(200);
  const reopenedState: unknown = await reopened.json();
  if (!isNavigationState(reopenedState)) throw new Error("Expected to reopen after going up");
  expect(reopenedState.selected).toEqual(sharedState.selected);
  expect(reopenedState.location).toBeUndefined();
});

it("searches under the current top, revalidates results and refuses symlink escapes", async () => {
  const { root, api } = await fixture();
  await api("state");
  expect(await (await api("search", { query: "secret" })).json()).toMatchObject({ results: [] });
  const found = await (await api("search", { query: "test" })).json();
  expect(found.results).toMatchObject([{ displayPath: "test.md", directory: false }]);
  await api("refresh");
  expect((await api("openSearch", { id: found.results[0].id })).status).toBe(200);
  await api("parent");
  expect((await api("openSearch", { id: found.results[0].id })).status).toBe(400);
  const wider = await (await api("search", { query: "secret" })).json();
  expect(wider.results).toMatchObject([{ displayPath: path.join("other", "secret") }]);
  // Explicit launch back to the files root, independently of search IDs.
  await api("state", { target: path.join(root, "files") });
  await symlink(path.join(root, "other"), path.join(root, "files", "escape"));
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const escape = list.entries.find((entry: { name: string }) => entry.name === "escape");
  expect((await api("openEntry", { id: escape.id })).status).toBe(400);
});
it.skipIf(process.platform === "win32")(
  "finds literal backslashes in POSIX names without losing portable separator queries",
  async () => {
    const { root, api } = await fixture();
    const directory = path.join(root, "files");
    const literal = "notes\\alpha.md";
    await writeFile(path.join(directory, literal), "literal");
    await mkdir(path.join(directory, "weekly"));
    const nested = path.join("weekly", "summary.md");
    await writeFile(path.join(directory, nested), "nested");
    await api("state");

    for (const query of ["weekly/summary", "weekly\\summary"]) {
      const result = await (await api("search", { query })).json();
      expect(result).toMatchObject({
        truncated: false,
        results: [{ name: "summary.md", displayPath: nested, directory: false }],
      });
    }

    const result = await (await api("search", { query: "NOTES\\ALPHA" })).json();
    expect(result).toMatchObject({
      truncated: false,
      results: [{ name: literal, displayPath: literal, directory: false }],
    });
    const opened = await api("openSearch", { id: result.results[0].id });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ selected: { name: literal } });
  },
);

it("allows opaque signed IDs only in the root where they were issued", async () => {
  const { api } = await fixture();
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const id = list.entries[0].id;
  expect(id).not.toContain("/");
  expect((await (await api("read", { id })).json()).text).toBe("# Local");
  expect((await api("read", { id: "/etc/passwd" })).status).toBe(400);
  await api("parent");
  expect((await api("read", { id })).status).toBe(400);
});
it("serves scoped Markdown raster bytes and opens HTML only on explicit request", async () => {
  const { root, api, opened } = await fixture();
  const raster = Buffer.from("raster bytes");
  await symlink(path.join(root, "other"), path.join(root, "files", "escape"));
  await writeFile(path.join(root, "files", "page.html"), "<h1>Page</h1>");
  await writeFile(path.join(root, "files", "cover.png"), raster);
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const html = list.entries.find((entry: { name: string }) => entry.name === "page.html");
  const markdown = list.entries.find((entry: { name: string }) => entry.name === "test.md");
  const image = await api("resource", { id: markdown.id, reference: "cover.png" });
  expect(image.status).toBe(200);
  expect(await image.json()).toEqual({ mime: "image/png", data: raster.toString("base64") });
  expect((await api("resource", { id: markdown.id, reference: "escape/secret" })).status).toBe(400);
  expect((await api("external", { id: markdown.id })).status).toBe(400);
  expect(opened).toEqual([]);
  expect((await api("external", { id: html.id, expectedKind: null })).status).toBe(400);
  expect((await api("external", { id: html.id })).status).toBe(200);
  expect(opened).toEqual([path.join(root, "files", "page.html")]);
  expect((await api("read", { id: markdown.id })).status).toBe(200);
});

it("preserves ordinary UTF-8 source and withholds bytes and line paths for unsupported text", async () => {
  const { root, api } = await fixture();
  const text = "\uFEFF週報 🐈\r\n次の行";
  const files = [
    ["report.unknown", Buffer.from(text, "utf8")],
    ["utf16.txt", Buffer.from(text, "utf16le")],
    ["latin1.txt", Buffer.from("café", "latin1")],
  ] as const;
  for (const [name, bytes] of files) await writeFile(path.join(root, "files", name), bytes);
  const state = await (await api("state")).json();
  const { entries } = (await (await api("list", { id: state.root.id })).json()) as {
    entries: { name: string; id: string }[];
  };
  for (const [name] of files) {
    const read = await api("read", { id: entries.find((entry) => entry.name === name)?.id });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(
      name === "report.unknown"
        ? { mime: "text/plain", binary: false, text, data: "", relativePath: name }
        : { mime: "text/plain", binary: true, text: "", data: "" },
    );
  }
});

it("recovers the same selection across two refreshes when a file disappears and returns", async () => {
  const { root, api } = await fixture();
  const target = path.join(root, "files", "test.md");
  const opened: unknown = await (await api("state", { target })).json();
  if (!isNavigationState(opened) || !opened.selected)
    throw new Error("Expected the selected test file");
  await rm(target);
  expect(await (await api("refresh")).json()).toMatchObject({
    selected: null,
    pendingSelection: opened.selected.id,
  });
  await writeFile(target, "Revised");
  expect(await (await api("refresh")).json()).toMatchObject({ selected: opened.selected });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "remembers a selected file across reloads without treating a temporary permission failure as a deletion",
  async () => {
    const { root, api, newTab } = await fixture();
    const top = path.join(root, "files");
    const folder = path.join(top, "drafts");
    const target = path.join(folder, "notes.txt");
    await mkdir(folder);
    await writeFile(target, "First draft");
    fixtureGit(top, "init", "-q", "--template=");
    fixtureGit(top, "add", "--", "drafts/notes.txt");

    const opened: unknown = await (await api("state")).json();
    if (!isNavigationState(opened) || !opened.root) throw new Error("Missing root");
    const rootId = opened.root.id;
    const folderId = (await mutationEntries(api, rootId)).get("drafts");
    if (!folderId) throw new Error("Missing folder");
    const id = (await mutationEntries(api, folderId)).get("notes.txt");
    if (!id) throw new Error("Missing file");
    const context = { root: top, selected: id, diffMode: false };
    const initial: unknown = await (await api("state", { context })).json();
    expect(initial).toMatchObject({ selected: { id } });

    const peer = newTab();
    const other: unknown = await (
      await peer("state", { target: path.join(top, "test.md") })
    ).json();
    if (!isNavigationState(other) || !other.selected) throw new Error("Missing peer file");

    await chmod(folder, 0);
    try {
      for (const op of ["refresh", "state"]) {
        const result = await api(op);
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ selected: null, pendingSelection: id });
      }
      const listed = await api("tree-git", { ids: [rootId] });
      expect(listed.status).toBe(200);
      const overlay: unknown = await listed.json();
      expect(overlay).toMatchObject({ git: "ready" });
      expect(overlay).not.toHaveProperty("selected");
      const denied = await api("read", { id });
      expect(denied.ok).toBe(false);
      expect(await (await peer("refresh")).json()).toEqual(other);
      expect(await (await peer("read", { id: other.selected.id })).json()).toMatchObject({
        text: "# Local",
      });
    } finally {
      await chmod(folder, 0o700);
    }

    await writeFile(target, "Revised");
    expect(await (await api("state")).json()).toEqual(initial);
    expect(await (await api("read", { id })).json()).toMatchObject({
      text: "Revised",
      relativePath: "drafts/notes.txt",
    });
  },
);

it("reports a stale selected file consistently if its former parent is now a file", async () => {
  const { root, api } = await fixture();
  const current = path.join(root, "files");
  const former = path.join(current, "drafts");
  const archived = path.join(current, "archive");
  await mkdir(former);
  await writeFile(path.join(former, "guide.txt"), "Notes");
  const { root: top } = await (await api("state")).json();
  async function entries(id: string) {
    return (
      (await (await api("list", { id, phase: "plain", excludeGit: true })).json()) as {
        entries: { name: string; id: string }[];
      }
    ).entries;
  }
  const folder = (await entries(top.id)).find(({ name }) => name === "drafts")!;
  const file = (await entries(folder.id))[0];
  await rename(former, archived);
  await writeFile(former, "Drafts moved into archive");
  const stale = await api("read", { id: file.id });
  expect(stale.status).toBe(400);
  expect(await stale.json()).toEqual({
    error: "この項目は見つかりません。ページを再読み込みしてください。",
  });

  expect((await api("refresh")).status).toBe(200);
  const moved = (await entries(top.id)).find(({ name }) => name === "archive")!;
  const recovered = await api("read", { id: (await entries(moved.id))[0].id });
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({
    text: "Notes",
    relativePath: "archive/guide.txt",
  });
});

it.skipIf(process.platform !== "linux").each([
  { kind: "reading top", moveTop: true },
  { kind: "selected file’s parent folder", moveTop: false },
])(
  "reports a file moved when the $kind is renamed during an ordinary read",
  async ({ moveTop }) => {
    const { root, newTab } = await fixture(false);
    const top = path.join(root, "files");
    const parent = moveTop ? top : path.join(top, "notes");
    const destination = path.join(moveTop ? root : top, "archive");
    const neighbor = path.join(root, "other");
    const name = "作業メモ.md";
    if (!moveTop) await mkdir(parent);
    const target = path.join(parent, name);
    const original = "# 下書き";
    await writeFile(target, original);
    await writeFile(path.join(neighbor, name), "# 共有メモ");

    const active = newTab();
    const peer = newTab();
    const opened: unknown = await (await active("state", { target: top })).json();
    if (!isNavigationState(opened) || !opened.root) throw new Error("Expected the viewing top");
    const parentId =
      parent === top
        ? opened.root.id
        : (await mutationEntries(active, opened.root.id)).get("notes");
    if (!parentId) throw new Error("Expected the selected file’s folder");
    const entryId = (await mutationEntries(active, parentId)).get(name);
    if (!entryId) throw new Error("Expected the selected file");
    const state: unknown = await (
      await active("state", { context: { root: top, selected: entryId, diffMode: false } })
    ).json();
    const other: unknown = await (
      await peer("state", { target: path.join(neighbor, name) })
    ).json();
    if (!isNavigationState(state) || !state.selected) throw new Error("Expected a selected file");
    if (!isNavigationState(other) || !other.selected) throw new Error("Expected a peer file");
    expect(state.root?.displayPath).toBe(top);
    expect(await (await active("read", { id: state.selected.id })).json()).toMatchObject({
      text: original,
    });

    try {
      fileOpen.afterOpen = async (openedPath) => {
        if (openedPath !== target) return;
        fileOpen.afterOpen = undefined;
        await rename(parent, destination);
        if (!moveTop) await writeFile(parent, "Notes moved into archive");
      };
      const moved = await active("read", { id: state.selected.id });
      expect(moved.status).toBe(400);
      expect(await moved.json()).toEqual({
        error: "ファイルが変わりました。更新して再度選んでください。",
      });
    } finally {
      fileOpen.afterOpen = undefined;
    }
    expect(await (await peer("refresh")).json()).toEqual(other);
    expect(await (await peer("read", { id: other.selected.id })).json()).toMatchObject({
      text: "# 共有メモ",
    });

    if (moveTop) {
      const refresh = await active("refresh");
      expect(refresh.status).toBe(400);
      expect(await refresh.json()).toEqual({
        error: "表示中のフォルダが変わりました。ターミナルから miru <path> で開き直してください。",
      });
    } else {
      expect(await (await active("refresh")).json()).toMatchObject({
        selected: null,
        pendingSelection: state.selected.id,
      });
      await rm(parent);
    }
    await rename(destination, parent);
    expect(await (await active("refresh")).json()).toEqual(state);
    expect(await (await active("read", { id: state.selected.id })).json()).toMatchObject({
      text: original,
      relativePath: moveTop ? name : `notes/${name}`,
    });
  },
);

it.skipIf(process.platform !== "linux").each([
  { style: "atomic replacement", keepBackup: false },
  { style: "rename to backup", keepBackup: true },
])(
  "reports a file replaced during an ordinary save ($style) rather than showing a deletion",
  async ({ keepBackup }) => {
    const { root, api } = await fixture();
    const directory = path.join(root, "files");
    const file = path.join(directory, "test.md");
    const replacement = path.join(directory, "test-next.md");
    const git = (...args: string[]) => fixtureGit(directory, ...args);
    git("init", "-q", "--template=");
    git("add", "--", "test.md");
    git(
      "-c",
      "user.name=Miru test",
      "-c",
      "user.email=local-test@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "Original text",
    );
    await writeFile(file, "Working text");
    const { selected } = (await (await api("state", { target: file })).json()) as Snapshot;
    const id = selected!.id;
    const read = (op: "read" | "diff") =>
      op === "read" ? api("read", { id }) : api("diff", { id, stage: "unstaged" });

    try {
      for (const op of ["read", "diff"] as const) {
        const newText = `Saved during ${op}`;
        await writeFile(replacement, newText);
        fileOpen.afterOpen = async (target) => {
          if (target !== file) return;
          fileOpen.afterOpen = undefined;
          if (keepBackup) await rename(file, file + ".backup");
          await rename(replacement, file);
        };
        const response = await read(op);
        expect(await readFile(file, "utf8")).toBe(newText);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          error: "ファイルが変わりました。更新して再度選んでください。",
        });

        const refreshed = await read(op);
        expect(refreshed.status).toBe(200);
        expect(await refreshed.json()).toMatchObject(
          op === "read" ? { text: newText } : { before: "# Local", after: newText },
        );
      }
    } finally {
      fileOpen.afterOpen = undefined;
    }

    await rm(file);
    const removed = await read("diff");
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ before: "# Local", after: "" });
  },
);

it.skipIf(process.platform === "win32")(
  "keeps viewing a file through its link without comparing the link target instead",
  async () => {
    const { root, api } = await fixture();
    const top = path.join(root, "files");
    const link = path.join(top, "latest.txt");
    const git = (...args: string[]) => fixtureGit(top, ...args);
    await writeFile(path.join(top, "before.txt"), "First draft\n");
    await writeFile(path.join(top, "after.txt"), "Next draft\n");
    await symlink("before.txt", link);
    git("init", "-q", "--template=");
    git("add", "--", "before.txt", "after.txt", "latest.txt");
    git(
      "-c",
      "user.name=Miru test",
      "-c",
      "user.email=local-test@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "Track the two drafts and the link",
    );
    await rm(link);
    await symlink("after.txt", link);

    const { root: viewed } = (await (await api("state")).json()) as {
      root: { id: string; displayPath: string };
    };
    const { entries } = (await (
      await api("list", { id: viewed.id, phase: "plain", excludeGit: true })
    ).json()) as { entries: { name: string; id: string; symlink: boolean }[] };
    const entry = entries.find(({ name }) => name === "latest.txt");
    if (!entry) throw new Error("Expected the tracked link in the displayed tree");
    expect(entry.symlink).toBe(true);
    const context = { root: viewed.displayPath, selected: entry.id, diffMode: true };
    const restored = await api("refresh", { context });
    expect(await restored.json()).toMatchObject({
      selected: { name: "latest.txt", id: entry.id },
    });
    expect(await (await api("read", { context, id: entry.id })).json()).toMatchObject({
      text: "Next draft\n",
      relativePath: "latest.txt",
    });

    const unavailable = async (stage: "staged" | "unstaged") => {
      const response = await api("diff", { context, id: entry.id, stage });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        before: "",
        after: "",
        binary: false,
        message:
          "シンボリックリンク自体の差分は表示できません。リンク先は通常のファイル表示で確認できます。",
      });
    };
    expect(git("status", "--porcelain=v1", "--", "latest.txt")).toBe(" M latest.txt\n");
    await unavailable("unstaged");
    git("add", "--", "latest.txt");
    expect(git("status", "--porcelain=v1", "--", "latest.txt")).toBe("M  latest.txt\n");
    await unavailable("staged");
  },
);

it("reads UTF-8 SVG source and reports unsupported SVG encodings as binary", async () => {
  const { root, api } = await fixture();
  const source =
    '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<svg><text>週報🐈</text></svg>\r\n';
  const valid = Buffer.from(source, "utf8");
  const unsupported = Buffer.from(source.replace("UTF-8", "UTF-16"), "utf16le");
  await writeFile(path.join(root, "files", "report.svg"), valid);
  await writeFile(path.join(root, "files", "legacy.svg"), unsupported);
  const state = await (await api("state")).json();
  const { entries } = (await (await api("list", { id: state.root.id })).json()) as {
    entries: { name: string; id: string }[];
  };
  const id = (name: string) => entries.find((entry) => entry.name === name)?.id;
  expect(await (await api("read", { id: id("report.svg") })).json()).toEqual({
    mime: "image/svg+xml",
    binary: false,
    text: "",
    data: valid.toString("base64"),
    relativePath: "report.svg",
  });
  expect(await (await api("read", { id: id("legacy.svg") })).json()).toEqual({
    mime: "image/svg+xml",
    binary: true,
    text: "",
    data: "",
  });
});

it("selects and explicitly opens a large PDF without returning document bytes", async () => {
  const { root, api, opened } = await fixture();
  const file = path.join(root, "files", "資料 #%.PDF");
  await writeFile(file, Buffer.alloc(3 * 1024 * 1024));
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const row = list.entries.find((entry: { name: string }) => entry.name === "資料 #%.PDF");
  expect(row.externalKind).toBe("pdf");
  expect((await (await api("openEntry", { id: row.id })).json()).selected.externalKind).toBe("pdf");
  expect(await (await api("read", { id: row.id })).json()).toEqual({
    mime: "application/pdf",
    binary: true,
    text: "",
    data: "",
  });
  for (const expectedKind of [undefined, "html", "unknown", ""]) {
    expect((await api("external", { id: row.id, expectedKind })).status).toBe(400);
  }
  expect(opened).toEqual([]);
  expect((await api("external", { id: row.id, expectedKind: "pdf" })).status).toBe(200);
  expect(opened).toEqual([file]);
});

it("does not open a directory merely because its name has an HTML extension", async () => {
  const { root, api, opened } = await fixture();
  await mkdir(path.join(root, "files", "folder.html"));
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const folder = list.entries.find((entry: { name: string }) => entry.name === "folder.html");
  expect((await api("external", { id: folder.id })).status).toBe(400);
  expect(opened).toEqual([]);
});

it("rejects missing or incorrect API credentials before changing scope or invoking the opener", async () => {
  const { root, server, headers, api, opened } = await fixture();
  await writeFile(path.join(root, "files", "page.html"), "<h1>Public</h1>");
  const initial = await (await api("state")).json();
  const list = await (await api("list", { id: initial.root.id })).json();
  const html = list.entries.find((entry: { name: string }) => entry.name === "page.html");
  const withoutToken: Record<string, string> = { ...headers };
  delete withoutToken["X-EV-Session"];
  const withoutOrigin: Record<string, string> = { ...headers };
  delete withoutOrigin["Origin"];
  const incorrectToken =
    (headers["X-EV-Session"][0] === "0" ? "1" : "0") + headers["X-EV-Session"].slice(1);
  for (const attempted of [
    withoutToken,
    withoutOrigin,
    { ...headers, "X-EV-Session": incorrectToken },
    { ...headers, "Content-Type": "text/plain" },
    { ...headers, Origin: `${server.url}.invalid` },
    { ...headers, "Sec-Fetch-Site": "cross-site" },
  ]) {
    for (const op of ["parent", "external", "reveal", "edit"]) {
      const response = await fetch(server.url + "/api", {
        method: "POST",
        headers: attempted,
        body: JSON.stringify({ op, id: html.id }),
      });
      expect(response.status).toBe(403);
      await response.text();
    }
  }
  expect(await (await api("state")).json()).toEqual(initial);
  expect(opened).toEqual([]);
});

it("opens neither the document nor its image until an authorized POST requests the bytes", async () => {
  const { root, server, headers, api } = await fixture();
  const title = "表紙 1.png";
  const bytes = Buffer.from([0, 1, 2, 255]);
  const image = path.join(root, "files", title);
  const document = path.join(root, "files", "test.md");
  await writeFile(image, bytes);

  const state: unknown = await (await api("state")).json();
  if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture state");
  const listed = (await (await api("list", { id: state.root.id, phase: "plain" })).json()) as {
    entries: { name: string; id: string }[];
  };
  const entry = listed.entries.find(({ name }) => name === "test.md");
  if (!entry) throw new Error("Missing fixture document");
  const id = entry.id;
  const context = { root: state.root.displayPath, selected: id, diffMode: false };
  const reference = encodeURIComponent(title) + "?v=2#caption";
  const denied = new Headers(headers);
  denied.delete("X-EV-Session");
  const opened: string[] = [];
  fileOpen.afterOpen = async (file) => {
    if (file === document || file === image) opened.push(file);
  };
  try {
    const wrongMethod = await fetch(server.url + "/api", { headers });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("Allow")).toBe("POST");
    await wrongMethod.text();
    for (const body of [
      { op: "read", id, context },
      { op: "resource", id, context, reference },
    ]) {
      const response = await fetch(server.url + "/api", {
        method: "POST",
        headers: denied,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).toBe("このリクエストは拒否されました。");
    }
    expect(opened).toEqual([]);

    const read = await api("read", { id });
    const resource = await api("resource", { id, reference });
    for (const response of [read, resource]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
    expect(await read.json()).toEqual({
      mime: "text/markdown",
      binary: false,
      text: "# Local",
      data: "",
      relativePath: "test.md",
    });
    expect(await resource.json()).toEqual({ mime: "image/png", data: bytes.toString("base64") });
    expect(opened).toEqual([document, image]);
  } finally {
    fileOpen.afterOpen = undefined;
  }
});

it("rejects malformed and oversized API bodies without breaking subsequent authorized reads", async () => {
  const { server, headers, api } = await fixture();
  const initial = await (await api("state")).json();
  for (const body of [
    "{",
    "null",
    "[]",
    '"state"',
    JSON.stringify({ op: "state", extra: "x".repeat(16384) }),
  ]) {
    const response = await fetch(server.url + "/api", { method: "POST", headers, body });
    expect(response.status).toBe(400);
    await response.text();
  }
  expect(await (await api("state")).json()).toEqual(initial);
});

it("rejects malformed UTF-8 without confusing it with a real replacement character in a filename", async () => {
  const { root, server, headers, api } = await fixture();
  const name = "資料-\uFFFD.txt";
  const target = path.join(root, "files", name);
  await writeFile(target, "日本語");
  const request = JSON.stringify({ op: "state", target });
  const split = request.indexOf("\uFFFD");
  const malformed = Uint8Array.from([
    ...Buffer.from(request.slice(0, split)),
    0x80, // A lone continuation byte is not the encoded replacement character.
    ...Buffer.from(request.slice(split + 1)),
  ]);
  const response = await fetch(server.url + "/api", { method: "POST", headers, body: malformed });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "JSON形式が不正です。" });
  const valid = await api("state", { target });
  expect(valid.status).toBe(200);
  expect(await valid.json()).toMatchObject({ selected: { name } });
});

it("revalidates a listed HTML file before reading or opening after a symlink replacement", async () => {
  const { root, api, opened } = await fixture();
  const file = path.join(root, "files", "page.html");
  const secret = "private replacement content";
  await writeFile(file, "<h1>Initially public</h1>");
  await writeFile(path.join(root, "other", "page.html"), secret);
  const state = await (await api("state")).json();
  const list = await (await api("list", { id: state.root.id })).json();
  const entry = list.entries.find((item: { name: string }) => item.name === "page.html");
  await rm(file);
  await symlink(path.join(root, "other", "page.html"), file);
  for (const op of ["read", "external", "reveal", "edit"]) {
    const response = await api(op, { id: entry.id });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(secret);
  }
  expect(opened).toEqual([]);
});

it("serves each bundled asset with its MIME and exact bytes, including empty files", async () => {
  const cases = [
    ["app.js", "text/javascript"],
    ["chunk.mjs", "text/javascript"],
    ["style.css", "text/css"],
    ["module.wasm", "application/wasm"],
    ["icon.svg", "image/svg+xml"],
    ["empty.bin", "application/octet-stream"],
  ] as const;
  const bytes = Buffer.from([0, 128, 255]);
  const assets = new Map(
    cases.map(([name]) => ["/assets/" + name, name === "empty.bin" ? Buffer.alloc(0) : bytes]),
  );
  const server = await startServer({ loadedAssets: { index: "__EV_SESSION__", assets } });
  cleanup.push(() => server.close());
  for (const [name, mime] of cases) {
    const response = await fetch(server.url + "/assets/" + name);
    expect(response.status, name).toBe(200);
    expect(response.headers.get("content-type"), name).toBe(mime);
    expect(Buffer.from(await response.arrayBuffer()), name).toEqual(assets.get("/assets/" + name));
  }
  const missing = await fetch(server.url + "/assets/absent.bin");
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(await missing.text()).toBe("このリクエストは拒否されました。");
});

it("tells local clients which method each known route accepts without advertising missing routes", async () => {
  const server = await startServer({
    loadedAssets: {
      index: "__EV_SESSION__",
      assets: new Map([["/assets/view.js", Buffer.alloc(0)]]),
    },
  });
  cleanup.push(() => server.close());
  for (const [route, method, expected] of [
    ["/", "POST", "GET"],
    ["/assets/view.js", "POST", "GET"],
    ["/api", "GET", "POST"],
  ]) {
    const response = await fetch(server.url + route, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe(expected);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await response.text();
  }
  const missing = await fetch(server.url + "/absent", { method: "POST" });
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Allow")).toBeNull();
  await missing.text();
});

it("does not serve the retired renderer or asset and keeps the main page policy", async () => {
  const { server } = await fixture();
  for (const path of ["/renderer/mermaid", "/assets/mermaid.tiny.js"]) {
    const response = await fetch(server.url + path);
    expect(response.status).toBe(404);
    await response.text();
  }
  const main = await fetch(server.url);
  expect(main.headers.get("X-Frame-Options")).toBe("DENY");
  expect(main.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  expect(main.headers.get("Content-Security-Policy")).not.toContain("'nonce-");
  const api = await fetch(server.url + "/api", {
    method: "POST",
    headers: { Origin: "null", "Content-Type": "application/json" },
    body: '{"op":"state"}',
  });
  expect(api.status).toBe(403);
  await api.text();
});

it("keeps navigation, search, selection and diff preference isolated between interleaved tabs", async () => {
  const { root, newTab } = await fixture(false);
  const a = newTab(),
    b = newTab();
  const [first, second] = await Promise.all([
    a("state", { target: path.join(root, "files", "test.md"), diffMode: true }).then((r) =>
      r.json(),
    ),
    b("state", { target: path.join(root, "other", "secret") }).then((r) => r.json()),
  ]);
  expect(first).toMatchObject({ selected: { name: "test.md" }, diffMode: true });
  expect(second).toMatchObject({ selected: { name: "secret" }, diffMode: false });
  const [wrongRoot, rightRoot, renewed] = await Promise.all([
    b("read", { id: first.selected.id }),
    a("read", { id: first.selected.id }),
    b("refresh"),
  ]);
  expect(wrongRoot.status).toBe(400);
  expect(await rightRoot.json()).toMatchObject({ text: "# Local" });
  expect(await renewed.json()).toEqual(second);
  expect(await (await a("search", { query: "secret" })).json()).toMatchObject({ results: [] });
  expect(await (await b("search", { query: "secret" })).json()).toMatchObject({
    results: [{ displayPath: "secret" }],
  });
  await b("home");
  await b("search", { query: "test" });
  expect(await (await a("state")).json()).toEqual(first);
});

it("does not rebase a restored root through a replacement symlink and can recover via HOME", async () => {
  const { root, newTab } = await fixture(false);
  const a = newTab(),
    b = newTab();
  await Promise.all([
    a("state", { target: path.join(root, "files") }),
    b("state", { target: path.join(root, "files") }),
  ]);
  await rename(path.join(root, "files"), path.join(root, "moved"));
  await symlink(path.join(root, "other"), path.join(root, "files"));
  expect((await a("refresh")).status).toBe(400);
  expect((await b("search", { query: "secret" })).status).toBe(400);
  expect((await (await a("home")).json()).root.displayPath).toBe(root);
  await rm(path.join(root, "files"));
  expect((await b("search", { query: "secret" })).ok).toBe(false);
  await b("home");
  const matches = await (await b("search", { query: "secret" })).json();
  expect(matches.results).toHaveLength(1);
  const found = await (await b("openSearch", { id: matches.results[0].id })).json();
  expect(found.selected.name).toBe("secret");
});

it.each(["renamed", "replaced"] as const)(
  "keeps the current selection when the folder chosen as top is %s before its final check",
  async (change) => {
    const { root, newTab } = await fixture(false);
    const tab = newTab();
    const top = path.join(root, "files");
    const folder = path.join(top, "drafts");
    const moved = path.join(top, "archive");
    await mkdir(folder);
    await writeFile(path.join(folder, "notes.txt"), "Original folder contents");
    const active: unknown = await (
      await tab("state", { target: path.join(top, "test.md") })
    ).json();
    if (!isNavigationState(active) || !active.root || !active.selected)
      throw new Error("Missing current selection");
    const originalFolderId = (await mutationEntries(tab, active.root.id)).get("drafts");
    if (!originalFolderId) throw new Error("Missing folder");

    try {
      // Rename the real directory after its path was resolved, before the final stat.
      fileStat.beforeStat = async (target) => {
        if (target !== folder) return;
        fileStat.beforeStat = undefined;
        await rename(folder, moved);
        if (change === "replaced") await writeFile(folder, "Move notice, not the requested folder");
      };
      const stale = await tab("top", { id: originalFolderId });
      expect(stale.status).toBe(400);
      expect(await stale.json()).toEqual({
        error: "フォルダが変わりました。ページを再読み込みしてください。",
      });
    } finally {
      fileStat.beforeStat = undefined;
    }
    expect(await (await tab("refresh")).json()).toEqual(active);
    expect(await (await tab("read", { id: active.selected.id })).json()).toMatchObject({
      text: "# Local",
    });
    const archive = (await mutationEntries(tab, active.root.id)).get("archive");
    if (!archive) throw new Error("Missing moved folder");
    const reopened = await tab("top", { id: archive });
    expect(reopened.status).toBe(200);
    const newState: unknown = await reopened.json();
    if (!isNavigationState(newState) || !newState.root) throw new Error("Missing new top");
    expect(newState).toMatchObject({ root: { displayPath: moved }, selected: null });
    const notes = (await mutationEntries(tab, newState.root.id)).get("notes.txt");
    expect(await (await tab("read", { id: notes })).json()).toMatchObject({
      text: "Original folder contents",
      relativePath: "notes.txt",
    });
  },
);

it("does not open a notice file when the parent being opened was moved", async () => {
  const { root, newTab } = await fixture(false);
  const tab = newTab();
  const parent = path.join(root, "files");
  const child = path.join(parent, "docs");
  const archive = path.join(root, "archive");
  await mkdir(child);
  await writeFile(path.join(child, "notes.txt"), "Original document");
  const active: unknown = await (
    await tab("state", { target: path.join(child, "notes.txt") })
  ).json();
  if (!isNavigationState(active) || !active.selected) throw new Error("Missing selected document");

  try {
    fileStat.beforeStat = async (target) => {
      if (target !== parent) return;
      fileStat.beforeStat = undefined;
      await rename(parent, archive);
      await writeFile(parent, "Notes moved into archive");
    };
    const stale = await tab("parent");
    expect(stale.status).toBe(400);
    expect(await stale.json()).toEqual({
      error: "フォルダが変わりました。ページを再読み込みしてください。",
    });
  } finally {
    fileStat.beforeStat = undefined;
  }

  await rename(parent, path.join(root, "move-notice.txt"));
  await rename(archive, parent);
  expect(await (await tab("refresh")).json()).toEqual(active);
  expect(await (await tab("read", { id: active.selected.id })).json()).toMatchObject({
    text: "Original document",
  });
  const recovered = await tab("parent");
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({ root: { displayPath: parent }, selected: null });
});

it("keeps a tab's selection while its root is temporarily absent and reads current bytes when it returns", async () => {
  const { root, newTab } = await fixture(false);
  const tab = newTab();
  const unaffected = newTab();
  const folder = path.join(root, "files");
  const moved = path.join(root, "temporarily-moved");
  const active: unknown = await (
    await tab("state", { target: path.join(folder, "test.md"), diffMode: true })
  ).json();
  const neighbor: unknown = await (
    await unaffected("state", { target: path.join(root, "other", "secret") })
  ).json();
  if (!isNavigationState(active) || !active.root || !active.selected)
    throw new Error("Missing selected launch file");
  if (!isNavigationState(neighbor) || !neighbor.selected)
    throw new Error("Missing other tab selection");
  const id = active.selected.id;
  expect(await (await tab("read", { id })).json()).toMatchObject({ text: "# Local" });

  await rename(folder, moved);
  await writeFile(path.join(moved, "test.md"), "# Updated while away");
  for (const response of [await tab("refresh"), await tab("read", { id })]) {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "表示中のフォルダが変わりました。ターミナルから miru <path> で開き直してください。",
    });
  }
  expect(await (await unaffected("refresh")).json()).toEqual(neighbor);
  expect(await (await unaffected("read", { id: neighbor.selected.id })).json()).toMatchObject({
    text: "secret",
  });
  expect(await readdir(moved)).toEqual(["test.md"]);
  expect(await readFile(path.join(moved, "test.md"), "utf8")).toBe("# Updated while away");
  await expect(readFile(path.join(root, ".miru", "settings.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  await rename(moved, folder);
  const recovered = await tab("refresh");
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toEqual(active);
  expect(await (await tab("read", { id })).json()).toMatchObject({
    text: "# Updated while away",
    relativePath: "test.md",
  });
});

it.skipIf(process.platform !== "linux")(
  "does not publish the old listing at the path of a folder that replaced it while it was open",
  async () => {
    const { root, api, newTab } = await fixture();
    const top = path.join(root, "files");
    const current = path.join(top, "Release");
    const archive = path.join(top, "backup");
    const incoming = path.join(top, "incoming");
    const other = path.join(top, "release");
    const sharedName = "plan.txt";
    await Promise.all([mkdir(current), mkdir(incoming), mkdir(other)]);
    await Promise.all([
      writeFile(path.join(current, "old-only.txt"), "Old only"),
      writeFile(path.join(current, sharedName), "Old at the same name"),
      writeFile(path.join(incoming, "new-only.txt"), "New only"),
      writeFile(path.join(incoming, sharedName), "New at the same name"),
      writeFile(path.join(other, sharedName), "Independent case-sensitive sibling"),
    ]);
    const state: unknown = await (await api("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing root");
    const entries = await mutationEntries(api, state.root.id);
    const currentId = entries.get("Release");
    const otherId = entries.get("release");
    if (!currentId || !otherId) throw new Error("Missing case-sensitive fixture folders");
    const peer = newTab();
    const neighbor: unknown = await (
      await peer("state", { target: path.join(other, sharedName) })
    ).json();
    if (!isNavigationState(neighbor) || !neighbor.selected) throw new Error("Missing peer file");
    try {
      directoryOpen.afterOpen = async (target) => {
        if (target !== current) return;
        directoryOpen.afterOpen = undefined;
        await rename(current, archive);
        await rename(incoming, current);
      };
      const listing = () => api("list-batch", { ids: [currentId, otherId], phase: "plain" });
      const response = await listing();
      expect(response.status).toBe(200);
      const batch: unknown = await response.json();
      expect(batch).toMatchObject({
        git: "pending",
        folders: {
          [currentId]: { error: "フォルダが変わりました。ページを再読み込みしてください。" },
          [otherId]: { entries: [{ name: sharedName, path: path.join(other, sharedName) }] },
        },
      });
      expect(batch).not.toHaveProperty(["folders", currentId, "entries"]);
      expect(await (await peer("refresh")).json()).toEqual(neighbor);
      expect(await (await peer("read", { id: neighbor.selected.id })).json()).toMatchObject({
        text: "Independent case-sensitive sibling",
      });

      const retry = await mutationEntries(api, currentId);
      expect([...retry.keys()]).toEqual(["new-only.txt", sharedName]);
      expect(await (await api("read", { id: retry.get(sharedName) })).json()).toMatchObject({
        text: "New at the same name",
        relativePath: "Release/plan.txt",
      });
      expect(await readFile(path.join(archive, "old-only.txt"), "utf8")).toBe("Old only");
    } finally {
      directoryOpen.afterOpen = undefined;
    }
  },
);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "returns a folder-specific error without losing empty and readable folders, then retries when the directory becomes readable",
  async () => {
    const { root, api, newTab } = await fixture();
    const topDirectory = path.join(root, "files");
    const restricted = path.join(topDirectory, "restricted");
    const available = path.join(topDirectory, "available");
    const empty = path.join(topDirectory, "empty");
    await Promise.all([mkdir(restricted), mkdir(available), mkdir(empty)]);
    await Promise.all([
      writeFile(path.join(restricted, "retry.md"), "# Retry"),
      writeFile(path.join(available, "visible.md"), "# Visible"),
    ]);

    const state: unknown = await (await api("state")).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Missing root");
    const listed = await mutationEntries(api, state.root.id);
    const restrictedId = listed.get("restricted");
    const availableId = listed.get("available");
    const emptyId = listed.get("empty");
    if (!restrictedId || !availableId || !emptyId) throw new Error("Missing fixture folders");

    const other = newTab();
    const selection: unknown = await (
      await other("state", { target: path.join(available, "visible.md") })
    ).json();
    if (!isNavigationState(selection) || !selection.selected)
      throw new Error("Missing peer tab file");
    const visibleId = selection.selected.id;
    const batch = () =>
      api("list-batch", { ids: [restrictedId, emptyId, availableId], phase: "plain" });
    await chmod(restricted, 0);
    try {
      const [listed, peerRead] = await Promise.all([batch(), other("read", { id: visibleId })]);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({
        git: "pending",
        folders: {
          [restrictedId]: { error: "フォルダを読み込めません。アクセス権を確認してください。" },
          [emptyId]: { entries: [] },
          [availableId]: { entries: [{ name: "visible.md" }] },
        },
      });
      expect(peerRead.status).toBe(200);
      expect(await peerRead.json()).toMatchObject({ text: "# Visible" });
      expect(await (await other("refresh")).json()).toEqual(selection);

      // An explicit retry needs read and traversal permission, not write permission.
      await chmod(restricted, 0o500);
      const retried = await batch();
      expect(retried.status).toBe(200);
      expect(await retried.json()).toMatchObject({
        git: "pending",
        folders: {
          [restrictedId]: { entries: [{ name: "retry.md" }] },
          [emptyId]: { entries: [] },
          [availableId]: { entries: [{ name: "visible.md" }] },
        },
      });
      expect(await readFile(path.join(restricted, "retry.md"), "utf8")).toBe("# Retry");
      expect(await readdir(restricted)).toEqual(["retry.md"]);
    } finally {
      await chmod(restricted, 0o700);
    }
  },
);

it("reveals regular files and opens directories only within the current scope", async () => {
  const { root, api, opened, revealed, foldersOpened } = await fixture();
  const folder = path.join(root, "files");
  await mkdir(path.join(folder, "directory"));
  await symlink(path.join(root, "other"), path.join(folder, "escaped-folder"), "dir");
  await symlink(path.join(root, "other", "secret"), path.join(folder, "escape"));
  const state = await (await api("state")).json();
  const { entries } = await (await api("list", { id: state.root.id })).json();
  const id = (name: string) => entries.find((item: { name: string }) => item.name === name).id;
  expect((await api("reveal", { id: id("directory") })).status).toBe(400);
  expect((await api("reveal", { id: id("escape") })).status).toBe(400);
  expect(await (await api("reveal", { id: id("test.md") })).json()).toEqual({ ok: true });
  expect((await api("open-folder", { id: id("test.md") })).status).toBe(400);
  await rm(path.join(folder, "test.md"));
  expect((await api("reveal", { id: id("test.md") })).status).toBe(400);
  expect(await (await api("open-folder", { id: id("directory") })).json()).toEqual({ ok: true });
  expect(await (await api("open-folder", { id: state.root.id })).json()).toEqual({ ok: true });
  expect((await api("open-folder", { id: id("escape") })).status).toBe(400);
  expect((await api("open-folder", { id: id("escaped-folder") })).status).toBe(400);
  await rm(path.join(folder, "directory"), { recursive: true });
  expect((await api("open-folder", { id: id("directory") })).status).toBe(400);
  expect(foldersOpened).toEqual([path.join(folder, "directory"), folder]);
  expect(revealed).toEqual([path.join(folder, "test.md")]);
  expect(opened).toEqual([]);
  expect((await (await api("state")).json()).selected).toBeNull();
});

it("offers a foreground line range once to an authenticated initial view of the original file", async () => {
  const { root } = await fixture(false);
  const target = path.join(root, "files", "test.md");
  await writeFile(target, "最初\r\n最後");
  const server = await startServer({
    target,
    location: { from: 1, to: 2 },
    home: root,
    webRoot: path.join(root, "web"),
  });
  cleanup.push(() => server.close());
  const html = await (await fetch(server.url)).text();
  const token = html.match(/content="([a-f0-9]+)"/u)![1];
  const headers = { Origin: server.url, "X-EV-Session": token, "Content-Type": "application/json" };
  const wrongSession = await fetch(server.url + "/api", {
    method: "POST",
    headers: { ...headers, "X-EV-Session": "0".repeat(64) },
    body: JSON.stringify({ op: "state" }),
  });
  expect(wrongSession.status).toBe(403);
  await wrongSession.text();

  const other = tabClient(server.url, headers);
  const elsewhere = await (
    await other("state", { target: path.join(root, "other", "secret") })
  ).json();
  expect(elsewhere.selected.name).toBe("secret");
  expect(elsewhere).not.toHaveProperty("location");
  expect(await (await other("state")).json()).not.toHaveProperty("location");

  const clients = [tabClient(server.url, headers), tabClient(server.url, headers)];
  const initial = await Promise.all(clients.map(async (client) => (await client("state")).json()));
  expect(initial.filter((result) => result.location !== undefined)).toHaveLength(1);
  expect(initial.find((result) => result.location !== undefined)).toMatchObject({
    location: { from: 1, to: 2 },
    selected: { name: "test.md", id: initial[0].selected.id },
    diffMode: false,
  });
  for (const client of clients) {
    expect(await (await client("state")).json()).not.toHaveProperty("location");
    expect(await (await client("refresh")).json()).not.toHaveProperty("location");
  }
  expect(await (await tabClient(server.url, headers)("state")).json()).not.toHaveProperty(
    "location",
  );
});

it("serves a public resident shell, exchanges a one-use launch grant and restores an old tab on the same port after restart", async () => {
  const { root } = await fixture(false);
  const secret = randomBytes(32).toString("hex"),
    grant = randomBytes(32).toString("hex"),
    locationGrant = randomBytes(32).toString("hex");
  const target = path.join(root, "files", "test.md");
  const grants = new Map([
    [grant, { target, diff: true }],
    [locationGrant, { target, diff: false, location: { from: 1, to: 2 } }],
  ]);
  const options = {
    authToken: secret,
    home: root,
    webRoot: path.join(root, "web"),
    redeemGrant(value: string) {
      const result = grants.get(value);
      grants.delete(value);
      return result;
    },
  };
  let service = await startServer(options);
  cleanup.push(() => service.close());
  const url = service.url;
  expect(new URL(url).hostname).toBe("127.0.0.1");
  // Restore browser state on the same URL, not a pooled socket from the old process.
  const headers = {
    Origin: url,
    "X-EV-Session": grant,
    "Content-Type": "application/json",
    Connection: "close",
  };
  const post = (body: Record<string, unknown>, extra: Record<string, string> = {}) =>
    fetch(url + "/api", {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  const shell = await (await fetch(url, { headers: { Connection: "close" } })).text();
  expect(shell).toContain('name="ev-session" content=""');
  for (const privateData of [grant, locationGrant, secret, target, root])
    expect(shell).not.toContain(privateData);
  expect((await post({ op: "state" })).status).toBe(403);
  for (const extra of [
    { Origin: "null" },
    { Origin: url.replace("127.0.0.1", "localhost") },
    { "Sec-Fetch-Site": "cross-site" },
    { "Content-Type": "text/plain" },
  ] as Record<string, string>[])
    expect((await post({ op: "connect" }, extra)).status).toBe(403);
  const exchanges = await Promise.all([post({ op: "connect" }), post({ op: "connect" })]);
  expect(exchanges.map((r) => r.status).sort()).toEqual([200, 403]);
  const accepted = exchanges.find((r) => r.ok)!;
  expect(accepted.headers.get("Cache-Control")).toBe("no-store");
  const launch = await accepted.json();
  expect(launch).toMatchObject({
    target,
    diff: true,
    token: expect.stringMatching(/^[a-f0-9]{64}$/u),
  });
  expect(launch).not.toHaveProperty("location");
  const locationHeaders = { "X-EV-Session": locationGrant };
  const locationLaunch = await post({ op: "connect" }, locationHeaders);
  expect(locationLaunch.status).toBe(200);
  expect(await locationLaunch.json()).toMatchObject({
    target,
    diff: false,
    location: { from: 1, to: 2 },
  });
  expect((await post({ op: "connect" }, locationHeaders)).status).toBe(403);
  expect(launch.token).not.toBe(secret);
  expect(shell).not.toContain(launch.token);
  const auth = { ...headers, "X-EV-Session": launch.token };
  expect((await post({ op: "state" }, { "X-EV-Session": secret })).status).toBe(403);
  const tab = tabClient(url, auth);
  const initial = await (
    await tab("state", { target: launch.target, diffMode: launch.diff })
  ).json();
  await service.close();
  service = await startServer({ ...options, port: Number(new URL(url).port) });
  expect(service.url).toBe(url);
  expect(await (await tab("state")).json()).toEqual(initial);
  expect((await (await tab("read", { id: initial.selected.id })).json()).text).toBe("# Local");
  expect((await post({ op: "connect" })).status).toBe(403);
});

it("hands the selected regular text to the editor only on edit, without modifying it or changing selection", async () => {
  const { root, api, opened, revealed, edited } = await fixture();
  const name = "someone's 日本語 % # ;.cmd";
  const file = path.join(root, "files", name);
  const original = "echo テスト\r\n";
  await writeFile(file, original);
  const before = await (await api("state")).json();
  const { entries } = await (await api("list", { id: before.root.id })).json();
  const id = entries.find((entry: { name: string }) => entry.name === name).id;
  expect(edited).toEqual([]);
  expect(
    await (
      await api("edit", { id, target: path.join(root, "other", "secret"), editor: "cmd.exe" })
    ).json(),
  ).toEqual({ ok: true });
  expect(edited).toEqual([file]);
  expect(opened).toEqual([]);
  expect(revealed).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(original);
  expect(await (await api("state")).json()).toEqual(before);
});

it("rejects editor calls for directory, missing, escaping, binary and oversized targets", async () => {
  const { root, api, edited } = await fixture();
  const top = path.join(root, "files");
  await mkdir(path.join(top, "directory"));
  await writeFile(path.join(top, "nul.bin"), Buffer.from([65, 0, 98]));
  await writeFile(path.join(top, "malformed.txt"), Buffer.from([0xff, 0xfe]));
  await writeFile(path.join(top, "control.txt"), Buffer.from([65, 27, 74]));
  await writeFile(path.join(top, "fake.pdf"), "%PDF-1.4 printable text");
  await writeFile(path.join(top, "big.txt"), "x".repeat(2 * 1024 * 1024 + 1));
  await writeFile(path.join(top, "moved"), "will be deleted");
  await symlink(path.join(root, "other", "secret"), path.join(top, "escape"));
  const state = await (await api("state")).json();
  const { entries } = await (await api("list", { id: state.root.id })).json();
  await rm(path.join(top, "moved"));
  for (const name of [
    "directory",
    "nul.bin",
    "malformed.txt",
    "control.txt",
    "fake.pdf",
    "big.txt",
    "moved",
    "escape",
  ]) {
    const result = await api("edit", {
      id: entries.find((entry: { name: string }) => entry.name === name).id,
    });
    expect(result.status, name).toBe(400);
    expect(await result.json(), name).toHaveProperty("error");
  }
  expect((await api("edit", { id: path.join(root, "other", "secret") })).status).toBe(400);
  expect(edited).toEqual([]);
});

async function mutationEntries(api: ReturnType<typeof tabClient>, id: string) {
  const response = await api("list", { id, phase: "plain" });
  expect(response.status).toBe(200);
  const { entries } = (await response.json()) as { entries: { id: string; name: string }[] };
  return new Map(entries.map((entry) => [entry.name, entry.id]));
}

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
    expect((await second("openEntry", { id: retained })).status).toBe(200);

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
