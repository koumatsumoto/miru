import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { createServer, Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import * as files from "../src/server/file/read";
import * as inventory from "../src/server/search/git-inventory";
import { GitDiscoveryUnavailable } from "../src/server/git/read-command";
import { Workspace } from "../src/server/workspace";
import { isNavigationState, type LineLocation } from "../src/shared/viewer-api";
import { startServer } from "../src/server/server";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) };
});
vi.mock("node:http", async (load) => {
  const http = await load<typeof import("node:http")>();
  return { ...http, createServer: vi.fn(http.createServer) };
});

function gate<T = void>() {
  let release!: (value: T) => void;
  const reached = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

function pauseAfterFirstChunk() {
  const started = gate<FileHandle>();
  const resume = gate();
  const hold = (handle: FileHandle) => {
    const read = handle.read.bind(handle);
    const first = async (
      buffer: Buffer,
      offset: number,
      length: number,
      position: number | null,
    ) => {
      const prefix = await read(buffer, offset, Math.min(2, length), position);
      started.release(handle);
      await resume.reached;
      return prefix;
    };
    vi.spyOn(handle, "read").mockImplementationOnce(first as typeof handle.read);
  };
  return { started, resume, hold };
}

const name = "サンプル.md";
const original = "# 読みながら設定を保存\n";
type Send = (body: Record<string, unknown>, signal?: AbortSignal) => Promise<Response>;

async function withViewer(
  check: (home: string, send: Send, responseClosed: () => Promise<void>) => Promise<void>,
  location?: LineLocation,
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "miru-operation-lifetime-"));
  try {
    const target = path.join(home, name);
    await writeFile(target, original);
    const viewer = await startServer({
      target,
      home,
      ...(location && { location }),
      loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
    });
    try {
      const access = await (await fetch(viewer.url)).text();
      const send: Send = (body, signal) =>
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
      const transport: unknown = vi.mocked(createServer).mock.results.at(-1)?.value;
      if (!(transport instanceof Server)) throw new Error("No loopback HTTP fixture");
      const nextResponseClosed = () =>
        new Promise<void>((resolve) => {
          transport.once("request", (_, response) => response.once("close", resolve));
        });
      await check(home, send, nextResponseClosed);
    } finally {
      vi.mocked(open).mockReset();
      vi.mocked(rename).mockReset();
      await viewer.close();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function readSelected(send: Send, target?: string) {
  const state: unknown = await (await send({ op: "state", target })).json();
  if (!isNavigationState(state) || !state.root || !state.selected)
    throw new Error("The viewer did not open the fixture file");
  const id = state.selected.id;
  const context = { root: state.root.displayPath, selected: id, diffMode: false };
  return (signal?: AbortSignal) => send({ op: "read", id, context }, signal);
}

it("keeps the foreground launch line range when the first tab closes during selection", async () => {
  const location = { from: 2, to: 3 };
  await withViewer(async (home, send, nextResponseClosed) => {
    await writeFile(path.join(home, name), original + "2行目\n3行目\n");
    const selected = gate();
    const release = gate();
    const dispatched = gate();
    const inspect = files.inspectSelection;
    const held = vi.spyOn(files, "inspectSelection").mockImplementationOnce(async (...args) => {
      const result = await inspect(...args);
      selected.release();
      await release.reached;
      // The synchronous state completion runs before the next event-loop turn.
      setImmediate(dispatched.release);
      return result;
    });
    const pending = new AbortController();
    try {
      const closed = nextResponseClosed();
      const abandoned = send({ op: "state" }, pending.signal).then(
        () => null,
        (error: unknown) => error,
      );
      await selected.reached;
      pending.abort();
      expect(await abandoned).toMatchObject({ name: "AbortError" });
      await closed;
      release.release();
      await dispatched.reached;

      const retry = await send({ op: "state" });
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ selected: { name }, location });
      const openedAgain = await send({ op: "state" });
      expect(openedAgain.status).toBe(200);
      const alreadyOpened: unknown = await openedAgain.json();
      expect(alreadyOpened).toMatchObject({ selected: { name } });
      expect(alreadyOpened).not.toHaveProperty("location");
    } finally {
      pending.abort();
      release.release();
      held.mockRestore();
    }
  }, location);
});

