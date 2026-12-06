import { isUtf8 } from "node:buffer";
import { EventEmitter, once } from "node:events";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { missingPathComponent, nodeErrorCode } from "./node-errors.js";
import { absolutePath, explicitTargetError, Workspace, UserError } from "./workspace.js";
import {
  readContent,
  inspectSelection,
  externalKind,
  mediaType,
  readRegular,
} from "./file/read.js";
import { openSearchResult, searchInRoot } from "./search/paths.js";
import { readDiffStages, readSelectedDiff, unavailableDiff } from "./git/compare.js";
import { contentSearchTimeoutMs, searchContents } from "./content-search.js";
import { localResource } from "./preview-resources.js";
import { createEntry, deleteEntry } from "./entry-mutations.js";
import { listBatch, listTree, filterTree, treeGit } from "./tree-operations.js";
import {
  isRasterMime,
  isStage,
  isStageList,
  readLineLocation,
  readViewContext,
  type LineLocation,
  type ReceivedInput,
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
  location?: LineLocation;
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
  const inspected = await inspectSelection(
    workspace,
    workspace.selected ? workspace.id(workspace.selected) : selectedId,
  );
  return {
    root: {
      id: workspace.id(root),
      name: path.basename(root) || root,
      displayPath: root,
      canParent: path.dirname(root) !== root,
    },
    selected: inspected && "file" in inspected ? inspected.file : null,
    ...(inspected && !("file" in inspected) ? { pendingSelection: inspected.id } : {}),
    diffMode,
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
  const bytes = await readRegular(target, workspace.root!).catch((error: unknown) => {
    if (error instanceof UserError) throw error;
    throw new UserError(
      "ファイルを読めません。アクセス権を確認し、ページを再読み込みしてください。",
    );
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

interface OperationRequest<K extends ViewerOperation> {
  workspace: Workspace;
  context: ViewContext | null;
  diffMode: boolean;
  body: ReceivedInput<K>;
  signal: AbortSignal | undefined;
}

type Handlers = {
  [K in Exclude<ViewerOperation, "connect">]: (
    request: OperationRequest<K>,
  ) => Promise<ViewerOutput<K>>;
};

async function comparableFile(workspace: Workspace, id: unknown) {
  const target = await workspace.resolveGitFile(id);
  // Source display may follow a link. Git compares the selected path, not its target.
  return path.relative(workspace.entryPath(id), target) === "" ? target : null;
}

function hasOperation<T extends object>(handlers: T, op: unknown): op is keyof T {
  return typeof op === "string" && Object.hasOwn(handlers, op);
}

// HTTP authenticates the caller before dispatch. Every operation then
// restores and validates its own workspace rather than sharing tab state.
const busySearch = () => new UserError("別の全文検索が処理中です。少し待って再実行してください。");

async function waitForSearchDrain(running: EventEmitter, signal: AbortSignal | undefined) {
  const deadline = AbortSignal.timeout(contentSearchTimeoutMs);
  const until = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    await once(running, "drained", { signal: until });
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) throw busySearch();
    throw error;
  }
}

export function createViewerOperation(options: ViewerOptions, idKey: Buffer) {
  const home = options.home ?? homedir();
  const opener = options.opener ?? openDefaultFile;
  const openFolder = options.directoryOpener ?? openDirectory;
  const reveal = options.revealer ?? revealFile;
  const edit = options.editor ?? editFile;
  let initialLocation =
    options.target && !options.diff ? readLineLocation(options.location) : undefined;
  // These operations can establish a root or run after a saved root disappears.
  const independent = {
    preferences: () => readPreferences(home),
    "set-theme": ({ body }) => setThemePreference(home, body.theme),
    home: async ({ workspace }) => {
      await workspace.openHome();
      return state(workspace, false);
    },
    state: async ({ body, context, workspace, diffMode, signal }) => {
      if (body.target !== undefined || !context?.root) {
        const target = body.target !== undefined ? absolutePath(body.target) : options.target;
        if (target !== undefined)
          await workspace.open(target).catch((error: unknown) => {
            throw explicitTargetError(error) ?? error;
          });
        else await workspace.openHome();
        const result = await state(workspace, diffMode);
        // The foreground server has one launch selection. Only its first
        // authenticated default state can carry the position bound to that file.
        if (body.target !== undefined || context || !initialLocation) return result;
        // A tab that closed while resolving the selection did not receive its line range.
        signal?.throwIfAborted();
        const location = initialLocation;
        initialLocation = undefined;
        return result.selected && !result.diffMode ? { ...result, location } : result;
      }
      await workspace.restoreRoot(context.root);
      return state(workspace, diffMode, context.selected);
    },
  } satisfies Partial<Handlers>;

  let searchOwner: { signal: AbortSignal | undefined } | undefined;
  let runningSearch: EventEmitter | undefined;
  const scoped = {
    search: ({ workspace, body, signal }) =>
      searchInRoot(workspace, typeof body.query === "string" ? body.query : "", signal),
    "content-search": async ({ workspace, body, signal }) => {
      if (searchOwner && !searchOwner.signal?.aborted) throw busySearch();
      const owner = { signal };
      searchOwner = owner;
      try {
        // The browser can submit a replacement before an abandoned inventory or read releases
        // its resources. Reserve one cancellable successor, without running two searches.
        if (runningSearch) await waitForSearchDrain(runningSearch, signal);
        signal?.throwIfAborted();
        const running = new EventEmitter();
        runningSearch = running;
        try {
          return await searchContents(workspace, body.query, signal);
        } finally {
          runningSearch = undefined;
          running.emit("drained");
        }
      } finally {
        if (searchOwner === owner) searchOwner = undefined;
      }
    },
    openSearch: async ({ workspace, body }) => {
      const location = readLineLocation(body.location);
      if (body.location !== undefined && (!location || location.from !== location.to))
        throw new UserError("検索結果の行番号が不正です。");
      await openSearchResult(workspace, body.id, !!location);
      const opened = await state(workspace, false);
      if (!location) return opened;
      // A line result must not become folder navigation if the file changed while opening.
      if (!opened.selected)
        throw new UserError("検索結果の行を開けません。もう一度検索してください。");
      return { ...opened, location };
    },
    refresh: ({ workspace, context, diffMode }) => state(workspace, diffMode, context?.selected),
    openEntry: async ({ workspace, body, diffMode }) => {
      await workspace.open(await workspace.resolve(body.id), workspace.root!);
      return state(workspace, diffMode);
    },
    list: ({ workspace, body, context, signal }) =>
      listTree(workspace, body, context?.selected, signal),
    "list-batch": ({ workspace, body, signal }) => listBatch(workspace, body, signal),
    "tree-git": ({ workspace, body, context, signal }) =>
      treeGit(workspace, body, context?.selected, signal),
    "tree-search": ({ workspace, body, context, signal }) =>
      filterTree(workspace, body, context?.selected, signal),
    parent: async ({ workspace, diffMode }) => {
      await workspace.parent();
      return state(workspace, diffMode);
    },
    top: async ({ workspace, body, diffMode }) => {
      await workspace.top(body.id);
      return state(workspace, diffMode);
    },
    "create-entry": ({ workspace, body }) => createEntry(workspace, body),
    "delete-entry": ({ workspace, body }) => deleteEntry(workspace, body),
    read: async ({ workspace, body, signal }) => {
      try {
        const file = await readContent(await workspace.resolve(body.id), workspace.root!, signal);
        if (file.binary || isRasterMime(file.mime)) return file;
        const relativePath = path.relative(workspace.root!, workspace.entryPath(body.id));
        return { ...file, relativePath: relativePath.split(path.sep).join("/") };
      } catch (error) {
        // An editor can move the file after scope resolution but before opening it.
        if (missingPathComponent(error))
          throw new UserError("この項目は見つかりません。ページを再読み込みしてください。");
        if (nodeErrorCode(error) === "EIO")
          throw new UserError(
            "ファイルの読み取り中にストレージエラーが発生しました。接続や保存先を確認し、再度選んでください。",
          );
        throw error;
      }
    },
    resource: ({ workspace, body, signal }) =>
      localResource(workspace, body.id, body.reference, signal),
    "diff-stages": async ({ workspace, body, signal }) => {
      const target = await comparableFile(workspace, body.id);
      return target === null ? { stages: [] } : readDiffStages(workspace.root!, target, signal);
    },
    diff: async ({ workspace, body, signal }) => {
      if (!isStage(body.stage)) throw new UserError("比較対象を選んでください。");
      const { knownCandidates } = body;
      if (knownCandidates !== undefined && !isStageList(knownCandidates))
        throw new UserError("比較候補が無効です。");
      const target = await comparableFile(workspace, body.id);
      return target === null
        ? unavailableDiff(
            "シンボリックリンク自体の差分は表示できません。リンク先は通常のファイル表示で確認できます。",
          )
        : readSelectedDiff(workspace.root!, target, body.stage, signal, knownCandidates);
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
        info.ino !== original.ino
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

  return async function operation(body: Record<string, unknown>, signal?: AbortSignal) {
    const workspace = new Workspace(home, idKey);
    const { context: rawContext, diffMode: requestedDiff, op } = body;
    const context = tabContext(rawContext);
    if (requestedDiff !== undefined && typeof requestedDiff !== "boolean")
      throw new UserError("表示モードが不正です。");
    const diffMode = context?.diffMode ?? requestedDiff ?? options.diff ?? false;
    const request = { body, workspace, context, diffMode, signal };
    if (hasOperation(independent, op)) return independent[op](request);
    if (!hasOperation(scoped, op)) throw new UserError("不明な操作です。");
    if (!context?.root) throw new UserError("先にフォルダを開いてください。");
    await workspace.restoreRoot(context.root);
    return scoped[op](request);
  };
}
