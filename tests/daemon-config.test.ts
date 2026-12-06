import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { residentStatus, stopResident } from "../src/server/daemon-client";
import { residentPort } from "../src/server/daemon-protocol";

afterEach(() => vi.unstubAllEnvs());

it.each([
  [undefined, 41_783],
  ["1024", 1024],
  ["19100", 19_100],
  ["65535", 65_535],
] as const)("uses the documented default or explicit fixed port (%j)", (value, port) => {
  vi.stubEnv("MIRU_PORT", value);
  expect(residentPort()).toBe(port);
});

it.each(["", "0", "1023", "65536", "01024", " 1024", "1024\n", "+1024", "1e4", "0x400"])(
  "rejects a fixed-port setting outside the supported decimal range or format (%j)",
  (value) => {
    vi.stubEnv("MIRU_PORT", value);
    expect(residentPort).toThrow("MIRU_PORT は 1024〜65535 の固定ポートを指定してください。");
  },
);

it("keeps the running fixed port unless an explicit setting is invalid or requests another port", () => {
  vi.stubEnv("MIRU_PORT", undefined);
  expect(residentPort(19100)).toBe(19100);
  vi.stubEnv("MIRU_PORT", "19100");
  expect(residentPort(19100)).toBe(19100);
  vi.stubEnv("MIRU_PORT", "19101");
  expect(() => residentPort(19100)).toThrow("miru stop");
  vi.stubEnv("MIRU_PORT", "0");
  expect(() => residentPort(19100)).toThrow("1024〜65535");
});

it.skipIf(process.getuid === undefined)(
  "explains an overlong runtime directory without creating it or opening a control socket",
  async () => {
    const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-runtime-config-")));
    const directory = path.join(parent, "日本語の一時ディレクトリ".repeat(4));
    try {
      vi.stubEnv("MIRU_RUNTIME_DIR", directory);
      await expect(residentStatus()).rejects.toThrow(
        "MIRU_RUNTIME_DIR is too long for a Unix socket; choose a shorter path.",
      );
      await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.getuid === undefined)(
  "reports stopped without creating runtime state on a first status check or after a restart",
  async () => {
    const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "ms-")));
    try {
      const directory = path.join(parent, "run");
      vi.stubEnv("MIRU_RUNTIME_DIR", directory);
      await expect(residentStatus()).resolves.toBeUndefined();
      expect(await readdir(parent)).toEqual([]);

      vi.stubEnv("MIRU_RUNTIME_DIR", path.join(directory, "viewer"));
      await expect(residentStatus()).resolves.toBeUndefined();
      expect(await readdir(parent)).toEqual([]);

      await mkdir(directory, { mode: 0o700 });
      await chmod(directory, 0o755);
      await expect(residentStatus()).rejects.toThrow("0700");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.getuid === undefined)(
  "stops idempotently after restart and still clears saved browser access from an existing runtime",
  async () => {
    const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "ms-")));
    try {
      const directory = path.join(parent, "run");
      vi.stubEnv("MIRU_RUNTIME_DIR", path.join(directory, "viewer"));
      await expect(stopResident()).resolves.toBe(false);
      expect(await readdir(parent)).toEqual([]);

      vi.stubEnv("MIRU_RUNTIME_DIR", directory);
      await expect(stopResident()).resolves.toBe(false);
      expect(await readdir(parent)).toEqual([]);

      await mkdir(directory, { mode: 0o700 });
      await writeFile(path.join(directory, "browser.key"), "previous session", { mode: 0o600 });
      await expect(stopResident()).resolves.toBe(false);
      expect(await readdir(directory)).toEqual([]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  },
);