it("hands a cancelled full-text search to the next query only after the old inventory drains", async () => {
  await withViewer(async (home, send, nextResponseClosed) => {
    await writeFile(path.join(home, "new.txt"), "first\nFreshMarker after cancel");
    const state: unknown = await (await send({ op: "state" })).json();
    if (!isNavigationState(state) || !state.root) throw new Error("Expected the search root");
    const context = { root: state.root.displayPath, selected: null, diffMode: false };
    const search = (query: string, signal?: AbortSignal) =>
      send({ op: "content-search", context, query }, signal);
    const inventoryStarted = gate();
    const releaseInventory = gate();
    const list = inventory.searchWorktreePaths;
    const runs = vi
      .spyOn(inventory, "searchWorktreePaths")
      .mockImplementationOnce(async (...args) => {
        const paths = await list(...args);
        inventoryStarted.release();
        await releaseInventory.reached;
        return paths;
      });
    const restore = Workspace.prototype.restoreRoot;
    const entered = vi.spyOn(Workspace.prototype, "restoreRoot");
    try {
      const controller = new AbortController();
      const closed = nextResponseClosed();
      const old = search("古い語句", controller.signal).then(
        () => null,
        (error: unknown) => error,
      );
      await inventoryStarted.reached;
      expect((await search("別のタブ")).status).toBe(400);
      controller.abort();
      expect(await old).toMatchObject({ name: "AbortError" });
      await closed;
      const whenNextSearchEnters = () => {
        const nextRoot = gate();
        entered.mockImplementationOnce(async function (this: Workspace, root) {
          await restore.call(this, root);
          // Allow the request to run past its real scope check before releasing the old inventory.
          setImmediate(nextRoot.release);
        });
        return nextRoot.reached;
      };
      // An unresponsive inventory must not hold its successor indefinitely.
      // Expiring the wait must not release the still-live underlying reader.
      const deadline = new AbortController();
      const deadlineClock = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
      try {
        const timedEntered = whenNextSearchEnters();
        const timed = search("待機期限");
        await timedEntered;
        expect(deadlineClock).toHaveBeenCalledWith(2_000);
        deadline.abort();
        expect((await timed).status).toBe(400);
        expect(runs).toHaveBeenCalledTimes(1);
      } finally {
        deadlineClock.mockRestore();
      }

      const waitingController = new AbortController();
      const waitingClosed = nextResponseClosed();
      const waitingEntered = whenNextSearchEnters();
      const waiting = search("置き換えた語句", waitingController.signal).then(
        () => null,
        (error: unknown) => error,
      );
      await waitingEntered;
      expect((await search("別のタブ")).status).toBe(400);
      waitingController.abort();
      expect(await waiting).toMatchObject({ name: "AbortError" });
      await waitingClosed;

      const freshEntered = whenNextSearchEnters();
      const fresh = search("FreshMarker");
      await freshEntered;
      expect((await search("別のタブ")).status).toBe(400);
      expect(runs).toHaveBeenCalledTimes(1);
      releaseInventory.release();
      const result = await fresh;
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        truncated: false,
        results: [{ displayPath: "new.txt", line: 2, snippet: "FreshMarker after cancel" }],
      });
      expect(runs).toHaveBeenCalledTimes(2);
      // A normal acquisition failure must release the owner just as a success does.
      runs.mockRejectedValueOnce(new GitDiscoveryUnavailable("executable"));
      expect((await search("FreshMarker")).status).toBe(400);
      const retry = await search("FreshMarker");
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        truncated: false,
        results: [{ displayPath: "new.txt", line: 2 }],
      });
    } finally {
      releaseInventory.release();
      entered.mockRestore();
      runs.mockRestore();
    }
  });
});

