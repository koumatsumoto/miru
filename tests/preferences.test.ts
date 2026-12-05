import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../src/server/server.js";
import { readPreferences, setThemePreference } from "../src/server/preferences.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) };
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-preferences-")));
  roots.push(home);
  const directory = path.join(home, ".miru");
  return { home, directory, file: path.join(directory, "settings.json") };
}

it("uses defaults without creating files and validates an explicit enum before writing", async () => {
  const { home, directory } = await fixture();
  expect(await readPreferences(home)).toEqual({});
  for (const invalid of [null, true, "Dark", "dark\n", { theme: "dark" }])
    await expect(setThemePreference(home, invalid)).rejects.toThrow("light または dark");
  await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

it("names the unavailable HOME rather than the viewed file and recovers at the same location", async () => {
  const { home: parent } = await fixture();
  const home = path.join(parent, "home");
  const message =
    "テーマ設定に使うホームフォルダーを開けません。ホームフォルダーの設定を確認し、設定を開き直してください。";
  const unavailable = async (target: string) => {
    await expect(readPreferences(target)).rejects.toThrow(message);
    await expect(setThemePreference(target, "dark")).rejects.toThrow(message);
  };

  await unavailable(home);
  await expect(lstat(home)).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(home, "keep my file");
  await unavailable(home);
  await unavailable(path.join(home, "child"));
  const original = path.join(parent, "original");
  await rename(home, original);
  await mkdir(home, { mode: 0o700 });
  expect(await readPreferences(home)).toEqual({});
  expect(await setThemePreference(home, "dark")).toEqual({ theme: "dark" });
  expect(await readPreferences(home)).toEqual({ theme: "dark" });
  expect(await readFile(original, "utf8")).toBe("keep my file");
});

it("persists explicit choices only in the supplied HOME, with private permissions", async () => {
  const { home, directory, file } = await fixture();
  const other = await fixture();
  expect(await setThemePreference(home, "dark")).toEqual({ theme: "dark" });
  expect(await readPreferences(home)).toEqual({ theme: "dark" });
  expect(await readPreferences(other.home)).toEqual({});
  expect(await setThemePreference(home, "light")).toEqual({ theme: "light" });
  expect(await readPreferences(home)).toEqual({ theme: "light" });
  expect(await readFile(file, "utf8")).toBe('{"theme":"light"}\n');
  expect(await readdir(directory)).toEqual(["settings.json"]);
  if (process.getuid) {
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect((await lstat(file)).mode & 0o777).toBe(0o600);
  }
});

it("leaves malformed existing JSON untouched until a valid explicit selection", async () => {
  const { home, directory, file } = await fixture();
  await mkdir(directory, { mode: 0o700 });
  for (const contents of ['{"theme":', '{"theme":"system","extra":42}', '["dark"]']) {
    await writeFile(file, contents, { mode: 0o600 });
    expect(await readPreferences(home)).toEqual({});
    expect(await readFile(file, "utf8")).toBe(contents);
  }
  expect(await setThemePreference(home, "light")).toEqual({ theme: "light" });
  expect(await readPreferences(home)).toEqual({ theme: "light" });
});

it("distinguishes a valid replacement character from malformed UTF-8 without rewriting settings", async () => {
  const { home, directory, file } = await fixture();
  await mkdir(directory, { mode: 0o700 });
  for (const [character, expected] of [
    [Buffer.from("\uFFFD"), { theme: "dark" }],
    [Buffer.from([0x80]), {}],
  ] as const) {
    const bytes = Buffer.concat([
      Buffer.from('{"theme":"dark","note":"'),
      character,
      Buffer.from('"}'),
    ]);
    await writeFile(file, bytes, { mode: 0o600 });
    expect(await readPreferences(home)).toEqual(expected);
    expect(await readFile(file)).toEqual(bytes);
  }
});

it("accepts the last legal byte but never reads or overwrites oversized or nonregular preferences", async () => {
  const { home, directory, file } = await fixture();
  await mkdir(directory, { mode: 0o700 });
  const valid = '{"theme":"dark"}'.padStart(8192);
  await writeFile(file, valid, { mode: 0o600 });
  expect(await readPreferences(home)).toEqual({ theme: "dark" });
  const oversized = " " + valid;
  await writeFile(file, oversized, { mode: 0o600 });
  const recovery =
    /8 KiB.+ホームフォルダー内の \.miru\/settings\.json を別名にしてから、テーマを選び直してください/u;
  await expect(readPreferences(home)).rejects.toThrow(recovery);
  await expect(setThemePreference(home, "dark")).rejects.toThrow(recovery);
  expect(await readFile(file, "utf8")).toBe(oversized);
  // Following the diagnostic preserves the original and permits a new explicit preference.
  const backup = path.join(directory, "settings.backup");
  await rename(file, backup);
  expect(await readPreferences(home)).toEqual({});
  expect(await setThemePreference(home, "light")).toEqual({ theme: "light" });
  expect(await readPreferences(home)).toEqual({ theme: "light" });
  expect(await readFile(backup, "utf8")).toBe(oversized);
  await rm(file);
  await mkdir(file);
  await expect(readPreferences(home)).rejects.toThrow("ユーザー専用");
  await expect(setThemePreference(home, "dark")).rejects.toThrow("ユーザー専用");
  expect((await lstat(file)).isDirectory()).toBe(true);
});

it.skipIf(!process.getuid)("does not adopt public settings files or directories", async () => {
  const { home, directory, file } = await fixture();
  await setThemePreference(home, "light");
  await chmod(file, 0o644);
  await expect(readPreferences(home)).rejects.toThrow("ユーザー専用");
  await expect(setThemePreference(home, "dark")).rejects.toThrow("ユーザー専用");
  expect(await readFile(file, "utf8")).toBe('{"theme":"light"}\n');
  await chmod(file, 0o600);
  await chmod(directory, 0o755);
  await expect(readPreferences(home)).rejects.toThrow("ユーザー専用");
  await expect(setThemePreference(home, "dark")).rejects.toThrow("ユーザー専用");
});

it.skipIf(process.platform === "win32")(
  "rejects linked settings directories and files without touching their targets",
  async () => {
    const { home, directory, file } = await fixture();
    const target = await fixture();
    await setThemePreference(target.home, "light");
    await symlink(target.directory, directory, "dir");
    await expect(readPreferences(home)).rejects.toThrow("シンボリックリンク");
    await expect(setThemePreference(home, "dark")).rejects.toThrow("シンボリックリンク");
    expect(await readPreferences(target.home)).toEqual({ theme: "light" });
    await rm(directory);
    await mkdir(directory, { mode: 0o700 });
    await symlink(target.file, file, "file");
    await expect(readPreferences(home)).rejects.toThrow("シンボリックリンク");
    await expect(setThemePreference(home, "dark")).rejects.toThrow("シンボリックリンク");
    expect(await readPreferences(target.home)).toEqual({ theme: "light" });
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
  },
);

it.each(["EACCES", "EPERM"])(
  "offers reopening Settings after a denied preference read (%s) without touching the saved theme",
  async (code) => {
    const { home, file } = await fixture();
    await setThemePreference(home, "dark");
    const original = await readFile(file);
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error("private detail"), { code }));
    await expect(readPreferences(home)).rejects.toThrow(
      "テーマ設定を読み込めませんでした。.miru の設定を読み取れる状態か確認して、設定を開き直してください。",
    );
    expect(await readFile(file)).toEqual(original);
    expect(await readPreferences(home)).toEqual({ theme: "dark" });
  },
);

