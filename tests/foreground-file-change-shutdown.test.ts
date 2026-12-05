import { once } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startServer, type ServerOptions } from "../src/server/server";
import { isNavigationState } from "../src/shared/viewer-api";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, mkdir: vi.fn(fs.mkdir), unlink: vi.fn(fs.unlink) };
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

const fixtures: string[] = [];
afterEach(async () => {
  vi.mocked(mkdir).mockReset();
  vi.mocked(unlink).mockReset();
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(options?: Pick<ServerOptions, "revealer">) {
  const created = await mkdtemp(path.join(os.tmpdir(), "miru-foreground-file-change-"));
  fixtures.push(created);
  const folder = await realpath(created);
  const example = path.join(folder, "example.txt");
  await writeFile(example, "Example");
  const viewer = await startServer({
    home: folder,
    target: folder,
    loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
    ...options,
  });
  try {
    const transport: unknown = vi.mocked(createServer).mock.results.at(-1)?.value;
    if (!(transport instanceof Server)) throw new Error("Missing HTTP server fixture");
    const token = await (await fetch(viewer.url)).text();
    const send = (body: Record<string, unknown>) =>
      fetch(`${viewer.url}/api`, {
        method: "POST",
        headers: { Origin: viewer.url, "X-EV-Session": token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const opened: unknown = await (await send({ op: "state", target: example })).json();
    if (!isNavigationState(opened) || !opened.root || !opened.selected)
      throw new Error("Expected the viewer to open the test file");
    const context = {
      root: opened.root.displayPath,
      selected: opened.selected.id,
      diffMode: false,
    };
    return {
      example,
      folder,
      folderId: opened.root.id,
      fileId: opened.selected.id,
      viewer,
      portClosed: () => once(transport, "close"),
      send: (op: string, fields: Record<string, unknown>) => send({ op, context, ...fields }),
    };
  } catch (error) {
    await viewer.close();
    throw error;
  }
}

for (const action of ["create", "delete"] as const)
  it(`closes HTTP and finishes an accepted request to ${action} an entry before exiting`, async () => {
    const { example, folder, folderId, fileId, viewer, portClosed, send } = await fixture();
    const entered = gate();
    const allowed = gate();
    const name = "new-folder";
    const target = action === "create" ? path.join(folder, name) : example;
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(mkdir).mockImplementationOnce(async (location, options) => {
      entered.release();
      await allowed.reached;
      return fs.mkdir(location, options);
    });
    vi.mocked(unlink).mockImplementationOnce(async (location) => {
      entered.release();
      await allowed.reached;
      await fs.unlink(location);
    });
    let closing: Promise<void> | undefined;
    const operation = (
      action === "create"
        ? send("create-entry", { id: folderId, name, directory: true })
        : send("delete-entry", { id: fileId, directory: false })
    ).then(
      (response) => response.status,
      () => "disconnected",
    );
    try {
      expect(await Promise.race([entered.reached.then(() => "accepted"), operation])).toBe(
        "accepted",
      );
      const disconnected = portClosed();
      closing = viewer.close({ writeGraceMs: 2000 });
      const stillWaiting = Promise.race([
        closing.then(() => false),
        disconnected.then(() => setImmediate(true)),
      ]);
      expect(await operation).toBe("disconnected");
      expect(await stillWaiting).toBe(true);
      if (action === "create")
        await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
      else expect((await lstat(target)).isFile()).toBe(true);
      allowed.release();
      await closing;
      if (action === "create") expect((await lstat(target)).isDirectory()).toBe(true);
      else await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      allowed.release();
      await (closing ?? viewer.close());
    }
  });

it("finishes an independent folder creation when a peer tab's creation collides during shutdown", async () => {
  const { folder, folderId, viewer, portClosed, send } = await fixture();
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const names = ["notes", "drawings"] as const;
  const entered = new Map<string, ReturnType<typeof gate>>(names.map((name) => [name, gate()]));
  const allowed = gate();
  vi.mocked(mkdir).mockImplementation(async (target, options) => {
    if (typeof target === "string") {
      const pending = entered.get(path.basename(target));
      if (pending) {
        pending.release();
        await allowed.reached;
      }
    }
    return fs.mkdir(target, options);
  });
  let closing: Promise<void> | undefined;
  try {
    const responses = Promise.all(
      names.map((name) =>
        send("create-entry", { id: folderId, name, directory: true }).then(
          (response) => response.status,
          () => "disconnected",
        ),
      ),
    );
    await Promise.all(Array.from(entered.values(), (entry) => entry.reached));
    // A different application created this folder since the Explorer last listed it.
    const existing = path.join(folder, names[0]);
    const marker = path.join(existing, "preserved.txt");
    await fs.mkdir(existing);
    await writeFile(marker, "untouched");

    const disconnected = portClosed();
    closing = viewer.close({ writeGraceMs: 3000 });
    const outcome = expect(closing).rejects.toThrow("変更完了を確認できませんでした");
    await disconnected;
    expect(await responses).toEqual(["disconnected", "disconnected"]);
    allowed.release();
    await outcome;
    expect(await fs.readFile(marker, "utf8")).toBe("untouched");
    expect((await lstat(path.join(folder, names[1]))).isDirectory()).toBe(true);
  } finally {
    allowed.release();
    if (closing) await closing.catch(() => {});
    else await viewer.close();
  }
});

it("closes without waiting for an already requested file-manager action", async () => {
  const entered = gate();
  const allowed = gate();
  const { viewer, send, fileId } = await fixture({
    revealer: async () => {
      entered.release();
      await allowed.reached;
    },
  });
  let closing: Promise<void> | undefined;
  const operation = send("reveal", { id: fileId }).then(
    (response) => response.status,
    () => "disconnected",
  );
  try {
    expect(await Promise.race([entered.reached.then(() => "called"), operation])).toBe("called");
    closing = viewer.close({ writeGraceMs: 30 });
    await closing;
    expect(await operation).toBe("disconnected");
  } finally {
    allowed.release();
    await (closing ?? viewer.close());
  }
});
