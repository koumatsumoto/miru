import "./styles.css";
import {
  readLineLocation,
  type Entry,
  type FileAction,
  type State,
  type TreeFilters,
} from "../shared/viewer-api";
import { isTheme, type Theme } from "../shared/theme";
import { openBrowserTab } from "./tab-session";
import { element, errorMessage, notify, notifyOnCompletion } from "./dom";
import { createTree, type NavigateArgs } from "./tree";
import { createModePreference, externalKind } from "./file-modes";
import { createFilePane, type ReadingLocation } from "./file-pane";
import { createTabView, diffStage, readMode } from "./tab-view";
import { bindTreeFilterControls } from "./tree-filter-controls";
import { currentTheme, setTheme } from "./theme";
import { bindExplorerResize } from "./explorer-resize";
import { bindHeaderSearch, type SearchDestination } from "./header-search";
import { bindDiffNavigation } from "./diff-navigation";

const browserTab = openBrowserTab();
const { api, initialState } = browserTab;
const tab = createTabView(browserTab.restoredView, browserTab.rememberView);
const filePane = createFilePane(api);
const modePreference = createModePreference(() => localStorage);
let busy = true;
// Keep the opened root and the file we can actually show, not the old navigation response.
let opened: { root: State["root"]; file: State["selected"] } | undefined;
let retryListing: (() => Promise<void>) | undefined;
bindExplorerResize(element("explorer-resize"), element("folder-name"));
const stage = element<HTMLSelectElement>("stage");
// Preferences are independent of the current top and remain keyboard-accessible
// while local file navigation temporarily disables workspace commands.
const workspaceControls = ["explorer", "explorer-resize", "diff-options", "content"];
let selecting = false;

function updateFileControls() {
  filePane.updateControls(opened?.file ?? null, busy);
  setExternalBusy();
}
function show(keepContent = false, location?: ReadingLocation) {
  const view = tab.current();
  if (opened && view) void filePane.show(opened.file, view, keepContent, location);
}

let clearGitWarning: (() => void) | undefined;
const tree = createTree(
  api,
  (entry: Entry, keepDiff) => {
    const view = tab.current();
    if (busy || !opened || !view) return;
    setSettings(false);
    opened.file = { ...entry };
    tab.update({
      context: { ...view.context, selected: entry.id },
      mode: keepDiff || view.context.diffMode ? "diff" : modePreference.read(),
    });
    updateFileControls();
    show();
  },
  navigate,
  openFileAction,
  mutateEntry,
  () => (!opened ? retryStartup : retryListing ? retryTree : undefined),
  (restoreExpanded) => renderTree(undefined, undefined, { restoreExpanded }),
  tab.rememberFolder,
  (result, publishNotice) => {
    filters.update(tab.current()?.filters, result.filters);
    if (result.gitMessage) clearGitWarning = publishNotice(result.gitMessage);
    else {
      clearGitWarning?.();
      clearGitWarning = undefined;
    }
    const view = tab.current();
    const pending = view?.context.selected;
    const restored = result.selected;
    if (
      !opened ||
      opened.file ||
      !view ||
      !pending ||
      restored === undefined ||
      (restored && restored.id !== pending) ||
      ((!restored || restored.deleted) && result.git !== "ready")
    )
      return;
    opened.file = restored;
    const id = restored?.id ?? null;
    tab.update({ context: { ...view.context, selected: id } });
    updateFileControls();
    if (restored) show();
    return id;
  },
  (wasDeleted) => {
    const file = opened?.file;
    const view = tab.current();
    if (!opened || !file || file.deleted || !view || !wasDeleted(file)) return;
    opened.file = { ...file, deleted: true, externalKind: null };
    filePane.observeDeletion(opened.file, view);
    updateFileControls();
  },
  (error) => notify(errorMessage(error)),
);
const filters = bindTreeFilterControls(() => busy, renderTree, changeFilter, tree.cancelSearch);
bindDiffNavigation(element("diff-options"), element("content"), element("tree"), tree.changedFiles);

async function renderTree(
  query = filters.query(),
  current = filters.currentQuery(),
  options: { revealFolder?: string; restoreExpanded?: boolean } = {},
) {
  const view = tab.current();
  if (!opened || !view?.filters) return;
  retryListing = undefined;
  try {
    await tree.render(
      opened.root,
      view.context,
      tab.expanded(),
      view.filters,
      query,
      current,
      opened.file ? null : view.context.selected,
      options.restoreExpanded ?? true,
      options.revealFolder,
    );
  } catch (error) {
    if (current()) retryListing = () => renderTree(undefined, undefined, options);
    throw error;
  }
}

