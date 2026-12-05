import { readFilePrefix } from "./bounded-read.js";
import { missingPath, nodeErrorCode } from "./node-errors.js";
import { isTheme, type Theme } from "../shared/theme.js";
import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { UserError } from "./workspace.js";

const sizeLimit = 8 * 1024;
const settingsFile = "settings.json";
const oversizedMessage =
  "Miruの設定ファイルが大きすぎます（上限 8 KiB）。ホームフォルダー内の .miru/settings.json を別名にしてから、テーマを選び直してください。";
const noFollow = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const sameFile = (a: Stats, b: Stats) => a.ino === b.ino && a.dev === b.dev;
const samePath = (a: string, b: string) => path.relative(a, b) === "";
const unsafe = () =>
  new UserError(
    "Miruの設定にはシンボリックリンクではないユーザー専用のフォルダ・ファイルを使用してください。",
  );

const unavailableHome = () =>
  new UserError(
    "テーマ設定に使うホームフォルダーを開けません。ホームフォルダーの設定を確認し、設定を開き直してください。",
  );

function requireOwner(info: Stats, mask: number) {
  const uid = process.getuid?.();
  // Direct Windows Node uses the profile folder's inherited ACL; POSIX
  // mode and ownership information is available under Linux, WSL and macOS.
  if (uid !== undefined && (uid !== info.uid || (info.mode & mask) !== 0)) throw unsafe();
}

async function pinDirectory(filename: string, visiblePath: string, privateDirectory: boolean) {
  const before = await lstat(filename);
  if (!before.isDirectory())
    throw !privateDirectory && before.isFile() ? unavailableHome() : unsafe();
  requireOwner(before, privateDirectory ? 0o077 : 0o022);
  // A directory descriptor keeps all subsequent writes in this directory
  // even if its original path is exchanged for a symlink (Linux/WSL).
  const handle =
    process.platform === "linux"
      ? await open(filename, constants.O_RDONLY | constants.O_DIRECTORY | noFollow)
      : undefined;
  const directory = handle ? `/proc/self/fd/${handle.fd}` : filename;
  const recheck = async () => {
    const current = await lstat(visiblePath);
    if (
      !current.isDirectory() ||
      !sameFile(before, current) ||
      !samePath(visiblePath, await realpath(directory))
    )
      throw unsafe();
    requireOwner(current, privateDirectory ? 0o077 : 0o022);
  };
  try {
    if (handle && !sameFile(before, await handle.stat())) throw unsafe();
    await recheck();
    return { directory, recheck, close: async () => handle?.close() };
  } catch (error) {
    await handle?.close();
    throw error;
  }
}

async function inSettings<T>(
  home: string,
  create: boolean,
  task: (directory: string, recheck: () => Promise<void>) => Promise<T>,
): Promise<T | undefined> {
  const canonicalHome = await realpath(home).catch((error: unknown) => {
    const code = nodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") throw unavailableHome();
    throw error;
  });
  const root = await pinDirectory(canonicalHome, canonicalHome, false);
  try {
    const directory = path.join(root.directory, ".miru");
    if (create) {
      await root.recheck();
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (nodeErrorCode(error) !== "EEXIST") throw error;
      }
    }
    const settings = await pinDirectory(directory, path.join(canonicalHome, ".miru"), true).catch(
      (error: unknown) => {
        if (!create && nodeErrorCode(error) === "ENOENT") return undefined;
        throw error;
      },
    );
    if (!settings) return undefined;
    try {
      return await task(settings.directory, settings.recheck);
    } finally {
      await settings.close();
    }
  } finally {
    await root.close();
  }
}

function validateSettingsFile(info: Stats) {
  // An already-open handle can have zero links after an atomic replacement.
  if (!info.isFile() || info.nlink > 1) throw unsafe();
  requireOwner(info, 0o077);
  if (info.size > sizeLimit) throw new UserError(oversizedMessage);
}

