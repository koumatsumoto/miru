import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { residentStatus } from "../src/server/daemon-client";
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
