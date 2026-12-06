import { missingPath, missingPathComponent, nodeErrorCode } from "./node-errors.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";

export class UserError extends Error {}

export const pathTooLongMessage =
  "名前またはパスが長すぎます。短い名前または浅いフォルダを選んでください。";

const unresolvedLinkMessage =
  "シンボリックリンクを解決できません。リンクの循環や段数を確認してください。";

export function explicitTargetError(reason: unknown): UserError | undefined {
  const code = nodeErrorCode(reason);
  if (code === "ELOOP") return new UserError(unresolvedLinkMessage);
  if (code === "ENAMETOOLONG") return new UserError(pathTooLongMessage);
  if (code === "ENOTDIR")
    return new UserError("指定したパスにフォルダではない項目があります。パスを確認してください。");
  if (code === "ENOENT")
    return new UserError("指定されたファイル・フォルダが見つかりません。パスを確認してください。");
  if (code === "EACCES" || code === "EPERM")
    return new UserError("指定されたファイル・フォルダを開く権限がありません。");
  return undefined;
}

export const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
export function isNormalizedAbsolutePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.includes("\0") &&
    path.isAbsolute(value) &&
    path.resolve(value) === value
  );
}

export function absolutePath(value: unknown): string {
  if (!isNormalizedAbsolutePath(value))
    throw new UserError("正規化された絶対パスを指定してください。");
  return value;
}

