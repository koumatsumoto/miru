import { isUtf8 } from "node:buffer";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { absolutePath, Workspace, UserError } from "./workspace.js";
import {
  readContent,
  openSearchResult,
  searchInRoot,
  externalKind,
  mediaType,
  readRegular,
} from "./files.js";
import { readDiff, repositoryState } from "./git.js";
import { localResource } from "./preview-resources.js";
import { listBatch, listTree, filterTree } from "./tree-operations.js";
import {
  readViewContext,
  type State,
  type ViewContext,
  type ViewerOperation,
  type ViewerOutput,
} from "../shared/viewer-api.js";
import { readPreferences, setThemePreference } from "./preferences.js";
import { editFile, EditorError, openDefaultFile, openDirectory, revealFile } from "./browser.js";

export interface ViewerOptions {
  target?: string;
  diff?: boolean;
  home?: string;
  opener?: (target: string) => Promise<void>;
  directoryOpener?: (target: string) => Promise<void>;
  revealer?: (target: string) => Promise<void>;
  editor?: (target: string) => Promise<void>;
}

function tabContext(value: unknown): ViewContext | null {
  if (value == null) return null;
  const context = readViewContext(value);
  if (!context)
    throw new UserError("表示情報が不正です。ターミナルから miru <path> で開き直してください。");
  return context;
}
async function state(
  workspace: Workspace,
  diffMode: boolean,
  selectedId?: string | null,
): Promise<State> {
  const root = workspace.root!;
  const { repo, changes, gitMessage } = await repositoryState(root);
  if (selectedId) {
    // A deleted Git file remains selectable in diff mode; a missing file or
    // escaping link must not prevent the rest of a tab from being restored.
    try {
      const target = await workspace.resolve(selectedId, true);
      const info = await lstat(target).catch(() => null);
      if (info?.isFile() || (!info && changes.some((change) => change.path === target)))
        workspace.selected = workspace.entryPath(selectedId);
    } catch {
      /* stale selection */
    }
  }
  let selected: State["selected"] = null;
  if (workspace.selected) {
    const id = workspace.id(workspace.selected);
    const target = await workspace.resolve(id).catch(() => null);
    const info = target && (await lstat(target).catch(() => null));
    selected = {
      id,
      name: path.basename(workspace.selected),
      externalKind: target && info && info.isFile() ? externalKind(target) : null,
    };
  }
  return {
    root: {
      id: workspace.id(root),
      name: path.basename(root) || root,
      displayPath: root,
      canParent: path.dirname(root) !== root,
    },
    selected,
    repository: repo ? path.basename(repo) : null,
    gitMessage,
    diffMode,
    changeCount: changes.length,
  };
}
async function editablePath(workspace: Workspace, id: unknown): Promise<string> {
  const target = await workspace.resolve(id);
  const original = await lstat(target);
  if (!original.isFile()) throw new UserError("通常のファイルを選んでください。");
  const textOnly = () => new UserError("編集できるのはUTF-8のテキストファイルだけです。");
  const mime = mediaType(target);
  if (mime === "application/pdf" || (mime.startsWith("image/") && mime !== "image/svg+xml"))
    throw textOnly();
  const bytes = await readRegular(target, undefined, workspace.root!).catch((error: unknown) => {
    if (error instanceof UserError) throw error;
    throw new UserError("ファイルを読めません。アクセス権を確認し、フォルダを更新してください。");
  });
  if (
    !isUtf8(bytes) ||
    bytes.some((byte) => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)
  )
    throw textOnly();
  // The editor opens the original by path, so revalidate the entry and
  // checked file just before handoff rather than trusting the previous listing.
  const fresh = await workspace.resolve(id);
  const current = await lstat(fresh);
  if (
    fresh !== target ||
    !current.isFile() ||
    original.ino !== current.ino ||
    original.dev !== current.dev ||
    original.size !== current.size ||
    original.mtimeMs !== current.mtimeMs ||
    original.ctimeMs !== current.ctimeMs
  )
    throw new UserError("ファイルが変わりました。更新して再度選んでください。");
  return fresh;
}
async function regularFile(workspace: Workspace, id: unknown) {
  const target = await workspace.resolve(id);
  if (!(await lstat(target)).isFile()) throw new UserError("通常のファイルを選んでください。");
  return target;
}

interface OperationRequest {
  workspace: Workspace;
  context: ViewContext | null;
  diffMode: boolean;
  body: Record<string, unknown>;
}

type Handlers = {
  [K in Exclude<ViewerOperation, "connect">]: (
    request: OperationRequest,
  ) => Promise<ViewerOutput<K>>;
};

function hasOperation<T extends object>(handlers: T, op: unknown): op is keyof T {
  return typeof op === "string" && Object.hasOwn(handlers, op);
}

