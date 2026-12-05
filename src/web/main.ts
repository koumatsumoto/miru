import "./styles.css";
import {
  readLineLocation,
  type Entry,
  type FileAction,
  type LineLocation,
  type State,
  type TreeFilters,
} from "../shared/viewer-api";
import { isTheme, type Theme } from "../shared/theme";
import { openBrowserTab } from "./tab-session";
import { element, errorMessage, notify, notifyOnCompletion } from "./dom";
import { createTree, type NavigateArgs } from "./tree";
import { availableModes, displayMode, externalKind } from "./file-modes";
import { createFilePane } from "./file-pane";
import { createTabView, diffStage, readMode } from "./tab-view";
import { bindTreeFilterControls } from "./tree-filter-controls";
import { currentTheme, setTheme } from "./theme";
import { bindExplorerResize } from "./explorer-resize";
import { bindHeaderSearch } from "./header-search";
import { bindDiffNavigation } from "./diff-navigation";

const browserTab = openBrowserTab();
const { api, initialState } = browserTab;
const tab = createTabView(browserTab.restoredView, browserTab.rememberView);
const filePane = createFilePane(api);
let selected: State["selected"] = null;
let busy = true;
let currentState: State | null = null;
bindExplorerResize(element("explorer-resize"));
const folderClickInterval = element<HTMLSelectElement>("folder-double-click-interval");
const folderClickPreference = "miru.folderDoubleClickInterval";
try {
  const saved = localStorage.getItem(folderClickPreference);
  if (saved && Array.from(folderClickInterval.options).some((option) => option.value === saved))
    folderClickInterval.value = saved;
} catch {
  // The control remains usable for this tab when storage is unavailable.
}
folderClickInterval.onchange = () => {
  try {
    localStorage.setItem(folderClickPreference, folderClickInterval.value);
  } catch {
    // The selected value still applies in this tab.
  }
};
const stage = element<HTMLSelectElement>("stage");
stage.value = tab.current()?.stage ?? "unstaged";
const workspaceControls = [
  "explorer",
  "explorer-resize",
  "diff-options",
  "content",
  "settings-panel",
];
let selecting = false;

function updateFileControls() {
  filePane.updateControls(selected, busy);
  setExternalBusy();
}
function show(keepContent = false, location?: LineLocation) {
  const view = tab.current();
  if (!view) return;
  return filePane.show(selected, view, keepContent, location);
}

let gitWarning: string | undefined;
const tree = createTree(
  api,
  (entry: Entry, keepDiff) => {
    const view = tab.current();
    if (busy || !view) return;
    setSettings(false);
    selected = { ...entry };
    tab.update({
      context: { ...view.context, selected: entry.id },
      mode: keepDiff || view.context.diffMode ? "diff" : "preview",
    });
    updateFileControls();
    void show();
  },
  navigate,
  openFileAction,
  reloadWorkspace,
  tab.rememberFolder,
  () => Number(folderClickInterval.value),
  (result) => {
    filters.update(tab.current()?.filters, result.filters);
    if (result.gitMessage || (gitWarning && element("status").textContent === gitWarning))
      notify(result.gitMessage ?? "");
    gitWarning = result.gitMessage;
    const view = tab.current();
    const pending = currentState?.pendingSelection;
    const restored = result.selected;
    if (
      selected ||
      !pending ||
      !view ||
      view.context.selected !== pending ||
      restored === undefined ||
      (restored && restored.id !== pending) ||
      ((!restored || restored.deleted) && result.git !== "ready")
    )
      return;
    selected = restored;
    const id = restored?.id ?? null;
    tab.update({ context: { ...view.context, selected: id } });
    updateFileControls();
    if (restored) void show();
    return id;
  },
  (id) => {
    const file = selected;
    if (!file || file.id !== id || file.deleted) return;
    selected = { ...file, deleted: true, externalKind: null };
    updateFileControls();
  },
);
const filters = bindTreeFilterControls(() => busy, renderTree, changeFilter, tree.cancelSearch);
bindDiffNavigation(element("diff-options"), element("content"), element("tree"), tree.changedFiles);

