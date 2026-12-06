import type { Theme } from "./theme.js";

export interface ViewContext {
  root: string | null;
  selected: string | null;
  diffMode: boolean;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export interface LineLocation {
  from: number;
  to: number;
}
const isViewLine = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export function readLineLocation(value: unknown): LineLocation | undefined {
  if (!isRecord(value)) return;
  const { from, to } = value;
  return isViewLine(from) && isViewLine(to) && from <= to ? { from, to } : undefined;
}

export function readViewContext(value: unknown): ViewContext | undefined {
  if (!isRecord(value)) return;
  const { root, selected, diffMode } = value;
  if (
    (root === null || typeof root === "string") &&
    (selected === null || typeof selected === "string") &&
    typeof diffMode === "boolean"
  )
    return { root, selected, diffMode };
  return undefined;
}

export const diffStages = ["unstaged", "staged"] as const;
export type Stage = (typeof diffStages)[number];
export const isStage = (value: unknown): value is Stage =>
  diffStages.some((stage) => stage === value);
export const isStageList = (value: unknown): value is Stage[] =>
  Array.isArray(value) && value.length <= diffStages.length && value.every(isStage);
export type FileAction = "reveal" | "edit" | "open-folder";

export const treeFilterKeys = ["excludeGit", "excludeIgnored", "changedOnly"] as const;
export type TreeFilters = Record<(typeof treeFilterKeys)[number], boolean>;

export interface TreeFilterState {
  applied: TreeFilters;
  unavailable: Partial<Record<keyof TreeFilters, string>>;
}

export type ExternalKind = "html" | "pdf";
export type SelectedFile = {
  id: string;
  name: string;
  path?: string;
  externalKind?: ExternalKind | null;
  deleted?: boolean;
};

export interface State {
  root: { id: string; name: string; displayPath: string; canParent: boolean } | null;
  selected: SelectedFile | null;
  pendingSelection?: string;
  diffMode: boolean;
  /** A one-time opening hint, only for this response's selected file. */
  location?: LineLocation;
}

/** Check one navigation reply, not a (potentially large) tree listing. */
export function isNavigationState(value: unknown): value is State {
  if (!isRecord(value)) return false;
  const { root, selected, diffMode, pendingSelection, location } = value;
  return (
    (root === null ||
      (isRecord(root) &&
        typeof root["id"] === "string" &&
        typeof root["name"] === "string" &&
        typeof root["displayPath"] === "string" &&
        typeof root["canParent"] === "boolean")) &&
    (selected === null ||
      (isRecord(selected) &&
        typeof selected["id"] === "string" &&
        typeof selected["name"] === "string" &&
        (selected["path"] === undefined || typeof selected["path"] === "string") &&
        (selected["deleted"] === undefined || typeof selected["deleted"] === "boolean") &&
        (selected["externalKind"] == null ||
          selected["externalKind"] === "html" ||
          selected["externalKind"] === "pdf"))) &&
    typeof diffMode === "boolean" &&
    (pendingSelection === undefined || typeof pendingSelection === "string") &&
    (location === undefined || readLineLocation(location) !== undefined)
  );
}

export interface Entry extends SelectedFile {
  path: string;
  directory: boolean;
  deleted: boolean;
  symlink: boolean;
  changed: boolean;
  ignored?: boolean;
}

export type TreeGitStatus = "pending" | "ready" | "unavailable" | "error";
export type TreeListOptions = TreeFilters & { phase?: "plain" };
export interface TreeStatus {
  filters: TreeFilterState;
  git?: TreeGitStatus;
  gitMessage?: string;
  selected?: SelectedFile | null;
}
export interface TreeListing<E extends Entry = Entry> extends TreeStatus {
  entries: E[];
}
export const viewerRequestByteLimit = 16 * 1024;
export const treeBatchLimit = 32;
export const expansionRowLimit = 4000;
export type FolderListing = { entries: Entry[] } | { error: string } | { limited: true };
export interface TreeBatch extends TreeStatus {
  folders: Record<string, FolderListing>;
}
export type DeletedTreeEntry = Pick<Entry, "id" | "name" | "directory">;
export type TreeGitFolder =
  | { changedIds: string[]; deleted: DeletedTreeEntry[]; ignoredIds?: string[] }
  | { error: string }
  | { limited: true };
export interface TreeGit extends TreeStatus {
  git: Exclude<TreeGitStatus, "pending">;
  folders: Record<string, TreeGitFolder>;
}
export type TreeSearch = TreeListing<Entry & { displayPath: string }> & { truncated: boolean };
// Count original Unicode code points before case folding; the input limit stays in UTF-16 units.
export function hasTwoSearchCharacters(trimmed: string): boolean {
  const characters = trimmed[Symbol.iterator]();
  characters.next();
  return characters.next().done !== true;
}

export interface HeaderSearch {
  results: { id: string; name: string; displayPath: string; directory: boolean }[];
  truncated: boolean;
}

export interface ContentSearch {
  /** The selected root itself is outside the full-text search policy. No files were scanned. */
  skipped?: "excluded-root";
  results: { id: string; displayPath: string; line: number; snippet: string }[];
  truncated: boolean;
}

export interface Content {
  relativePath?: string;
  mime: string;
  binary: boolean;
  text: string;
  data: string;
}
const rasterMimes = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
]);
export const isRasterMime = (mime: string) => rasterMimes.has(mime);
export type Resource = Pick<Content, "mime" | "data">;