async function apply(
  state: State,
  {
    keepMode = false,
    revealFolder,
    searchTerm,
  }: { keepMode?: boolean; revealFolder?: string; searchTerm?: string } = {},
) {
  const { sameFolder, keepContent } = tab.apply(state, keepMode, modePreference.read);
  opened = { root: state.root, file: state.selected };
  const location = state.selected ? readLineLocation(state.location) : undefined;
  if (location) tab.update({ mode: "code" });
  selecting = false;
  updateFileControls();
  filters.reset(sameFolder, revealFolder !== undefined);
  notify("");
  // The reader owns its own pending state. A slow preview cannot disable the tree.
  show(keepContent, location && searchTerm ? { ...location, searchTerm } : location);
  await renderTree(undefined, undefined, revealFolder ? { revealFolder } : {});
}
function setBusy(value: boolean, selectingFile = false) {
  busy = value;
  selecting = selectingFile;
  document.body.setAttribute("aria-busy", String(value));
  headerSearch.setBusy(value);
  for (const id of workspaceControls) element(id).inert = value;
  updateFileControls();
  filters.update(tab.current()?.filters);
  if (!value) filters.resumePendingQuery();
}
async function changeFilter(key: keyof TreeFilters, input: HTMLInputElement) {
  const previous = tab.current()?.filters;
  if (busy || !previous) return;
  filters.invalidate();
  notify("");
  const restoreFocus = document.activeElement === input;
  tab.update({ filters: { ...previous, [key]: input.checked } });
  setBusy(true);
  try {
    await renderTree();
  } catch (error) {
    tab.update({ filters: previous });
    await renderTree().catch(() => {});
    notify(errorMessage(error));
  } finally {
    setBusy(false);
    // The refreshed listing can reject a provisional Git filter as unavailable.
    if (restoreFocus && document.activeElement === document.body)
      (input.disabled ? element("tree-query") : input).focus({ preventScroll: true });
  }
}

function restoreWorkspaceFocus(trigger: Element | null) {
  if (document.activeElement !== document.body) return false;
  if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body)
    trigger.focus();
  if (document.activeElement !== document.body) return false;
  element("folder-name").focus();
  return true;
}

async function retryStartup() {
  if (busy || opened) return;
  const trigger = document.activeElement;
  await initialize();
  restoreWorkspaceFocus(trigger);
}

async function retryTree() {
  const listing = retryListing;
  if (busy || !listing) return;
  const trigger = document.activeElement;
  setBusy(true);
  notify("");
  try {
    await listing();
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
    restoreWorkspaceFocus(trigger);
  }
}

async function navigate(...[op, target]: NavigateArgs | ["openSearch", SearchDestination]) {
  if (busy) return;
  const trigger = document.activeElement;
  const destination = op === "openSearch" ? target : undefined;
  const line = destination?.line;
  const location = line === undefined ? undefined : { from: line, to: line };
  const searchInput = destination ? element<HTMLInputElement>("query") : undefined;
  const searchValue = searchInput?.value;
  setSettings(false);
  setBusy(true, true);
  headerSearch.clear();
  notify("");
  let applied = false;
  try {
    const context = tab.current()?.context;
    const state = await (op === "parent"
      ? api(op, {}, context)
      : op === "openSearch"
        ? api(op, { id: target.id, ...(location && { location }) }, context)
        : api(op, { id: target }, context));
    if (destination && (!state.root || (state.selected === null) !== destination.directory))
      throw new Error("検索結果の種類が変わりました。もう一度検索してください。");
    // The new top is already selected even if loading its ordinary listing fails.
    applied = true;
    await apply(state, location && searchValue ? { searchTerm: searchValue.trim() } : {});
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
  }
  if (applied) {
    // Do not take focus back from another control while navigation was pending.
    const focused = document.activeElement;
    if (focused === document.body || focused === trigger) {
      if (op === "openSearch" && opened?.file) element("content").focus({ preventScroll: true });
      else element("folder-name").focus();
    }
  } else if (searchInput && searchValue !== undefined) {
    // On failure keep the query available without starting another search.
    if (document.activeElement === document.body) searchInput.focus();
    searchInput.value = searchValue;
  } else restoreWorkspaceFocus(trigger);
}
const pendingFileActions = new Set<string>();
async function openFileAction(op: FileAction, id: string) {
  const context = tab.current()?.context;
  if (busy || !opened || !context) return;
  const key = JSON.stringify([context.root, id, op]);
  if (pendingFileActions.has(key)) return;
  pendingFileActions.add(key);
  const workspace = opened;
  const finish = notifyOnCompletion();
  try {
    await api(op, { id }, context);
    if (workspace === opened)
      finish(
        {
          edit: "テキストエディターで開きました。",
          reveal: "ファイルの場所を表示しました。",
          "open-folder": "ファイルマネージャーでフォルダを表示しました。",
        }[op],
      );
  } catch (error) {
    if (workspace === opened) finish(errorMessage(error));
  } finally {
    pendingFileActions.delete(key);
  }
}
const settingsToggle = element<HTMLButtonElement>("settings-toggle");
const settingsPanel = element("settings-panel");
const settingsTitle = element("settings-title");
const themeFields = element<HTMLFieldSetElement>("theme");
const themeMessage = element("theme-message");
let pendingTheme: symbol | "save" | undefined;
let themeNeedsRetry = false;
element("version-value").textContent = __MIRU_VERSION__;