it.each(["EACCES", "EPERM", "EROFS"])(
  "identifies a denied theme save (%s) without replacing the current setting; a new selection can retry",
  async (code) => {
    const { home, directory, file } = await fixture();
    await setThemePreference(home, "dark");
    const original = await readFile(file);
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error("private detail"), { code }));
    await expect(setThemePreference(home, "light")).rejects.toThrow(
      "テーマを保存できませんでした。.miru に書き込める状態か確認して、もう一度選んでください。",
    );
    expect(await readFile(file)).toEqual(original);
    expect(await readdir(directory)).toEqual(["settings.json"]);
    expect(await setThemePreference(home, "light")).toEqual({ theme: "light" });
    expect(await readPreferences(home)).toEqual({ theme: "light" });
  },
);

it.skipIf(!process.getuid || process.getuid() === 0)(
  "reads an existing theme in a nonwritable settings directory and only saves after write access returns",
  async () => {
    const { home, directory, file } = await fixture();
    await setThemePreference(home, "dark");
    await chmod(directory, 0o500);
    try {
      expect(await readPreferences(home)).toEqual({ theme: "dark" });
      await expect(setThemePreference(home, "light")).rejects.toThrow(/\.miru に書き込める状態/u);
      expect(await readPreferences(home)).toEqual({ theme: "dark" });
      expect(await readdir(directory)).toEqual(["settings.json"]);
      expect(await readFile(file, "utf8")).toBe('{"theme":"dark"}\n');
    } finally {
      await chmod(directory, 0o700);
    }
    expect(await setThemePreference(home, "light")).toEqual({ theme: "light" });
    expect(await readPreferences(home)).toEqual({ theme: "light" });
  },
);

