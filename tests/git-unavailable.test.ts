import { expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { repositoryState } from "../src/server/git/worktree";
import { searchWorktreePaths } from "../src/server/search/git-inventory";
import { checkoutEnvironment } from "../src/server/git-environment";
import { parseTreeQuery, searchTree } from "../src/server/tree/filter";
import { Workspace } from "../src/server/workspace";
import { startServer } from "../src/server/server";
import { createViewerOperation } from "../src/server/viewer-operations";
import type { ViewerInput, ViewerOperation, ViewerOutput } from "../src/shared/viewer-api";

type GitFinish = (
  error: (Error & { code: string | number | null }) | null,
  stdout: Buffer,
  stderr?: Buffer,
) => void;

const gitProbe = vi.hoisted(() => ({
  mode: "missing" as "missing" | "outside" | "statusError",
  root: "",
  ambientGitMarkers: new Set<string>(),
  inspectCommand: undefined as
    | ((args: readonly string[], signal: AbortSignal | undefined, finish: GitFinish) => void)
    | undefined,
  delayStatus: undefined as
    | ((signal: AbortSignal | undefined, finish: GitFinish) => void)
    | undefined,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (
      command: string,
      args: string[],
      options: { signal?: AbortSignal },
      callback: GitFinish,
    ) => {
      if (command !== "git") throw new Error("Unexpected subprocess in Git lifecycle test");
      if (gitProbe.inspectCommand) {
        gitProbe.inspectCommand(args, options.signal, callback);
        return {};
      }
      if (args.includes("status") && gitProbe.delayStatus) {
        gitProbe.delayStatus(options.signal, callback);
        return {};
      }
      queueMicrotask(() => {
        const fail = (message: string, code: string | number) =>
          callback(
            Object.assign(new Error(message), { code }),
            Buffer.alloc(0),
            Buffer.from(message + "\n"),
          );
        if (gitProbe.mode === "missing") fail("spawn git ENOENT", "ENOENT");
        else if (gitProbe.mode === "outside") fail("fatal: not a git repository", 128);
        else if (args.includes("--show-toplevel"))
          callback(null, Buffer.from(gitProbe.root + "\n"));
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
      env: {
        ...checkoutEnvironment(),
        GIT_CONFIG_COUNT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: os.devNull,
      },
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
    function request<K extends ViewerOperation>(
      op: K,
      body: ViewerInput<NoInfer<K>>,
      root = checkout,
    ) {
      return fetch(origin + "/api", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", "X-EV-Session": token },
        body: JSON.stringify({ context: { root, selected: null, diffMode: false }, op, ...body }),
      });
    }
    async function api<K extends ViewerOperation>(
      op: K,
      body: ViewerInput<NoInfer<K>>,
      root = checkout,
    ): Promise<ViewerOutput<K>> {
      const response = await request(op, body, root);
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
    expect((await api("search", { query: "guide" })).results).toMatchObject([
      { name: "guide.txt" },
    ]);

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
    for (const root of [checkout, nested]) {
      const blocked = await request("content-search", { query: "meeting note" }, root);
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toEqual({ error: message });
    }
    const outside = await api("content-search", { query: "meeting note" }, ordinary);
    expect(outside.truncated).toBe(false);
    expect(outside.results).toMatchObject([{ displayPath: "daily.txt", line: 1 }]);

    // An unreadable nested Git inventory must not discard ordinary sibling hits.
    const mixed = await api("content-search", { query: "meeting note" }, home);
    expect(mixed.truncated).toBe(true);
    expect(mixed.results).toMatchObject([{ displayPath: "notes/daily.txt", line: 1 }]);

    const ordinaryId = await folderId(ordinary);
    for (const mode of ["missing", "outside"] as const) {
      gitProbe.mode = mode;
      const notRepository = await api(
        "tree-git",
        { ids: [ordinaryId], excludeGit: true },
        ordinary,
      );
      expect(notRepository.git).toBe("unavailable");
      expect(notRepository.gitMessage).toBeUndefined();
    }

    gitProbe.mode = "statusError";
    // Other Git inventory faults remain ordinary partial results, not a missing executable.
    expect(await api("content-search", { query: "meeting note" })).toEqual({
      results: [],
      truncated: true,
    });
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

it.each([
  { reason: "a timed-out discovery", code: null, stderr: "", killed: true },
  {
    reason: "an unexpected Git failure",
    code: 128,
    stderr: "fatal: could not read repository configuration\n",
    killed: false,
  },
])(
  "keeps $reason distinct from a folder outside a Git worktree",
  async ({ code, stderr, killed }) => {
    gitProbe.inspectCommand = (args, _signal, finish) => {
      expect(args).toContain("--show-toplevel");
      finish(
        Object.assign(new Error("Git discovery failed"), { code, killed }),
        Buffer.alloc(0),
        Buffer.from(stderr),
      );
    };
    try {
      await expect(repositoryState(os.tmpdir())).resolves.toEqual({
        repo: null,
        changes: [],
        gitMessage: "Git状態を取得できません。ファイル閲覧は利用できます。",
      });
    } finally {
      gitProbe.inspectCommand = undefined;
    }
  },
);

it.each([
  { scenario: "ordinary status", full: " M notes.txt\0", retry: undefined, comparison: true },
  { scenario: "oversized status", full: null, retry: " M notes.txt\0", comparison: true },
  { scenario: "ambiguous addition", full: null, retry: "A  notes.txt\0", comparison: false },
  {
    scenario: "warning before overflow",
    full: null,
    retry: undefined,
    comparison: false,
    warning: true,
  },
  {
    scenario: "warning during retry",
    full: null,
    retry: " M notes.txt\0",
    comparison: false,
    warning: true,
  },
])(
  "preserves the Git comparison contract for $scenario",
  async ({ full, retry, comparison, warning }) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-checkout-status-")));
    const name = "notes.txt";
    const file = path.join(root, name);
    const requested: string[] = [];
    gitProbe.inspectCommand = (args, _signal, finish) => {
      const ok = (result: string, warn = false) =>
        finish(null, Buffer.from(result), Buffer.from(warn ? "ordinary filesystem warning" : ""));
      if (args.includes("--show-toplevel")) return ok(root + "\n");
      if (args.includes("--get-regexp"))
        return finish(Object.assign(new Error(), { code: 1 }), Buffer.alloc(0));
      if (args.includes("status")) {
        const scope = args.at(-1) ?? "";
        requested.push(scope);
        if (scope === "." && full !== null) return ok(full);
        if (scope === name && retry !== undefined) return ok(retry, warning);
        expect(scope).toBe(".");
        return finish(
          Object.assign(new Error(), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }),
          Buffer.alloc(2 * 1024 * 1024),
          Buffer.from(warning && !retry ? "ordinary filesystem warning" : ""),
        );
      }
      if (args.includes("ls-files")) return ok(`100644 ${"1".repeat(40)} 0\t${name}\0`);
      expect(args).toContain("cat-file");
      ok("original text\n");
    };
    try {
      await writeFile(file, "updated text\n");
      const operation = createViewerOperation({ home: root, target: file }, Buffer.alloc(32, 3));
      const state = await operation({ op: "state" });
      if (!("root" in state) || !state.selected) throw new Error("Expected the selected fixture");
      const { id } = state.selected;
      const context = { root, selected: id, diffMode: true };
      const stages = await operation({ op: "diff-stages", context, id });
      const diff = await operation({ op: "diff", context, id, stage: "unstaged" });
      if (comparison) {
        expect(stages).toEqual({ stages: ["unstaged"] });
        expect(diff).toEqual({ before: "original text\n", after: "updated text\n", binary: false });
      } else {
        const message = "Git状態を取得できません。ファイル閲覧は利用できます。";
        expect(stages).toEqual({ stages: [], message });
        expect(diff).toEqual({ before: "", after: "", binary: false, message });
      }
      expect(requested).toEqual(retry ? [".", name, ".", name] : [".", "."]);
    } finally {
      gitProbe.inspectCommand = undefined;
      await rm(root, { recursive: true, force: true });
    }
  },
);

// These cases inspect the complete inventory. Normal searches only consume its needed prefix.
async function materializeInventory(signal: AbortSignal) {
  const inventory = await searchWorktreePaths(os.tmpdir(), signal);
  return inventory && { ...inventory, paths: [...inventory.paths] };
}

it.each(["unsupported", "different option", "cancelled"] as const)(
  "retries only when this Git lacks sparse inventory support: %s",
  async (scenario) => {
    const controller = new AbortController();
    const sparseAttempts: boolean[] = [];
    gitProbe.inspectCommand = (args, signal, finish) => {
      if (args.includes("rev-parse")) return finish(null, Buffer.from("true\n"));
      expect(args).toContain("ls-files");
      expect(signal).toBe(controller.signal);
      sparseAttempts.push(args.includes("--sparse"));
      if (!args.includes("--sparse")) return finish(null, Buffer.from("dir/report.txt\0"));
      if (scenario === "cancelled") controller.abort();
      const flag = scenario === "different option" ? "different" : "sparse";
      const message = "error: unknown option `" + flag + "'";
      finish(Object.assign(new Error(message), { code: 129 }), Buffer.from("partial"));
    };
    try {
      const result = materializeInventory(controller.signal);
      if (scenario === "unsupported") {
        await expect(result).resolves.toEqual({ paths: ["dir/report.txt"], incomplete: false });
        expect(sparseAttempts).toEqual([true, false]);
      } else {
        await expect(result).rejects.toMatchObject({ code: 129 });
        expect(sparseAttempts).toEqual([true]);
      }
    } finally {
      gitProbe.inspectCommand = undefined;
    }
  },
);

it("stops the old Git diff when its view is replaced by an ordinary file read", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-cancel-")));
  const cancel = new AbortController();
  let started = false;
  let canceled = false;
  let release: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  gitProbe.root = root;
  gitProbe.mode = "statusError";
  gitProbe.delayStatus = (signal, finish) => {
    started = true;
    let finished = false;
    const complete: GitFinish = (error, stdout) => {
      if (finished) return;
      finished = true;
      finish(error, stdout);
    };
    release = () => complete(null, Buffer.alloc(0));
    signal?.addEventListener(
      "abort",
      () => {
        canceled = true;
        complete(
          Object.assign(new Error("View was replaced"), { code: "ABORT_ERR" }),
          Buffer.alloc(0),
        );
      },
      { once: true },
    );
  };
  try {
    await writeFile(path.join(root, "previous.txt"), "old view");
    await writeFile(path.join(root, "next.txt"), "next view");
    server = await startServer({
      home: root,
      loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
    });
    const origin = server.url;
    const token = await (await fetch(origin)).text();
    const headers = { Origin: origin, "Content-Type": "application/json", "X-EV-Session": token };
    const api = (op: string, body: Record<string, unknown>, signal?: AbortSignal) =>
      fetch(origin + "/api", {
        method: "POST",
        headers,
        body: JSON.stringify({ op, ...body }),
        ...(signal ? { signal } : {}),
      });
    const context = { root, selected: null, diffMode: true };
    async function selectedId(name: string) {
      const state = await api("state", { target: path.join(root, name) });
      const { selected } = (await state.json()) as ViewerOutput<"state">;
      if (!selected) throw new Error("Expected the fixture file to be selected");
      return selected.id;
    }
    const previous = await selectedId("previous.txt");
    const next = await selectedId("next.txt");
    const obsolete = api("diff", { id: previous, stage: "unstaged", context }, cancel.signal);
    const aborted = expect(obsolete).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(started).toBe(true));
    cancel.abort();
    await aborted;
    const read = await api("read", { id: next, context });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ text: "next view" });
    await vi.waitFor(() => expect(canceled).toBe(true));
  } finally {
    cancel.abort();
    release?.();
    gitProbe.delayStatus = undefined;
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  "check-ignore",
  "ignored directory contents",
  "literal tracked name",
  "nested repository",
  "client cancellation",
  "Git error",
] as const)("keeps the tree budget and real ignore errors distinct during %s", async (stage) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-tree-budget-")));
  const deadline = new AbortController();
  const client = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const observed: string[] = [];
  gitProbe.inspectCommand = (args, signal, finish) => {
    const command = args.includes("check-ignore")
      ? "check-ignore"
      : args.includes("--others")
        ? "ignored directory contents"
        : args.includes("ls-files")
          ? "literal tracked name"
          : "nested repository";
    observed.push(command);
    if (stage === "Git error") {
      queueMicrotask(() =>
        finish(Object.assign(new Error("ordinary Git failure"), { code: 128 }), Buffer.alloc(0)),
      );
    } else if (command !== (stage === "client cancellation" ? "check-ignore" : stage)) {
      const ignored =
        stage === "ignored directory contents"
          ? "./uncertain/\0"
          : stage === "literal tracked name" && args.includes("--no-index")
            ? "./hit[1].txt\0"
            : "";
      queueMicrotask(() => finish(null, Buffer.from(ignored)));
    } else {
      expect(signal?.aborted).toBe(false);
      signal?.addEventListener(
        "abort",
        () => {
          finish(Object.assign(new Error("test deadline"), { code: "ABORT_ERR" }), Buffer.alloc(0));
        },
        { once: true },
      );
      queueMicrotask(() => (stage === "client cancellation" ? client : deadline).abort());
    }
  };
  try {
    const confirmed = path.join(root, "hit-confirmed.txt");
    await writeFile(confirmed, "");
    const pending = path.join(root, "uncertain");
    await mkdir(pending);
    if (stage === "literal tracked name") await writeFile(path.join(root, "hit[1].txt"), "");
    if (stage === "nested repository") await mkdir(path.join(pending, ".git"));
    await writeFile(path.join(pending, "hit-unconfirmed.txt"), "");
    const workspace = new Workspace(root);
    await workspace.open(root);
    const search = searchTree(
      workspace,
      parseTreeQuery("hit"),
      {
        repo: root,
        changes: [{ path: confirmed, indexStatus: " ", worktreeStatus: "M" }],
        excludeIgnored: true,
        changedOnly: false,
      },
      client.signal,
    );
    if (stage === "client cancellation") {
      await expect(search).rejects.toMatchObject({ name: "AbortError" });
      expect(client.signal.aborted).toBe(true);
      expect(deadline.signal.aborted).toBe(false);
      return;
    }
    if (stage === "Git error") {
      await expect(search).rejects.toThrow("Gitの除外設定を読み込めません");
      return;
    }
    const result = await search;
    expect(observed.at(-1)).toBe(stage);
    expect(result.truncated).toBe(true);
    expect(result.entries.map(({ name }) => name)).toEqual(["hit-confirmed.txt"]);
  } finally {
    timeout.mockRestore();
    gitProbe.inspectCommand = undefined;
    await rm(root, { recursive: true, force: true });
  }
});

it("decodes only the consumed Git path prefix while reporting invalid names past it", async () => {
  const first = "概要.txt";
  const prefix = Buffer.from(first + "\0");
  const suffix = Buffer.from("follow-up.txt\0".repeat(1024));
  const raw = Buffer.concat([prefix, suffix, Buffer.from([0xff, 0])]);
  const decode = vi.spyOn(raw, "toString");
  gitProbe.inspectCommand = (args, _signal, finish) => {
    finish(null, args.includes("rev-parse") ? Buffer.from("true\n") : raw);
  };
  try {
    const inventory = await searchWorktreePaths(os.tmpdir(), new AbortController().signal);
    if (!inventory) throw new Error("Expected a Git inventory");
    expect(inventory.incomplete).toBe(true);
    for (const name of inventory.paths) {
      expect(name).toBe(first);
      break;
    }
    expect(decode.mock.calls).toEqual([["utf8", 0, prefix.length - 1]]);
  } finally {
    decode.mockRestore();
    gitProbe.inspectCommand = undefined;
  }
});

it.each([
  "stdout byte limit",
  "exact success",
  "stderr byte limit",
  "stdout limit with warning",
  "non-buffer Git failure",
  "interrupted inventory",
  "invalid complete record",
] as const)(
  "recognizes only complete, usable records from the Git inventory: %s",
  async (scenario) => {
    const control = new AbortController();
    const limit = 2 * 1024 * 1024;
    const full = Buffer.alloc(limit, 0x61);
    Buffer.from("readme.txt\0").copy(full);
    // Last byte starts a multibyte character in a record that has no final NUL.
    full[limit - 1] = 0xe3;
    gitProbe.inspectCommand = (args, _signal, finish) => {
      if (args.includes("rev-parse")) {
        queueMicrotask(() => finish(null, Buffer.from("true\n"), Buffer.alloc(0)));
        return;
      }
      expect(args).toContain("ls-files");
      let stdout = full;
      let stderr: Buffer = Buffer.alloc(0);
      let code: number | string | null = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      if (scenario === "exact success") {
        // Whole short records fill the limit exactly without any error.
        const record = Buffer.alloc(2048, "ab/");
        record[record.length - 1] = 0;
        stdout = Buffer.alloc(limit, record);
        code = null;
      }
      if (scenario === "stderr byte limit") stderr = Buffer.alloc(limit, 0x64);
      if (scenario === "stdout limit with warning") stderr = Buffer.from("warning\n");
      if (scenario === "non-buffer Git failure") code = 128;
      if (scenario === "invalid complete record")
        Buffer.from([0xff, 0, ...Buffer.from("next.txt\0")]).copy(stdout, "readme.txt\0".length);
      if (scenario === "interrupted inventory") control.abort();
      const error = code === null ? null : Object.assign(new Error("fixture"), { code });
      queueMicrotask(() => finish(error, stdout, stderr));
    };
    try {
      const result = materializeInventory(control.signal);
      if (scenario === "stdout byte limit") {
        await expect(result).resolves.toEqual({ paths: ["readme.txt"], incomplete: true });
      } else if (scenario === "exact success") {
        const complete = await result;
        expect(complete?.incomplete).toBe(false);
        expect(complete?.paths.length).toBe(1024);
      } else if (scenario === "invalid complete record") {
        await expect(result).resolves.toEqual({
          paths: ["readme.txt", "next.txt"],
          incomplete: true,
        });
      } else {
        await expect(result).rejects.toThrow("fixture");
      }
    } finally {
      gitProbe.inspectCommand = undefined;
    }
  },
);