function absentSettings(error: unknown): undefined {
  if (missingPath(error)) return undefined;
  throw error;
}

async function currentSettings(file: string) {
  const info = await lstat(file).catch(absentSettings);
  if (info) validateSettingsFile(info);
  return info;
}

export async function readPreferences(home: string): Promise<{ theme?: Theme }> {
  return (
    (await inSettings(home, false, async (directory, recheck) => {
      const file = path.join(directory, settingsFile);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!(await currentSettings(file))) return {};
        const handle = await open(file, constants.O_RDONLY | noFollow).catch(absentSettings);
        // Moving settings aside resets the theme, even between lstat and open.
        if (!handle) return {};
        try {
          const info = await handle.stat();
          validateSettingsFile(info);
          await recheck();
          if (process.platform !== "linux") {
            const current = await currentSettings(file);
            if (!current) return {};
            // A concurrent atomic save may have replaced this still-open file.
            // Reopen once rather than restoring the browser default immediately.
            if (!sameFile(current, info)) continue;
          }
          const buffer = await readFilePrefix(handle, sizeLimit + 1, info.size);
          if (buffer.length > sizeLimit) throw new UserError(oversizedMessage);
          try {
            const data: unknown = JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(buffer),
            );
            if (
              data &&
              typeof data === "object" &&
              Object.hasOwn(data, "theme") &&
              "theme" in data &&
              isTheme(data.theme)
            )
              return { theme: data.theme };
          } catch {
            // An invalid optional preference shouldn't prevent using the viewer.
          }
          return {};
        } finally {
          await handle.close();
        }
      }
      return {};
    }).catch((error: unknown) => {
      const code = nodeErrorCode(error);
      if (code === "EACCES" || code === "EPERM")
        throw new UserError(
          "テーマ設定を読み込めませんでした。.miru の設定を読み取れる状態か確認して、設定を開き直してください。",
        );
      if (code === "EIO")
        throw new UserError(
          "テーマ設定の読み取り中にストレージエラーが発生しました。.miru があるストレージの状態を確認し、設定を開き直してください。",
        );
      throw error;
    })) ?? {}
  );
}

export async function setThemePreference(home: string, theme: unknown): Promise<{ theme: Theme }> {
  if (!isTheme(theme)) throw new UserError("テーマは light または dark を指定してください。");
  const settings = { theme };
  await inSettings(home, true, async (directory, recheck) => {
    const file = path.join(directory, settingsFile);
    await currentSettings(file);
    await recheck();
    const temp = path.join(directory, `.settings-${randomBytes(12).toString("hex")}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        if (process.platform !== "linux") {
          await recheck();
          const current = await lstat(temp);
          if (!current.isFile() || !sameFile(current, await handle.stat())) throw unsafe();
        }
        if (process.getuid) await handle.chmod(0o600);
        await handle.writeFile(JSON.stringify(settings) + "\n");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await recheck();
      await currentSettings(file);
      await rename(temp, file);
      await recheck();
    } finally {
      // Never delete a temp location that has been redirected. On Linux the
      // path still names the pinned directory; on other platforms recheck.
      if (process.platform === "linux") await rm(temp, { force: true }).catch(() => {});
      else
        await recheck()
          .then(() => rm(temp, { force: true }))
          .catch(() => {});
    }
  }).catch((error: unknown) => {
    const code = nodeErrorCode(error);
    if (code === "ENOSPC" || code === "EDQUOT")
      throw new UserError(
        "テーマを保存できませんでした。ホームフォルダーの空き容量または使用量の上限を確認し、もう一度選んでください。",
      );
    if (code === "EACCES" || code === "EPERM" || code === "EROFS")
      throw new UserError(
        "テーマを保存できませんでした。.miru に書き込める状態か確認して、もう一度選んでください。",
      );
    if (code === "EIO")
      throw new UserError(
        "テーマの保存を確認できませんでした。.miru があるストレージの状態を確認し、もう一度選んでください。",
      );
    throw error;
  });
  return settings;
}