async function renderTree(query = filters.query(), current = filters.currentQuery()) {
  const view = tab.current();
  const pending = currentState?.pendingSelection;
  if (currentState && view?.filters)
    await tree.render(
      currentState,
      view.context,
      tab.expanded(),
      view.filters,
      query,
      current,
      !selected && pending === view.context.selected ? pending : null,
    );
}

async function apply(state: State, keepMode = false) {
  const previousMode = displayMode(selected, tab.current()?.mode);
  const { sameFolder, keepContent } = tab.apply(state, keepMode);
  const { location: launchLocation, ...openedState } = state;
  currentState = openedState;
  selected = state.selected;
  const location = selected ? readLineLocation(launchLocation) : undefined;
  if (location && availableModes(selected).includes("code")) tab.update({ mode: "code" });
  selecting = false;
  updateFileControls();
  filters.reset(sameFolder);
  notify("");
  // The reader owns its own pending state. A slow preview cannot disable the tree.
  const mode = displayMode(selected, tab.current()?.mode);
  void show(keepContent && previousMode === mode, location);
  await renderTree();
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
    if (restoreFocus && document.activeElement === document.body) input.focus();
  }
}

function restoreWorkspaceFocus(trigger: Element | null) {
  if (document.activeElement !== document.body) return;
  if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body)
    trigger.focus();
  if (document.activeElement === document.body) element("folder-name").focus();
}

async function navigate(...[op, id, location]: NavigateArgs) {
  if (busy) return;
  const trigger = document.activeElement;
  const searchInput = op === "openSearch" ? element<HTMLInputElement>("query") : undefined;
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
        ? api(op, { id, ...(location && { location }) }, context)
        : api(op, { id }, context));
    await apply(state);
    applied = true;
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
  }
  if (applied) {
    // Do not take focus back from another control while navigation was pending.
    const focused = document.activeElement;
    if (focused === document.body || focused === trigger) {
      if (location && selected) element("content").focus({ preventScroll: true });
      else element("folder-name").focus();
    }
  } else if (searchInput && searchValue !== undefined) {
    // On failure keep the query available without starting another search.
    if (document.activeElement === document.body) searchInput.focus();
    searchInput.value = searchValue;
  } else restoreWorkspaceFocus(trigger);
}
let openingFileAction = false;
async function openFileAction(op: FileAction, id: string) {
  if (busy || openingFileAction || !currentState) return;
  const state = currentState;
  const finish = notifyOnCompletion();
  openingFileAction = true;
  try {
    await api(op, { id }, tab.current()?.context);
    if (state === currentState)
      finish(
        {
          edit: "テキストエディターで開きました。",
          reveal: "ファイルの場所を表示しました。",
          "open-folder": "ファイルマネージャーでフォルダを表示しました。",
        }[op],
      );
  } catch (error) {
    if (state === currentState) finish(errorMessage(error));
  } finally {
    openingFileAction = false;
  }
}
const settingsToggle = element<HTMLButtonElement>("settings-toggle");
const settingsPanel = element("settings-panel");
const themeFields = element<HTMLFieldSetElement>("theme");
const themeMessage = element("theme-message");
let pendingTheme: symbol | "save" | undefined;
let themeLoadFailed = false;
element("version-value").textContent = __MIRU_VERSION__;

