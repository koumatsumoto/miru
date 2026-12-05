import { execFileSync } from "node:child_process";
import {
  appendFile,
  chmod,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { readRegular } from "../src/server/files";
import { readFilePrefix } from "../src/server/bounded-read";
import { readPublishedDaemon } from "../src/server/daemon-protocol";
import { checkoutEnvironment } from "../src/server/git-environment";
import { createViewerOperation } from "../src/server/viewer-operations";
import { Workspace } from "../src/server/workspace";

const readObserver = vi.hoisted(() => ({
  afterRead: undefined as (() => void | Promise<void>) | undefined,
  maxChunk: 3,
}));

// Apply a short-read condition to real, test-owned files. Node callers must
// accept a positive read smaller than the request even before EOF.
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args);
      return {
        fd: file.fd,
        stat: () => file.stat(),
        close: () => file.close(),
        read: async (buffer: Buffer, offset: number, length: number, position: number | null) => {
          const result = await file.read(
            buffer,
            offset,
            Math.min(length, readObserver.maxChunk),
            position,
          );
          await readObserver.afterRead?.();
          return result;
        },
      };
    },
  };
});

it("stops at EOF or the prefix capacity, retaining the extra byte used to detect oversize files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "miru-bounded-read-"));
  try {
    const filename = path.join(root, "record");
    await writeFile(filename, "日本語abc");
    const data = Buffer.from("日本語abc");
    const file = await open(filename, "r");
    try {
      expect(await readFilePrefix(file, data.length + 1)).toEqual(data);
      expect(await readFilePrefix(file, 8)).toEqual(data.subarray(0, 8));
      expect(await readFilePrefix(file, 0)).toHaveLength(0);
    } finally {
      await file.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reads identical source across byte boundaries without confusing empty text and UTF-16", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-source-encoding-")));
  try {
    const name = "notes.md";
    const target = path.join(root, name);
    const key = Buffer.alloc(32);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const operation = createViewerOperation({ home: root }, key);
    const read = () =>
      operation({
        op: "read",
        id: workspace.id(target),
        context: { root, selected: null, diffMode: false },
      });
    const report = "\uFEFF# café 日本語 🐈 �\r\n次の行\rLast line\n";
    const specimens = [
      [Buffer.from(report), report],
      [Buffer.from("\uFEFF"), "\uFEFF"],
      [Buffer.alloc(0), ""],
      [Buffer.from(report, "utf16le"), undefined],
      [Buffer.from(report, "utf16le").swap16(), undefined],
    ] as const;
    for (const [bytes, source] of specimens) {
      await writeFile(target, bytes);
      const expected = {
        mime: "text/markdown",
        text: source ?? "",
        binary: source === undefined,
        data: "",
        ...(source !== undefined && { relativePath: name }),
      };
      readObserver.maxChunk = Infinity;
      expect(await read()).toEqual(expected);
      // 1- and 2-byte reads split the BOM; varying the widths also splits
      // both smaller characters and the four-byte character in different places.
      for (const width of [1, 2, 3, 7]) {
        readObserver.maxChunk = width;
        expect(await read()).toEqual(expected);
      }
    }
  } finally {
    readObserver.maxChunk = 3;
    await rm(root, { recursive: true, force: true });
  }
});

it("retains a small buffer when a file grows slightly during a preview read", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-growing-preview-")));
  try {
    const target = path.join(root, "draft.md");
    await writeFile(target, "a");
    readObserver.afterRead = async () => {
      readObserver.afterRead = undefined;
      await appendFile(target, "b".repeat(64));
    };
    const bytes = await readRegular(target, undefined, root);
    expect(bytes.toString()).toBe("a" + "b".repeat(64));
    expect(bytes.buffer.byteLength).toBeLessThanOrEqual(8192);
  } finally {
    readObserver.afterRead = undefined;
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(!process.getuid)(
  "reads a private published-daemon marker in chunks without admitting a truncated name",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "miru-daemon-record-"));
    try {
      const name = "d-a123456789012345.sock";
      const file = path.join(root, "active");
      expect(await readPublishedDaemon(root)).toBeUndefined();
      await writeFile(file, name + "\n", { mode: 0o600 });
      expect(await readPublishedDaemon(root)).toBe(path.join(root, name));
      await writeFile(file, name.slice(0, -3));
      await expect(readPublishedDaemon(root)).rejects.toThrow(
        "The active-server record is invalid. Use miru --foreground <path> to open a viewer without the resident server.",
      );
      expect(await readFile(file, "utf8")).toBe(name.slice(0, -3));
      await chmod(file, 0o644);
      await expect(readPublishedDaemon(root)).rejects.toThrow("not a private regular file");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.each(["read", "resource", "diff"] as const)(
  "stops the abandoned %s between short reads without canceling a later request",
  async (op) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-preview-read-")));
    try {
      if (op === "diff") {
        // Git supplies an actual untracked working-tree entry; no commits or user config are needed.
        vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
        vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
        execFileSync("git", ["init", "-q", "--template=", root], {
          env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
        });
      }
      const document = path.join(root, "notes.md");
      const image = path.join(root, "cover.png");
      const text = "one small document";
      const bytes = Buffer.from("one small image");
      await writeFile(document, text);
      await writeFile(image, bytes);
      const key = Buffer.alloc(32);
      const workspace = new Workspace(root, key);
      await workspace.open(root);
      const operation = createViewerOperation({ home: root }, key);
      const body = {
        op,
        id: workspace.id(document),
        context: { root, selected: null, diffMode: false },
        ...(op === "resource" && { reference: "cover.png" }),
        ...(op === "diff" && { stage: "unstaged" }),
      };
      const controller = new AbortController();
      const reason = new Error("changed selection");
      const afterRead = vi.fn(() => controller.abort(reason));
      readObserver.afterRead = afterRead;
      await expect(operation(body, controller.signal)).rejects.toBe(reason);
      expect(afterRead).toHaveBeenCalledTimes(1);
      readObserver.afterRead = undefined;
      await expect(operation(body, new AbortController().signal)).resolves.toMatchObject(
        op === "resource"
          ? { data: bytes.toString("base64") }
          : op === "diff"
            ? { before: "", after: text }
            : { text },
      );
    } finally {
      readObserver.afterRead = undefined;
      if (op === "diff") vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