// One request, never a browser session. An ID carries a relative path and a
// MAC bound to its kind and canonical root; there is no process-local ID map
// to mix tabs, expire, or lose on a successful daemon handover.
export class Workspace {
  root: string | null = null;
  selected: string | null = null;
  readonly home: string;
  readonly #key: Buffer;
  constructor(home: string, key: Buffer = randomBytes(32)) {
    this.home = home;
    this.#key = key;
  }
  #mac(kind: "entry" | "search", root: string, data: string): string {
    return createHmac("sha256", this.#key)
      .update(`miru-id-v1\0${kind}\0${root}\0${data}`)
      .digest("base64url");
  }
  #encode(kind: "entry" | "search", root: string, target: string): string {
    const data = Buffer.from(path.relative(root, target)).toString("base64url");
    return `${data}.${this.#mac(kind, root, data)}`;
  }
  #decode(kind: "entry" | "search", root: string, id: unknown): string {
    const match = typeof id === "string" ? /^([\w-]*)\.([\w-]{43})$/u.exec(id) : null;
    const data = match?.[1],
      signature = match?.[2];
    if (
      data === undefined ||
      signature === undefined ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(this.#mac(kind, root, data)))
    )
      throw new UserError("この項目は表示範囲から外れました。ページを再読み込みしてください。");
    const target = path.resolve(root, Buffer.from(data, "base64url").toString("utf8"));
    if (!inside(root, target)) throw new UserError("表示範囲外のパスです。");
    return target;
  }
  #openedRoot(): string {
    if (!this.root) throw new UserError("先にフォルダを開いてください。");
    return this.root;
  }
  id(target: string): string {
    return this.#encode("entry", this.#openedRoot(), target);
  }
  entryPath(id: unknown): string {
    return this.#decode("entry", this.#openedRoot(), id);
  }
  searchId(root: string, target: string): string {
    return this.#encode("search", root, target);
  }
  searchPath(root: string, id: unknown): string {
    return this.#decode("search", root, id);
  }
  async open(
    target: string,
    boundary?: string,
    kind?: "directory" | "canonical-directory",
  ): Promise<void> {
    const changed = () => new UserError("フォルダが変わりました。ページを再読み込みしてください。");
    const stillPresent = (error: unknown): never => {
      if (kind && missingPathComponent(error)) throw changed();
      throw error;
    };
    const resolved = await realpath(target).catch(stillPresent);
    if (kind === "canonical-directory" && path.resolve(resolved) !== target) throw changed();
    if (boundary && !inside(boundary, resolved)) throw new UserError("表示範囲外のパスです。");
    const info = await stat(resolved).catch(stillPresent);
    if (kind && !info.isDirectory()) throw changed();
    if (!info.isDirectory() && !info.isFile())
      throw new UserError("通常のファイル・フォルダだけを開けます。");
    this.root = info.isDirectory() ? resolved : path.dirname(resolved);
    this.selected = info.isFile() ? resolved : null;
  }
  async openHome(): Promise<void> {
    await this.open(this.home);
  }
  // The UI sends back a *canonical* root, not a new launch target. Don't
  // silently rebase a tab if its former root was replaced with a symlink.
  async restoreRoot(root: string): Promise<void> {
    const changed = (cause?: unknown) =>
      new UserError(
        "表示中のフォルダが変わりました。ターミナルから miru <path> で開き直してください。",
        { cause },
      );
    try {
      const actual = await realpath(absolutePath(root));
      if (path.relative(root, actual) !== "" || !(await stat(actual)).isDirectory())
        throw changed();
      this.root = actual;
    } catch (error) {
      if (missingPathComponent(error)) throw changed(error);
      if (nodeErrorCode(error) === "ELOOP") throw new UserError(unresolvedLinkMessage);
      throw error;
    }
  }
  async resolve(id: unknown, missing = false): Promise<string> {
    return this.#resolveEntry(id, missing ? "allow-missing" : "required");
  }
  async resolveGitFile(id: unknown): Promise<string> {
    return this.#resolveEntry(id, "git-file");
  }
  async #resolveEntry(
    id: unknown,
    mode: "required" | "allow-missing" | "git-file",
  ): Promise<string> {
    const root = this.#openedRoot();
    const target = this.#decode("entry", root, id);
    const gitFile = mode === "git-file";
    const absent = (reason: unknown) =>
      missingPath(reason) || (gitFile && nodeErrorCode(reason) === "ENOTDIR");
    const stale = () => new UserError("この項目は見つかりません。ページを再読み込みしてください。");
    try {
      const actual = await realpath(target);
      if (!inside(root, actual))
        throw new UserError(
          "このシンボリックリンクは表示範囲外です。対象をCLIから直接指定してください。",
        );
      return actual;
    } catch (error) {
      if (nodeErrorCode(error) === "ELOOP") throw new UserError(unresolvedLinkMessage);
      if (mode !== "required" && absent(error)) {
        let blocked = nodeErrorCode(error) === "ENOTDIR";
        // A broken link is still an entry, not a Git-deleted file.
        const entry = await lstat(target).catch((entryError: unknown) => {
          if (!absent(entryError)) throw entryError;
          blocked ||= nodeErrorCode(entryError) === "ENOTDIR";
          return null;
        });
        if (entry) throw new UserError("この項目は安全に確認できません。");
        // Check the closest existing ancestor itself, not just its resolved destination.
        // A regular file at that exact path can prevent access to an old Git file below it.
        let parent = path.dirname(target);
        for (;;) {
          try {
            const info = await lstat(parent);
            const actual = await realpath(parent);
            if (
              (!info.isDirectory() && !(gitFile && info.isFile())) ||
              !inside(root, actual) ||
              path.relative(parent, actual) !== ""
            )
              throw new UserError("表示範囲外のパスです。");
            if (blocked && info.isDirectory()) throw stale();
            break;
          } catch (parentError) {
            if (!absent(parentError)) throw parentError;
            blocked ||= nodeErrorCode(parentError) === "ENOTDIR";
            const next = path.dirname(parent);
            if (next === parent) throw new UserError("このパスは利用できません。");
            parent = next;
          }
        }
        return target;
      }
      if (missingPathComponent(error)) throw stale();
      throw error;
    }
  }
  async parent(from = this.#openedRoot()): Promise<void> {
    let top = absolutePath(from);
    try {
      await this.restoreRoot(top);
      // Keep the canonical spelling when the folder still exists, including on Windows.
      top = this.#openedRoot();
    } catch (error) {
      if (!(error instanceof UserError) || !missingPath(error.cause)) throw error;
      // Only a vanished folder may fall back to its saved path’s direct parent.
    }
    await this.open(path.dirname(top), undefined, "canonical-directory");
  }
  async top(id: unknown): Promise<void> {
    await this.open(await this.resolve(id), this.#openedRoot(), "directory");
  }
}