function setSettings(open: boolean, focus = false) {
  settingsPanel.hidden = !open;
  element("file-pane").hidden = open;
  settingsToggle.setAttribute("aria-expanded", String(open));
  if (focus) (open ? element("settings-title") : settingsToggle).focus();
  if (open && themeLoadFailed && pendingTheme === undefined) void loadTheme();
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
  if (!selected?.deleted && filePane.needsThemeRefresh()) void show();
}
async function loadTheme() {
  // Folder recovery can start before an earlier read or a user save has settled.
  if (pendingTheme === "save") return;
  const read = Symbol();
  pendingTheme = read;
  themeFields.disabled = true;
  try {
    const prefs = await api("preferences", {});
    if (pendingTheme !== read) return;
    if (prefs.theme !== undefined) applyTheme(prefs.theme);
    themeLoadFailed = false;
    themeMessage.textContent = "";
  } catch (error) {
    if (pendingTheme === read) {
      themeLoadFailed = true;
      themeMessage.textContent = errorMessage(error);
    }
  } finally {
    if (pendingTheme === read) {
      pendingTheme = undefined;
      showSelectedTheme();
      themeFields.disabled = false;
    }
  }
}
themeFields.addEventListener("change", async (event) => {
  const control = event.target;
  if (
    !(control instanceof HTMLInputElement) ||
    !control.checked ||
    pendingTheme !== undefined ||
    !isTheme(control.value)
  )
    return;
  pendingTheme = "save";
  themeFields.disabled = true;
  try {
    const prefs = await api("set-theme", { theme: control.value });
    applyTheme(prefs.theme);
    themeLoadFailed = false;
    themeMessage.textContent = "";
  } catch (error) {
    themeMessage.textContent = errorMessage(error);
  } finally {
    pendingTheme = undefined;
    showSelectedTheme();
    themeFields.disabled = false;
    if (!settingsPanel.hidden && document.activeElement === document.body) control.focus();
  }
});
showSelectedTheme();
element("parent").onclick = () => {
  void navigate("parent");
};
async function reloadWorkspace(replacement?: () => HTMLButtonElement | undefined) {
  if (busy) return;
  const trigger = document.activeElement;
  const root = currentState?.root?.id;
  const triggerTop = replacement ? trigger?.getBoundingClientRect().top : undefined;
  const intent = new AbortController();
  if (replacement) {
    const cancel = () => intent.abort();
    for (const event of ["pointerdown", "keydown", "wheel"])
      document.addEventListener(event, cancel, {
        capture: true,
        passive: true,
        signal: intent.signal,
      });
    window.addEventListener("blur", cancel, { signal: intent.signal });
  }
  let refreshed = false;
  setBusy(true, true);
  headerSearch.clear();
  try {
    const state = currentState
      ? await api("refresh", {}, tab.current()?.context)
      : await initialState();
    if (!currentState) await loadTheme();
    await apply(state, true);
    refreshed = root !== undefined && root === state.root?.id;
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
    if (!intent.signal.aborted) {
      const row =
        refreshed && document.activeElement === document.body ? replacement?.() : undefined;
      if (row?.isConnected && row.getClientRects().length && triggerTop !== undefined) {
        row.focus({ preventScroll: true });
        element("explorer").scrollTop += row.getBoundingClientRect().top - triggerTop;
      }
      restoreWorkspaceFocus(trigger);
    }
    intent.abort();
  }
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-mode]"))
  button.onclick = () => {
    if (busy || !selected || !currentState) return;
    const mode = readMode(button.dataset["mode"]);
    if (!mode || !availableModes(selected).includes(mode)) return;
    const keepCode =
      mode === "code" &&
      displayMode(selected, tab.current()?.mode) === mode &&
      filePane.hasSourceGutter();
    tab.update({ mode });
    if (keepCode) return;
    updateFileControls();
    void show();
  };
stage.onchange = () => {
  if (busy || !selected || !currentState) return;
  tab.update({ stage: diffStage(stage.value) });
  void show();
};
const openingExternals = new Set<string>();
const externalButton = element<HTMLButtonElement>("external");
function externalSelection() {
  const entry = selected;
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
  const isCurrent = () => !selecting && selected === entry && externalSelection()?.key === key;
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
  open: (id, line) =>
    line === undefined
      ? navigate("openSearch", id)
      : navigate("openSearch", id, { from: line, to: line }),
  notify,
});
element("tree").addEventListener("tree-error", (event) =>
  notify(errorMessage(event instanceof CustomEvent ? event.detail : undefined)),
);
async function initialize() {
  setBusy(true, true);
  try {
    const [state] = await Promise.all([initialState(), loadTheme()]);
    await apply(state, true);
  } catch (error) {
    notify(errorMessage(error));
  } finally {
    setBusy(false);
  }
}
void initialize();
