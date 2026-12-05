import {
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
import { isNavigationState } from "../src/shared/viewer-api";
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
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "miru-operation-lifetime-"));
  try {
    const target = path.join(home, name);
    await writeFile(target, original);
    const viewer = await startServer({
      target,
      home,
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

it("asks to refresh rather than retry blindly when closing an already created file fails", async () => {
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
          throw Object.assign(new Error("Close result unavailable"), { code: "EIO" });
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
});
