import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { ReceivedInput, ViewerOutput } from "../shared/viewer-api.js";
import { directoryName, openDirectory } from "./directory-names.js";
import { nodeErrorCode } from "./node-errors.js";
import { isWindowsFileName } from "./windows-file-name.js";
import { pathTooLongMessage, UserError, type Workspace } from "./workspace.js";

const deletionEntryLimit = 100_000;

function gitMetadata(name: string): boolean {
  const folded = name.toLowerCase();
  if (folded === ".git") return true;
  if (process.platform === "win32")
    return folded.replace(/[. ]+$/u, "") === ".git" || /^git~\d+$/u.test(folded);
  // HFS+ can ignore these Unicode format characters when comparing filenames.
  return (
    process.platform === "darwin" &&
    folded.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu, "") === ".git"
  );
}

function entryName(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value === "." ||
    value === ".." ||
    /[/\\\uD800-\uDFFF]/u.test(value) ||
    value.includes("\0") ||
    (process.platform === "win32" && !isWindowsFileName(value))
  )
    throw new UserError("区切り文字を含まない有効な名前を指定してください。");
  return value;
}

function entryKind(value: unknown): boolean {
  if (typeof value !== "boolean") throw new UserError("項目の種類が不正です。");
  return value;
}

function checkGitPath(target: string) {
  if (target.split(path.sep).some(gitMetadata))
    throw new UserError("Git の管理情報は変更できません。");
}

function directoryChanged() {
  return new UserError("項目が変わりました。ページを再読み込みして選び直してください。");
}

function sameEntry(current: Stats, previous: Stats): boolean {
  return (
    current.dev === previous.dev &&
    current.ino === previous.ino &&
    (current.mode & constants.S_IFMT) === (previous.mode & constants.S_IFMT)
  );
}

async function canonicalDirectory(target: string): Promise<Stats> {
  const info = await lstat(target);
  if (!info.isDirectory() || (await realpath(target)) !== target) throw directoryChanged();
  return info;
}

// Linux can address a child relative to a verified open directory. Elsewhere
// Node exposes only path-based mutations, so recheck the parent before use.
async function inDirectory(
  target: string,
  expected: Stats,
  action: (directory: string) => Promise<void>,
) {
  const current = await canonicalDirectory(target);
  if (!sameEntry(current, expected)) throw directoryChanged();
  if (process.platform !== "linux") return action(target);

  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    if (
      !sameEntry(await handle.stat(), expected) ||
      !sameEntry(await canonicalDirectory(target), expected)
    )
      throw directoryChanged();
    await action(`/proc/self/fd/${handle.fd}`);
  } finally {
    await handle.close();
  }
}

function mutationError(error: unknown, fallback: string): never {
  if (error instanceof UserError) throw error;
  const code = nodeErrorCode(error);
  if (code === "EEXIST") throw new UserError("同じ名前の項目がすでにあります。");
  if (code === "ENOENT" || code === "ENOTDIR" || code === "ENOTEMPTY" || code === "ELOOP")
    throw directoryChanged();
  throw new UserError(fallback);
}

export async function createEntry(
  workspace: Workspace,
  body: ReceivedInput<"create-entry">,
): Promise<ViewerOutput<"create-entry">> {
  const directory = entryKind(body.directory);
  const parent = workspace.entryPath(body.id);
  const name = entryName(body.name);
  checkGitPath(path.join(parent, name));
  let created = false;
  try {
    const expected = await canonicalDirectory(parent);
    await inDirectory(parent, expected, async (folder) => {
      const target = path.join(folder, name);
      if (directory) {
        await mkdir(target);
        created = true;
      } else {
        const file = await open(target, "wx");
        created = true;
        await file.close();
      }
    });
  } catch (error) {
    if (created)
      throw new UserError(
        "項目の作成後に処理が中断されました。再読み込みして結果を確認してください。",
      );
    const code = nodeErrorCode(error);
    if (code === "ENAMETOOLONG") throw new UserError(pathTooLongMessage);
    if (code === "ENOSPC" || code === "EDQUOT")
      throw new UserError(
        "項目を作成できません。保存先の空き容量または使用量の上限を確認し、もう一度お試しください。",
      );
    if (code === "EROFS")
      throw new UserError(
        "保存先が読み取り専用のため、項目を作成できません。書き込めるフォルダを選んでください。",
      );
    mutationError(error, "項目を作成できません。名前とアクセス権を確認してください。");
  }
  return { ok: true };
}

interface Deletion {
  target: string;
  info: Stats;
  parent: Stats;
}

async function planDeletion(entry: Deletion): Promise<Deletion[]> {
  const entries = [entry];
  // Validate the entire subtree before deleting any ordinary contents.
  for (const { target, info } of entries) {
    if (!info.isDirectory()) continue;
    if (!sameEntry(await canonicalDirectory(target), info)) throw directoryChanged();
    for await (const childEntry of await openDirectory(target)) {
      if (entries.length >= deletionEntryLimit)
        throw new UserError("項目が多すぎます。小さなフォルダに分けて削除してください。");
      const name = directoryName(childEntry.name);
      if (name === null)
        throw new UserError("UTF-8 で表示できない名前を含むフォルダは削除できません。");
      if (gitMetadata(name)) throw new UserError("Git の管理情報を含むフォルダは削除できません。");
      const child = path.join(target, name);
      const childInfo = await lstat(child);
      if (childInfo.dev !== entry.info.dev)
        throw new UserError("別のファイルシステムを含むフォルダは削除できません。");
      entries.push({ target: child, parent: info, info: childInfo });
    }
  }
  return entries.reverse();
}

export async function deleteEntry(
  workspace: Workspace,
  body: ReceivedInput<"delete-entry">,
): Promise<ViewerOutput<"delete-entry">> {
  const directory = entryKind(body.directory);
  const target = workspace.entryPath(body.id);
  if (path.relative(workspace.root!, target) === "")
    throw new UserError("表示中のトップは削除できません。");
  checkGitPath(target);
  let removed = false;
  try {
    const parent = await canonicalDirectory(path.dirname(target));
    const info = await lstat(target);
    if (directory ? !info.isDirectory() : !info.isFile()) throw directoryChanged();
    if (info.dev !== parent.dev)
      throw new UserError("別のファイルシステムの項目は削除できません。");
    for (const entry of await planDeletion({ target, parent, info })) {
      await inDirectory(path.dirname(entry.target), entry.parent, async (folder) => {
        const child = path.join(folder, path.basename(entry.target));
        if (!sameEntry(await lstat(child), entry.info)) throw directoryChanged();
        // rmdir rejects a file or link that replaced a directory after validation.
        // unlink removes a link itself and never follows it.
        if (entry.info.isDirectory()) await rmdir(child);
        else await unlink(child);
        removed = true;
      });
    }
  } catch (error) {
    if (removed)
      throw new UserError("削除は途中で止まりました。残っている項目を確認してください。");
    mutationError(error, "項目を削除できません。アクセス権を確認してください。");
  }
  return { ok: true };
}