// HTTP authenticates the caller before dispatch. Every operation then
// restores and validates its own workspace rather than sharing tab state.
export function createViewerOperation(options: ViewerOptions, idKey: Buffer) {
  const home = options.home ?? homedir();
  const opener = options.opener ?? openDefaultFile;
  const openFolder = options.directoryOpener ?? openDirectory;
  const reveal = options.revealer ?? revealFile;
  const edit = options.editor ?? editFile;
  // These operations can establish a root or run after a saved root disappears.
  const independent = {
    preferences: () => readPreferences(home),
    "set-theme": ({ body }) => setThemePreference(home, body.theme),
    home: async ({ workspace }) => {
      await workspace.openHome();
      return state(workspace, false);
    },
    state: async ({ body, context, workspace, diffMode }) => {
      if (body.target !== undefined || !context?.root) {
        const target = body.target !== undefined ? absolutePath(body.target) : options.target;
        if (target !== undefined) await workspace.open(target);
        else await workspace.openHome();
        return state(workspace, diffMode);
      }
      await workspace.restoreRoot(context.root);
      return state(workspace, diffMode, context.selected);
    },
  } satisfies Partial<Handlers>;

  const scoped = {
    search: ({ workspace, body }) =>
      searchInRoot(workspace, typeof body.query === "string" ? body.query : ""),
    openSearch: async ({ workspace, body }) => {
      await openSearchResult(workspace, body.id);
      return state(workspace, false);
    },
    refresh: ({ workspace, context, diffMode }) => state(workspace, diffMode, context?.selected),
    openEntry: async ({ workspace, body, diffMode }) => {
      await workspace.open(await workspace.resolve(body.id), workspace.root!);
      return state(workspace, diffMode);
    },
    list: ({ workspace, body }) => listTree(workspace, body),
    "list-batch": ({ workspace, body }) => listBatch(workspace, body),
    "tree-search": ({ workspace, body }) => filterTree(workspace, body),
    parent: async ({ workspace, diffMode }) => {
      await workspace.parent();
      return state(workspace, diffMode);
    },
    top: async ({ workspace, body, diffMode }) => {
      await workspace.top(body.id);
      return state(workspace, diffMode);
    },
    read: async ({ workspace, body }) =>
      readContent(await workspace.resolve(body.id), workspace.root!),
    resource: ({ workspace, body }) => localResource(workspace, body.id, body.reference),
    diff: async ({ workspace, body }) => {
      if (body.stage !== "staged" && body.stage !== "unstaged")
        throw new UserError("比較対象を選んでください。");
      const target = await workspace.resolve(body.id, true);
      const { repo, changes, gitMessage } = await repositoryState(workspace.root!);
      if (!repo || gitMessage)
        return {
          before: "",
          after: "",
          binary: false,
          message: gitMessage ?? "表示中のフォルダはGit管理外です。",
        };
      return readDiff(repo, target, body.stage, changes, workspace.root!);
    },
    edit: async ({ workspace, body }) => {
      const target = await editablePath(workspace, body.id);
      try {
        await edit(target);
      } catch (error) {
        throw new UserError(
          error instanceof EditorError
            ? error.message
            : "テキストエディターを起動できません。OSの設定を確認してください。",
        );
      }
      return { ok: true };
    },
    "open-folder": async ({ workspace, body }) => {
      const target = await workspace.resolve(body.id);
      if (!(await lstat(target)).isDirectory()) throw new UserError("フォルダを選んでください。");
      try {
        await openFolder(target);
      } catch {
        throw new UserError(
          "フォルダを開けません。ファイルマネージャーが利用できるか確認してください。",
        );
      }
      return { ok: true };
    },
    reveal: async ({ workspace, body }) => {
      const target = await regularFile(workspace, body.id);
      try {
        await reveal(target);
      } catch {
        throw new UserError(
          "ファイルの場所を開けません。ファイルマネージャーが利用できるか確認してください。",
        );
      }
      return { ok: true };
    },
    external: async ({ workspace, body }) => {
      const target = await regularFile(workspace, body.id);
      const kind = externalKind(target);
      const expected = body.expectedKind === undefined ? "html" : body.expectedKind;
      if (!kind || kind !== expected)
        throw new UserError("既定のアプリで開けるのは選択した HTML・PDF ファイルです。");
      const original = await lstat(target);
      const fresh = await regularFile(workspace, body.id);
      const info = await lstat(fresh);
      if (
        !original.isFile() ||
        !info.isFile() ||
        fresh !== target ||
        info.dev !== original.dev ||
        info.ino !== original.ino ||
        externalKind(fresh) !== kind
      )
        throw new UserError("ファイルが変わりました。更新して再度選んでください。");
      try {
        await opener(fresh);
      } catch {
        throw new UserError("既定のアプリを起動できません。OSの設定を確認してください。");
      }
      return { ok: true };
    },
  } satisfies Omit<Handlers, keyof typeof independent>;

  return async function operation(body: Record<string, unknown>) {
    const workspace = new Workspace(home, idKey);
    const context = tabContext(body.context);
    if (body.diffMode !== undefined && typeof body.diffMode !== "boolean")
      throw new UserError("表示モードが不正です。");
    const diffMode = context?.diffMode ?? body.diffMode ?? options.diff ?? false;
    const request = { body, workspace, context, diffMode };
    const op = body.op;
    if (hasOperation(independent, op)) return independent[op](request);
    if (!hasOperation(scoped, op)) throw new UserError("不明な操作です。");
    if (!context?.root) throw new UserError("先にフォルダを開いてください。");
    await workspace.restoreRoot(context.root);
    return scoped[op](request);
  };
}
