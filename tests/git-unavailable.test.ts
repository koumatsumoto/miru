import { expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../src/server/server";
import type { ViewerInput, ViewerOperation, ViewerOutput } from "../src/shared/viewer-api";

const gitProbe = vi.hoisted(() => ({
  mode: "missing" as "missing" | "outside" | "statusError",
  root: "",
  ambientGitMarkers: new Set<string>(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (
      command: string,
      args: string[],
      _options: unknown,
      callback: (error: (Error & { code: string | number }) | null, stdout: Buffer) => void,
    ) => {
      if (command !== "git") throw new Error("Unexpected subprocess in Git fallback test");
      queueMicrotask(() => {
        const fail = (message: string, code: string | number) =>
          callback(Object.assign(new Error(message), { code }), Buffer.alloc(0));
        if (gitProbe.mode === "missing") fail("spawn git ENOENT", "ENOENT");
        else if (gitProbe.mode === "outside") fail("fatal: not a git repository", 128);
        else if (args.includes("--show-toplevel")) callback(null, Buffer.from(gitProbe.root + "\n"));
        else if (args.includes("--get-regexp")) fail("no filter configuration", 1);
        else fail("failed to read repository status", 128);
      });
      return {};
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (target: string) => {
      if (gitProbe.ambientGitMarkers.has(target))
        throw Object.assign(new Error("No Git metadata outside this fixture"), { code: "ENOENT" });
      return actual.lstat(target);
    },
  };
});

it("explains a missing Git executable without blocking files or treating the worktree as an ordinary search folder", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-unavailable-")));
  const checkout = path.join(home, "worktree");
  const ordinary = path.join(home, "notes");
  const nested = path.join(checkout, "notes");
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await mkdir(nested, { recursive: true });
    await mkdir(ordinary);
    // Host temp directories can reside in a worktree. Keep their Git metadata
    // out of the fixture without mocking files or metadata inside it.
    let ancestor = home;
    while (ancestor !== path.dirname(ancestor)) {
      ancestor = path.dirname(ancestor);
      gitProbe.ambientGitMarkers.add(path.join(ancestor, ".git"));
    }
    // The subprocess double applies only to Miru's asynchronous Git calls.
    execFileSync("git", ["-C", checkout, "init", "-q"], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
    });
    await writeFile(path.join(checkout, ".gitignore"), "*.tmp\n");
    await writeFile(path.join(checkout, "ignored.tmp"), "meeting note");
    await writeFile(path.join(checkout, "guide.txt"), "meeting note");
    await writeFile(path.join(ordinary, "daily.txt"), "meeting note");
    await writeFile(path.join(nested, "daily.txt"), "meeting note");
    gitProbe.mode = "missing";
    gitProbe.root = checkout;
    server = await startServer({
      home,
      target: checkout,
      loadedAssets: {
        index: '<meta name="ev-session" content="__EV_SESSION__">',
        assets: new Map(),
      },
    });
    const origin = server.url;
    const html = await (await fetch(origin)).text();
    const token = /content="([a-f0-9]{64})"/u.exec(html)?.[1] ?? "";
    if (!token) throw new Error("Foreground session missing");
    async function api<K extends ViewerOperation>(
      op: K,
      body: ViewerInput<NoInfer<K>>,
      root = checkout,
    ): Promise<ViewerOutput<K>> {
      const response = await fetch(origin + "/api", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", "X-EV-Session": token },
        body: JSON.stringify({ context: { root, selected: null, diffMode: false }, op, ...body }),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as ViewerOutput<K>;
    }
    async function folderId(root = checkout) {
      const id = (await api("state", {}, root)).root?.id;
      if (!id) throw new Error("Folder state missing");
      return id;
    }
    const id = await folderId();
    const plain = await api("list", {
      id,
      phase: "plain",
      excludeGit: true,
      excludeIgnored: false,
      changedOnly: false,
    });
    const file = plain.entries.find((entry) => entry.name === "guide.txt");
    if (!file) throw new Error("Plain folder listing omitted the file");
    expect(await api("read", { id: file.id })).toMatchObject({ text: "meeting note" });
    expect((await api("search", { query: "guide" })).results).toMatchObject([{ name: "guide.txt" }]);

    const metadata = await api("tree-git", { ids: [id], excludeGit: true });
    const message = metadata.gitMessage;
    expect(metadata.git).toBe("error");
    expect(message).toContain("Gitコマンドが見つかりません");
    expect(message).toContain("通常のファイル閲覧は利用できます");
    expect((await api("diff", { id: file.id, stage: "unstaged" })).message).toBe(message);
    const filters = { excludeGit: true, excludeIgnored: true, changedOnly: true };
    const fallback = await api("list", { id, ...filters });
    expect(fallback.entries).toEqual(plain.entries);
    expect(fallback.filters).toEqual({
      applied: { ...filters, excludeIgnored: false, changedOnly: false },
      unavailable: { excludeIgnored: message, changedOnly: message },
    });
    expect((await api("tree-search", { ...filters, query: "guide" })).entries).toMatchObject([
      { displayPath: "guide.txt" },
    ]);
    const partial = { results: [], truncated: true };
    expect(await api("content-search", { query: "meeting note" })).toEqual(partial);
    expect(await api("content-search", { query: "meeting note" }, nested)).toEqual(partial);
    const outside = await api("content-search", { query: "meeting note" }, ordinary);
    expect(outside.truncated).toBe(false);
    expect(outside.results).toMatchObject([{ displayPath: "daily.txt", line: 1 }]);

    gitProbe.mode = "outside";
    const ordinaryId = await folderId(ordinary);
    const notRepository = await api("tree-git", { ids: [ordinaryId], excludeGit: true }, ordinary);
    expect(notRepository.git).toBe("unavailable");
    expect(notRepository.gitMessage).toBeUndefined();

    gitProbe.mode = "statusError";
    const brokenStatus = await api("tree-git", { ids: [id], excludeGit: true });
    expect(brokenStatus.git).toBe("error");
    expect(brokenStatus.gitMessage).toBe("Git状態を取得できません。ファイル閲覧は利用できます。");
    expect(brokenStatus.filters.unavailable.excludeIgnored).toBeUndefined();
  } finally {
    await server?.close();
    gitProbe.ambientGitMarkers.clear();
    await rm(home, { recursive: true, force: true });
  }
});