it("lets another tab read while saving and finishes the accepted save after its tab closes", async () => {
  await withViewer(async (home, send, nextResponseClosed) => {
    const pending = new AbortController();
    const renameStarted = gate();
    const renameAllowed = gate();
    try {
      const saved = await send({ op: "set-theme", theme: "dark" });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ theme: "dark" });

      const responseClosed = nextResponseClosed();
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

      const read = await (await readSelected(send))();
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ text: original, relativePath: name });

      pending.abort();
      expect(await saving).toMatchObject({ name: "AbortError" });
      await responseClosed;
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
    }
  });
});

it("closes the opened file without reading after its tab disconnects, then serves a fresh file request", async () => {
  await withViewer(async (_home, send, nextResponseClosed) => {
    const pending = new AbortController();
    const opened = gate<FileHandle>();
    const returnHandle = gate();
    try {
      const readSelectedFile = await readSelected(send);
      const responseClosed = nextResponseClosed();
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const handle = await fs.open(...args);
        opened.release(handle);
        await returnHandle.reached;
        return handle;
      });

      const abandoned = readSelectedFile(pending.signal).then(
        () => null,
        (error: unknown) => error,
      );
      const handle = await opened.reached;
      expect(handle.fd).toBeGreaterThanOrEqual(0);
      const read = vi.spyOn(handle, "read");
      pending.abort();
      expect(await abandoned).toMatchObject({ name: "AbortError" });
      await responseClosed;
      returnHandle.release();
      await vi.waitFor(() => expect(handle.fd).toBe(-1));
      expect(read).not.toHaveBeenCalled();

      const fresh = await readSelectedFile();
      expect(fresh.status).toBe(200);
      expect(await fresh.json()).toMatchObject({ text: original, relativePath: name });
    } finally {
      pending.abort();
      returnHandle.release();
    }
  });
});

it("abandons one file preview without interrupting another workspace's in-progress read", async () => {
  await withViewer(async (home, send, nextResponseClosed) => {
    const other = path.join(home, "archive");
    await mkdir(other);
    const text = "別のフォルダにある資料の本文です。";
    const filename = "資料.txt";
    const target = path.join(other, filename);
    await writeFile(target, text);
    const first = await readSelected(send);
    const second = await readSelected(send, target);
    const interrupted = pauseAfterFirstChunk();
    const independent = pauseAfterFirstChunk();
    const pending = new AbortController();
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(open).mockImplementation(async (...args) => {
      const handle = await fs.open(...args);
      if (typeof args[0] !== "string") return handle;
      const basename = path.basename(args[0]);
      if (basename === name) interrupted.hold(handle);
      else if (basename === filename) independent.hold(handle);
      return handle;
    });
    try {
      const closed = nextResponseClosed();
      const abandoned = first(pending.signal).then(
        () => null,
        (error: unknown) => error,
      );
      const abandonedHandle = await interrupted.started.reached;
      const remaining = second();
      const remainingHandle = await independent.started.reached;

      pending.abort();
      expect(await abandoned).toMatchObject({ name: "AbortError" });
      await closed;
      interrupted.resume.release();
      await vi.waitFor(() => expect(abandonedHandle.fd).toBe(-1));
      expect(abandonedHandle.read).toHaveBeenCalledTimes(1);
      expect(remainingHandle.fd).toBeGreaterThanOrEqual(0);

      independent.resume.release();
      const response = await remaining;
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ text, relativePath: filename });
      expect(remainingHandle.fd).toBe(-1);

      vi.mocked(open).mockReset();
      const retry = await first();
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ text: original, relativePath: name });
    } finally {
      pending.abort();
      interrupted.resume.release();
      independent.resume.release();
    }
  });
});