export interface GitDiff {
  recheckStages?: true;
  before: string;
  after: string;
  binary: boolean;
  message?: string;
  notice?: string;
}

export interface DiffStages {
  // When Git lists an unreadable comparison, retain its candidacy without enabling it.
  candidates?: Stage[];
  stages: Stage[];
  message?: string;
}

export interface Launch {
  target?: string;
  diffMode?: boolean;
}

type Operation<Input, Output> = { input: Input; output: Output };
type Empty = Record<string, never>;
type Target = { id: string };
type Done = { ok: true };

type ViewerOperations = {
  connect: Operation<
    Empty,
    { token: string; target?: string; diff: boolean; location?: LineLocation }
  >;
  state: Operation<Launch, State>;
  refresh: Operation<Empty, State>;
  home: Operation<Empty, State>;
  parent: Operation<Empty, State>;
  top: Operation<Target, State>;
  openEntry: Operation<Target, State>;
  search: Operation<{ query: string }, HeaderSearch>;
  "content-search": Operation<{ query: string }, ContentSearch>;
  openSearch: Operation<Target & { location?: LineLocation }, State>;
  list: Operation<Target & TreeListOptions, TreeListing>;
  "list-batch": Operation<{ ids: string[] } & TreeListOptions, TreeBatch>;
  "tree-git": Operation<{ ids: string[]; excludeGit: boolean }, TreeGit>;
  "tree-search": Operation<{ query: string } & TreeFilters, TreeSearch>;
  "create-entry": Operation<Target & { name: string; directory: boolean }, Done>;
  "delete-entry": Operation<Target & { directory: boolean }, Done>;
  read: Operation<Target, Content>;
  resource: Operation<Target & { reference: string }, Resource>;
  "diff-stages": Operation<Target, DiffStages>;
  diff: Operation<Target & { stage: Stage; knownCandidates?: Stage[] }, GitDiff>;
  preferences: Operation<Empty, { theme?: Theme }>;
  "set-theme": Operation<{ theme: Theme }, { theme: Theme }>;
  external: Operation<Target & { expectedKind?: ExternalKind }, Done>;
} & Record<FileAction, Operation<Target, Done>>;

export type ViewerOperation = keyof ViewerOperations;
export type ViewerInput<K extends ViewerOperation> = ViewerOperations[K]["input"];
/** A received field may be missing or invalid until its owning operation validates it. */
export type ReceivedInput<K extends ViewerOperation> = {
  [Field in keyof ViewerInput<K>]?: unknown;
};
export type ViewerOutput<K extends ViewerOperation> = ViewerOperations[K]["output"];