function setSettings(open: boolean, focus = false) {
  settingsPanel.hidden = !open;
  element("file-pane").hidden = open;
  settingsToggle.setAttribute("aria-expanded", String(open));
  if (focus) (open ? settingsTitle : settingsToggle).focus();
  if (open && themeNeedsRetry && pendingTheme === undefined) void loadTheme();
}
settingsToggle.onclick = () => setSettings(settingsPanel.hasAttribute("hidden"), true);
element("settings-close").onclick = () => setSettings(false, true);
document.querySelector(".skip-link")?.addEventListener("click", () => setSettings(false));
for (const control of [settingsToggle, settingsPanel])
  control.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !settingsPanel.hidden) {
      event.preventDefault();
      setSettings(false, true);
    }
  });

function showSelectedTheme() {
  for (const input of themeFields.querySelectorAll<HTMLInputElement>("input"))
    input.checked = input.value === currentTheme();
}
function applyTheme(theme: Theme) {
  if (theme === currentTheme()) return;
  setTheme(theme);
  if (!opened?.file?.deleted && filePane.needsThemeRefresh()) show();
}
async function loadTheme() {
  // Folder recovery can start before an earlier read or a user save has settled.
  if (pendingTheme === "save") return;
  const read = Symbol();
  pendingTheme = read;
  try {
    const prefs = await api("preferences", {});
    if (pendingTheme !== read) return;
    if (prefs.theme !== undefined) applyTheme(prefs.theme);
    themeNeedsRetry = false;
    themeMessage.textContent = "";
  } catch (error) {
    if (pendingTheme === read) {
      themeNeedsRetry = true;
      themeMessage.textContent = errorMessage(error);
    }
  } finally {
    if (pendingTheme === read) {
      pendingTheme = undefined;
      showSelectedTheme();
    }
  }
}
async function chooseTheme(event: Event) {
  const control = event.target;
  if (
    !(control instanceof HTMLInputElement) ||
    !control.checked ||
    pendingTheme === "save" ||
    (pendingTheme === undefined && !themeNeedsRetry && control.value === currentTheme()) ||
    !isTheme(control.value)
  )
    return;
  pendingTheme = "save";
  let returnFocus = document.activeElement === control;
  const abandonFocus = () => {
    returnFocus = false;
  };
  if (returnFocus) {
    // Disabling a focused radio would drop focus out of the Settings panel.
    settingsTitle.focus();
    settingsTitle.addEventListener("blur", abandonFocus, { once: true });
  }
  themeFields.disabled = true;
  try {
    const prefs = await api("set-theme", { theme: control.value });
    applyTheme(prefs.theme);
    themeNeedsRetry = false;
    themeMessage.textContent = "";
  } catch (error) {
    themeNeedsRetry = true;
    themeMessage.textContent = errorMessage(error);
  } finally {
    pendingTheme = undefined;
    showSelectedTheme();
    themeFields.disabled = false;
    settingsTitle.removeEventListener("blur", abandonFocus);
    if (returnFocus && document.activeElement === settingsTitle) control.focus();
  }
}
// An explicit click also confirms an already-selected fallback while its saved value is unknown.
themeFields.addEventListener("click", (event) => void chooseTheme(event));
themeFields.addEventListener("change", (event) => void chooseTheme(event));
showSelectedTheme();
element("parent").onclick = () => {
  void navigate("parent");
};
async function mutateEntry(entry: Entry, change: { name: string; directory: boolean } | null) {
  if (busy || !opened) return;
  const trigger = document.activeElement;
  const restoreFolderFocus = tree.retainFolderFocus(trigger, change ? "folder" : "parent");
  let refreshed = false;
  const context = tab.current()?.context;
  setBusy(true, true);
  headerSearch.clear();
  let failure: string | undefined;
  const success = change
    ? `「${change.name}」を追加しました。`
    : `「${entry.name}」を削除しました。`;
  try {
    try {
      if (change) await api("create-entry", { id: entry.id, ...change }, context);
      else await api("delete-entry", { id: entry.id, directory: entry.directory }, context);
    } catch (error) {
      failure = errorMessage(error);
      // A failed recursive deletion may already have removed some children.
      if (change || !entry.directory) throw error;
    }
    const state = await api("refresh", {}, context);
    await apply(state, { keepMode: true, ...(change ? { revealFolder: entry.path } : {}) });
    refreshed = true;
    notify(failure ?? success);
  } catch (error) {
    notify(failure ?? `${success}表示の更新に失敗しました。${errorMessage(error)}`);
  } finally {
    setBusy(false);
    const usedHeading = restoreWorkspaceFocus(trigger);
    if (usedHeading && refreshed) restoreFolderFocus?.();
  }
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-mode]"))
  button.onclick = () => {
    if (busy || !opened?.file) return;
    const mode = readMode(button.dataset["mode"]);
    if (!mode || !filePane.supports(mode)) return;
    modePreference.write(mode);
    tab.update({ mode });
    // Don't abandon a pending source location by restarting the same render.
    if (filePane.isShowing(mode)) return;
    updateFileControls();
    show();
  };