it("reports a storage read failure without returning partial text or affecting another top", async () => {
  await withViewer(async (home, send) => {
    const otherFolder = path.join(home, "independent");
    const otherFile = path.join(otherFolder, "notes.txt");
    const otherText = "Unrelated notes";
    await mkdir(otherFolder);
    await writeFile(otherFile, otherText);
    const first = await readSelected(send);
    const other = await readSelected(send, otherFile);

    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const failing = pauseAfterFirstChunk();
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await fs.open(...args);
      failing.hold(handle);
      vi.mocked(handle.read).mockRejectedValueOnce(
        Object.assign(new Error("Native error detail"), { code: "EIO" }),
      );
      return handle;
    });
    const attempted = first();
    try {
      const handle = await failing.started.reached;
      expect(handle.fd).toBeGreaterThanOrEqual(0);
      const available = await other();
      expect(available.status).toBe(200);
      expect(await available.json()).toMatchObject({ text: otherText, relativePath: "notes.txt" });

      failing.resume.release();
      const failed = await attempted;
      expect(await failed.json()).toEqual({
        error:
          "ファイルの読み取り中にストレージエラーが発生しました。接続や保存先を確認し、再度選んでください。",
      });
      expect(failed.status).toBe(400);
      expect(handle.fd).toBe(-1);
      expect(handle.read).toHaveBeenCalledTimes(2);

      const retry = await first();
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ text: original, relativePath: name });
    } finally {
      failing.resume.release();
      await attempted;
    }
  });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "keeps a selected file when read permission is lost and retries it when permission returns",
  async () => {
    await withViewer(async (home, send) => {
      const target = path.join(home, name);
      const opened: unknown = await (await send({ op: "state" })).json();
      if (!isNavigationState(opened) || !opened.root || !opened.selected)
        throw new Error("The fixture did not open its selected file");
      expect(opened.selected.name).toBe(name);
      const id = opened.selected.id;
      const context = { root: opened.root.displayPath, selected: id, diffMode: false };
      const read = () => send({ op: "read", id, context });
      expect(await (await read()).json()).toMatchObject({ text: original });

      await chmod(target, 0);
      try {
        const denied = await read();
        expect(denied.status).toBe(422);
        expect(denied.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
        expect(await denied.json()).toEqual({
          error: "この項目を読み込めません。アクセス権を確認し、ページを再読み込みしてください。",
        });
        expect(await (await send({ op: "refresh", context })).json()).toEqual(opened);
      } finally {
        await chmod(target, 0o600);
      }

      const recovered = await read();
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toMatchObject({ relativePath: name, text: original });
    });
  },
);

it("releases an in-progress Markdown image read after its HTTP request closes without canceling another tab", async () => {
  await withViewer(async (home, send, nextResponseClosed) => {
    const image = path.join(home, "表紙.png");
    const bytes = Buffer.from([1, 2, 3, 4, 5, 6]);
    await writeFile(image, bytes);
    const state: unknown = await (await send({ op: "state" })).json();
    if (!isNavigationState(state) || !state.root || !state.selected)
      throw new Error("The fixture document was not selected");
    const id = state.selected.id;
    const context = { root: state.root.displayPath, selected: id, diffMode: false };
    const imageRequest = { op: "resource", id, context, reference: "表紙.png" };
    const pending = new AbortController();
    const imageRead = pauseAfterFirstChunk();
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    try {
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const handle = await fs.open(...args);
        imageRead.hold(handle);
        return handle;
      });
      const responseClosed = nextResponseClosed();
      const abandoned = send(imageRequest, pending.signal).then(
        () => null,
        (error: unknown) => error,
      );
      const handle = await imageRead.started.reached;
      const read = vi.mocked(handle.read);
      expect(handle.fd).toBeGreaterThanOrEqual(0);
      const fresh = await send(imageRequest);
      expect(fresh.status).toBe(200);
      expect(await fresh.json()).toEqual({ mime: "image/png", data: bytes.toString("base64") });

      pending.abort();
      expect(await abandoned).toMatchObject({ name: "AbortError" });
      await responseClosed;
      imageRead.resume.release();
      await vi.waitFor(() => expect(handle.fd).toBe(-1));
      expect(read).toHaveBeenCalledTimes(1);
      expect(await (await send({ op: "read", id, context })).json()).toMatchObject({
        text: original,
      });
    } finally {
      pending.abort();
      imageRead.resume.release();
    }
  });
});

