import { chmod, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { readFilePrefix } from "../src/server/bounded-read";
import { readPublishedDaemon } from "../src/server/daemon-protocol";

// Apply a short-read condition to real, test-owned files. Node callers must
// accept a positive read smaller than the request even before EOF.
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const file = await fs.open(...args);
      return {
        stat: () => file.stat(),
        close: () => file.close(),
        read: (buffer: Buffer, offset: number, length: number, position: number) =>
          file.read(buffer, offset, Math.min(length, 3), position),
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