stage.onchange = () => {
  if (busy || !opened?.file) return;
  tab.update({ stage: diffStage(stage.value) });
  show();
};
const openingExternals = new Set<string>();
const externalButton = element<HTMLButtonElement>("external");
function externalSelection() {
  const entry = opened?.file ?? null;
  const context = tab.current()?.context;
  const expectedKind = externalKind(entry);
  if (!entry || !context || !expectedKind) return;
  return {
    entry,
    context,
    expectedKind,
    key: JSON.stringify([context.root, entry.id, expectedKind]),
  };
}
function setExternalBusy() {
  const selection = externalSelection();
  externalButton.disabled = selecting || (!!selection && openingExternals.has(selection.key));
}
externalButton.onclick = async () => {
  const selection = externalSelection();
  if (!selection || selecting || openingExternals.has(selection.key)) return;
  const { entry, context, expectedKind, key } = selection;
  const isCurrent = () => !selecting && opened?.file === entry && externalSelection()?.key === key;
  const finish = notifyOnCompletion();
  openingExternals.add(key);
  setExternalBusy();
  try {
    await api("external", { id: entry.id, expectedKind }, context);
    if (isCurrent()) finish("既定のアプリに開くよう依頼しました。");
  } catch (error) {
    if (isCurrent()) finish(errorMessage(error));
  } finally {
    openingExternals.delete(key);
    setExternalBusy();
    if (isCurrent() && document.activeElement === document.body && !externalButton.disabled)
      externalButton.focus();
  }
};
const headerSearch = bindHeaderSearch({
  form: element("search-form"),
  query: element("query"),
  panel: element("search-panel"),
  paths: element("search-paths"),
  contents: element("search-contents"),
  summary: element("search-summary"),
  results: element("results"),
  loading: element("search-loading"),
  isBusy: () => busy,
  search: (query, signal) => api("search", { query }, tab.current()?.context, signal),
  searchContents: (query, signal) =>
    api("content-search", { query }, tab.current()?.context, signal),
  open: (destination) => navigate("openSearch", destination),
  notify,
});
async function initialize() {
  setBusy(true, true);
  try {
    const state = initialState();
    // Preferences may arrive after the first file. Its pane already observes theme changes.
    void loadTheme();
    await apply(await state, { keepMode: true });
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
  }
}
void initialize();
