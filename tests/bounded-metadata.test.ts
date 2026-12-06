import {
  appendFile,
  mkdtemp,
  open,
  rm,
  truncate,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { readFilePrefix } from "../src/server/bounded-read";

async function withRecord(
  content: string,
  check: (name: string, file: FileHandle, observedSize: number) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "miru-metadata-"));
  try {
    const name = path.join(directory, "record");
    await writeFile(name, content);
    const file = await open(name, "r");
    try {
      await check(name, file, (await file.stat()).size);
    } finally {
      await file.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it("reads small metadata without reserving its maximum allowed size, including stale size after truncation", async () => {
  const content = '{"theme":"dark"}\n';
  const capacity = 8192 + 1;
  await withRecord(content, async (name, file, size) => {
    const result = await readFilePrefix(file, capacity, size);
    expect(result).toEqual(Buffer.from(content));
    expect(result.buffer.byteLength).toBeLessThanOrEqual(size + 1);
    await truncate(name, 0);
    expect(await readFilePrefix(file, capacity, size)).toHaveLength(0);
  });
});

it("reads all bytes added after stat up to the limit and preserves the sentinel when exceeded", async () => {
  await withRecord("", async (name, file, size) => {
    const data = Buffer.from("東京");
    const capacity = data.length + 1;
    await appendFile(name, data);
    expect(await readFilePrefix(file, capacity, size)).toEqual(data);
    await appendFile(name, "xy");
    expect(await readFilePrefix(file, capacity, size)).toEqual(Buffer.from("東京x"));
    expect(await readFilePrefix(file, 0, size)).toHaveLength(0);
  });
});

it("keeps source bytes and the single overflow marker across several buffer expansions", async () => {
  await withRecord("", async (name, file, size) => {
    const content = Buffer.from("あいう".repeat(2200));
    await appendFile(name, content);
    for (const cap of [8192, 16_385, content.length, content.length + 1]) {
      const prefix = await readFilePrefix(file, cap, size);
      expect(prefix.equals(content.subarray(0, cap))).toBe(true);
      expect(prefix.buffer.byteLength).toBeLessThanOrEqual(cap);
    }
  });
});