it("reports a storage fault in the settings panel without losing the previous theme", async () => {
  const { home, directory, file } = await fixture();
  await setThemePreference(home, "dark");
  const previous = await readFile(file);
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const server = await startServer({
    home,
    loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
  });
  try {
    const token = await (await fetch(server.url)).text();
    const api = (body: object) =>
      fetch(server.url + "/api", {
        method: "POST",
        headers: {
          Origin: server.url,
          "X-EV-Session": token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const load = () => api({ op: "preferences" });
    const save = () => api({ op: "set-theme", theme: "light" });
    const diskError = Object.assign(new Error("private I/O detail"), { code: "EIO" });
    vi.mocked(open).mockImplementation(async (name, flags, mode) => {
      const handle = await fs.open(name, flags, mode);
      if (typeof name === "string" && path.basename(name) === "settings.json")
        vi.spyOn(handle, "read").mockRejectedValueOnce(diskError);
      if (flags === "wx") vi.spyOn(handle, "sync").mockRejectedValueOnce(diskError);
      return handle;
    });

    const failedRead = await load();
    expect(failedRead.status).toBe(400);
    expect(await failedRead.json()).toEqual({
      error:
        "テーマ設定の読み取り中にストレージエラーが発生しました。.miru があるストレージの状態を確認し、設定を開き直してください。",
    });
    expect((await api({ op: "state", target: home })).status).toBe(200);
    const failedSave = await save();
    expect(failedSave.status).toBe(400);
    expect(await failedSave.json()).toEqual({
      error:
        "テーマの保存を確認できませんでした。.miru があるストレージの状態を確認し、もう一度選んでください。",
    });
    expect(await readFile(file)).toEqual(previous);
    expect(await readdir(directory)).toEqual(["settings.json"]);

    vi.mocked(open).mockImplementation(fs.open);
    expect(await (await load()).json()).toEqual({ theme: "dark" });
    expect(await (await save()).json()).toEqual({ theme: "light" });
    expect(await (await load()).json()).toEqual({ theme: "light" });
  } finally {
    vi.mocked(open).mockReset();
    await server.close();
  }
});

it("uses complete atomic replacements for concurrent writes", async () => {
  const { home, directory } = await fixture();
  await setThemePreference(home, "light");
  await Promise.all(
    Array.from({ length: 16 }, (_, i) => setThemePreference(home, i % 2 ? "dark" : "light")),
  );
  expect(["light", "dark"]).toContain((await readPreferences(home)).theme);
  expect(await readdir(directory)).toEqual(["settings.json"]);
});

it.skipIf(process.platform === "win32")(
  "restores a saved theme when another tab saves that theme during the read",
  async () => {
    const { home, file } = await fixture();
    await setThemePreference(home, "dark");
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const platform = process.platform;
    // Exercise the path without a pinned directory on Linux as well as macOS.
    if (platform === "linux") Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      vi.mocked(open).mockImplementationOnce(async (filename, flags, mode) => {
        const handle = await fs.open(filename, flags, mode);
        try {
          expect(filename).toBe(file);
          const opened = await handle.stat();
          await setThemePreference(home, "dark");
          expect((await lstat(file)).ino).not.toBe(opened.ino);
          return handle;
        } catch (error) {
          await handle.close();
          throw error;
        }
      });

      expect(await readPreferences(home)).toEqual({ theme: "dark" });
    } finally {
      if (platform === "linux") Object.defineProperty(process, "platform", { value: platform });
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "does not follow a live directory replacement during atomic publication",
  async () => {
    const { home, directory } = await fixture();
    const outside = await fixture();
    const original = path.join(home, "moved");
    await setThemePreference(home, "light");
    await setThemePreference(outside.home, "light");
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await fs.rename(directory, original);
      await symlink(outside.directory, directory, "dir");
      await fs.rename(from, to);
    });
    await expect(setThemePreference(home, "dark")).rejects.toThrow("シンボリックリンク");
    expect(await readPreferences(outside.home)).toEqual({ theme: "light" });
    expect(await readdir(outside.directory)).toEqual(["settings.json"]);
    expect(await readdir(original)).toEqual(["settings.json"]);
  },
);