it.each([
  [
    "ENOSPC",
    "項目を作成できません。保存先の空き容量または使用量の上限を確認し、もう一度お試しください。",
  ],
  [
    "EDQUOT",
    "項目を作成できません。保存先の空き容量または使用量の上限を確認し、もう一度お試しください。",
  ],
  [
    "EROFS",
    "保存先が読み取り専用のため、項目を作成できません。書き込めるフォルダを選んでください。",
  ],
])(
  "explains an unsuccessful creation with %s and leaves the same name available to retry",
  async (code, error) => {
    await withViewer(async (home, send) => {
      const state: unknown = await (await send({ op: "state" })).json();
      if (!isNavigationState(state) || !state.root || !state.selected)
        throw new Error("Missing fixture root and ordinary file");
      const id = state.root.id;
      const context = {
        root: state.root.displayPath,
        selected: state.selected.id,
        diffMode: false,
      };
      const filename = "会議の下書き.txt";
      const request = { op: "create-entry", context, id, name: filename, directory: false };

      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      let refused = false;
      vi.mocked(open).mockImplementation(async (...args) => {
        if (!refused && args[1] === "wx") {
          refused = true;
          throw Object.assign(new Error("Native volume detail"), { code });
        }
        return fs.open(...args);
      });
      const failed = await send(request);
      expect(refused).toBe(true);
      expect(failed.status).toBe(400);
      expect(await failed.json()).toEqual({ error });
      expect(await readdir(home)).toEqual([name]);
      expect(
        await (await send({ op: "read", context, id: context.selected })).json(),
      ).toMatchObject({
        text: original,
      });

      const retried = await send(request);
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({ ok: true });
      expect(await fs.readFile(path.join(context.root, filename), "utf8")).toBe("");
    });
  },
);

it.each(["EIO", "ENOSPC"])(
  "asks to refresh rather than retry blindly when closing an already created file fails with %s",
  async (code) => {
    await withViewer(async (_home, send) => {
      const state: unknown = await (await send({ op: "state" })).json();
      if (!isNavigationState(state) || !state.root) throw new Error("Missing fixture root");
      const id = state.root.id;
      const context = { root: state.root.displayPath, selected: null, diffMode: false };
      const request = { op: "create-entry", context, id, name: "draft.txt", directory: false };
      const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      vi.mocked(open).mockImplementation(async (...args) => {
        const handle = await fs.open(...args);
        if (args[1] === "wx") {
          const close = handle.close.bind(handle);
          vi.spyOn(handle, "close").mockImplementationOnce(async () => {
            await close();
            throw Object.assign(new Error("Close result unavailable"), { code });
          });
        }
        return handle;
      });
      const response = await send(request);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "項目の作成後に処理が中断されました。再読み込みして結果を確認してください。",
      });
      expect(await fs.readFile(path.join(context.root, request.name), "utf8")).toBe("");
      const listing = await send({ op: "list", context, id, phase: "plain" });
      expect(await listing.json()).toMatchObject({
        entries: expect.arrayContaining([expect.objectContaining({ name: request.name })]),
      });
      const duplicate = await send(request);
      expect(duplicate.status).toBe(400);
      expect(await duplicate.json()).toEqual({ error: "同じ名前の項目がすでにあります。" });
    });
  },
);
