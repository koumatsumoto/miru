import { execFileSync } from "node:child_process";
import {
  appendFile,
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { FileReadLimitExceeded, readRegular } from "../src/server/file/read";
import { readFilePrefix } from "../src/server/bounded-read";
import { readPublishedDaemon } from "../src/server/daemon-protocol";
import { checkoutEnvironment } from "../src/server/git-environment";
import { createViewerOperation } from "../src/server/viewer-operations";
import { Workspace } from "../src/server/workspace";

const readObserver = vi.hoisted(() => ({
  afterRead: undefined as
    | ((file: Parameters<typeof open>[0], bytes: number) => void | Promise<void>)
    | undefined,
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
          await readObserver.afterRead?.(args[0], result.bytesRead);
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

it("does not publish the previous file under an editor's atomically replaced path", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-saved-draft-")));
  try {
    const target = path.join(root, "draft.md");
    const replacement = path.join(root, "next.md");
    await writeFile(target, "Old draft");
    await writeFile(replacement, "New draft");
    const key = Buffer.alloc(32);
    const workspace = new Workspace(root, key);
    await workspace.open(root);
    const id = workspace.id(target);
    const operation = createViewerOperation({ home: root }, key);
    const read = () =>
      operation({ op: "read", id, context: { root, selected: id, diffMode: false } });
    readObserver.afterRead = async (file, count) => {
      if (file !== target || !count) return;
      readObserver.afterRead = undefined;
      await rename(replacement, target);
    };
    await expect(read()).rejects.toThrow("ファイルが変わりました");
    await expect(read()).resolves.toMatchObject({ text: "New draft", relativePath: "draft.md" });
  } finally {
    readObserver.afterRead = undefined;
    await rm(root, { recursive: true, force: true });
  }
});

async function withDraft(
  name: string,
  text: string,
  check: (root: string, file: string) => Promise<void>,
) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-saved-file-")));
  try {
    const file = path.join(root, name);
    await writeFile(file, text);
    await check(root, file);
  } finally {
    readObserver.afterRead = undefined;
    await rm(root, { recursive: true, force: true });
  }
}

function afterFirstRead(file: string, save: () => Promise<void>) {
  readObserver.afterRead = async (target, count) => {
    if (target !== file || !count) return;
    readObserver.afterRead = undefined;
    await save();
  };
}

it.each(["new notes", "new"])(
  "does not join old and new text after an in-place editor save to %j",
  async (saved) => {
    await withDraft("draft.md", "old draft", async (root, target) => {
      // Equal-length versions must also be distinguishable on coarse timestamp filesystems.
      await utimes(target, 1, 1);
      const key = Buffer.alloc(32);
      const workspace = new Workspace(root, key);
      await workspace.open(root);
      const id = workspace.id(target);
      const operation = createViewerOperation({ home: root }, key);
      const read = () =>
        operation({ op: "read", id, context: { root, selected: id, diffMode: false } });
      afterFirstRead(target, () => writeFile(target, saved));
      await expect(read()).rejects.toThrow("ファイルが変わりました");
      await expect(read()).resolves.toMatchObject({ text: saved, relativePath: "draft.md" });
    });
  },
);

it("reads the newly saved text, not the previous prefix, after a longer in-place rewrite", async () => {
  await withDraft("並行メモ.md", "old draft", async (root, file) => {
    const saved = "new version with 日本語\r\n";
    afterFirstRead(file, () => writeFile(file, saved));
    expect((await readRegular(file, undefined, root)).toString()).toBe(saved);
  });
});

it.each(["short", "x".repeat(33)])(
  "never keeps retrying when the longer draft changes again during its second read (%s)",
  async (latest) => {
    await withDraft("note.md", "old draft", async (root, file) => {
      let phase: "original" | "saved" | "verification" | "done" = "original";
      readObserver.afterRead = async (target, count) => {
        if (target !== file) return;
        if (phase === "original" && count) {
          phase = "saved";
          await writeFile(file, "new version");
        } else if (phase === "saved" && !count) {
          phase = "verification";
        } else if (phase === "verification" && count) {
          phase = "done";
          await writeFile(file, latest);
        }
      };
      const reading = readRegular(file, 32, root);
      if (latest.length > 32) await expect(reading).rejects.toBeInstanceOf(FileReadLimitExceeded);
      else await expect(reading).rejects.toThrow("ファイルが変わりました");
      expect(phase).toBe("done");
    });
  },
);

it.each([
  { allowance: 13, fits: false },
  { allowance: 14, fits: true },
])(
  "charges an append snapshot to its reserved $allowance bytes before re-reading",
  async ({ allowance, fits }) => {
    await withDraft("note.log", "log", async (root, file) => {
      const reads: number[] = [];
      afterFirstRead(file, () => appendFile(file, " row"));
      const result = readRegular(file, 9, root, true, undefined, {
        allowance,
        onRead: (size) => {
          reads.push(size);
        },
      });
      if (fits) await expect(result).resolves.toEqual(Buffer.from("log row"));
      else await expect(result).rejects.toThrow("ファイルが変わりました");
      expect(reads.reduce((a, b) => a + b, 0)).toBe(fits ? 14 : 7);
    });
  },
);

it("does not report a match composed from two different saves under a shared search budget", async () => {
  await withDraft("notes.txt", "LOCxxx", async (root, file) => {
    await writeFile(path.join(root, "steady.txt"), "find LOCATE here");
    afterFirstRead(file, () => writeFile(file, "NEWATE, a longer note"));
    const operation = createViewerOperation({ home: root }, Buffer.alloc(32));
    const search = () =>
      operation({
        op: "content-search",
        context: { root, selected: null, diffMode: false },
        query: "LOCATE",
      });
    const results = [{ displayPath: "steady.txt", line: 1, snippet: "find LOCATE here" }];
    await expect(search()).resolves.toMatchObject({ results, truncated: false });
    await expect(search()).resolves.toMatchObject({ results, truncated: false });
  });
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

it("detects growth without reading a sentinel beyond the last available bytes", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-search-last-bytes-")));
  try {
    const target = path.join(root, "last.txt");
    await writeFile(target, "boundary");
    let read = 0;
    readObserver.afterRead = async (_file, length) => {
      read += length;
      if (read === 3) await appendFile(target, "!");
    };
    const account = vi.fn();
    await expect(
      readRegular(target, 8, root, true, undefined, { allowance: 8, onRead: account }),
    ).rejects.toThrow("上限サイズ");
    expect(read).toBe(8);
    expect(account.mock.calls.map(([bytes]) => bytes)).toEqual([3, 3, 2]);
  } finally {
    readObserver.afterRead = undefined;
    await rm(root, { recursive: true, force: true });
  }
});

it("excludes a log that grows past the per-file search limit without marking other results partial", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-search-growing-log-")));
  try {
    const root = path.join(home, "scope");
    const log = path.join(root, "report.log");
    const note = path.join(root, "notes.txt");
    const marker = "四半期レビュー";
    const first = Buffer.from(marker + "\r\n");
    const context = { root, selected: null, diffMode: false };
    await mkdir(root);
    await writeFile(log, Buffer.concat([first, Buffer.alloc(512 * 1024 - first.length, 0x61)]));
    await writeFile(note, "before\r\n" + marker + "\n");
    readObserver.maxChunk = Infinity;
    const operation = createViewerOperation({ home }, Buffer.alloc(32));
    const search = () => operation({ op: "content-search", context, query: marker });
    expect(await search()).toMatchObject({
      results: expect.arrayContaining([
        expect.objectContaining({ displayPath: "report.log", line: 1, snippet: marker }),
        expect.objectContaining({ displayPath: "notes.txt", line: 2, snippet: marker }),
      ]),
      truncated: false,
    });

    let appended = false;
    readObserver.afterRead = async (file, count) => {
      if (file !== log || !count || appended) return;
      appended = true;
      await appendFile(log, "!");
    };
    const growing = await search();
    expect(appended).toBe(true);
    const alreadyOversized = await search();
    expect(alreadyOversized).toMatchObject({
      results: [{ displayPath: "notes.txt", line: 2, snippet: marker }],
      truncated: false,
    });
    expect(growing).toEqual(alreadyOversized);
  } finally {
    readObserver.maxChunk = 3;
    readObserver.afterRead = undefined;
    await rm(home, { recursive: true, force: true });
  }
});

it("charges a growing file to the full-text budget and returns the final line that still fits", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-search-budget-")));
  const root = path.join(home, "scope");
  const fileLimit = 512 * 1024;
  const budget = 64 * 1024 * 1024;
  // Timeouts have separate coverage. Isolate the byte limit from machine speed.
  const clock = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation(() => new AbortController().signal);
  try {
    await mkdir(root);
    const env = {
      ...checkoutEnvironment(),
      GIT_CONFIG_COUNT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: os.devNull,
    };
    execFileSync("git", ["init", "-q", "--template=", root], { env });
    execFileSync("git", ["-C", root, "config", "--local", "core.excludesFile", os.devNull], {
      env,
    });
    const growing = path.join(root, "000.log");
    const filler = path.join(home, "filler");
    await writeFile(growing, Buffer.alloc(fileLimit));
    await writeFile(filler, Buffer.alloc(fileLimit));
    // Git lists these in name order. The links each count as a separate search path
    // without requiring 63 MiB of distinct fixture data on disk.
    for (let i = 1; i <= 126; i++) await link(filler, path.join(root, String(i).padStart(3, "0")));
    const tail = "\nSearchMarker";
    await writeFile(path.join(root, "127.txt"), "x".repeat(fileLimit - 1 - tail.length) + tail);
    await writeFile(path.join(root, "128.txt"), "SearchMarker");
    let totalRead = 0;
    let appended = false;
    readObserver.maxChunk = Infinity;
    readObserver.afterRead = async (file, count) => {
      totalRead += count;
      if (file === growing && !appended && count > 0) {
        appended = true;
        await appendFile(growing, "x");
      }
    };
    const operation = createViewerOperation({ home }, Buffer.alloc(32));
    const result = await operation({
      op: "content-search",
      context: { root, selected: null, diffMode: false },
      query: "SearchMarker",
    });
    expect(appended).toBe(true);
    expect(totalRead).toBe(budget);
    expect(result).toMatchObject({
      truncated: true,
      results: [{ displayPath: "127.txt", line: 2, snippet: "SearchMarker" }],
    });
  } finally {
    clock.mockRestore();
    readObserver.maxChunk = 3;
    readObserver.afterRead = undefined;
    await rm(home, { recursive: true, force: true });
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
