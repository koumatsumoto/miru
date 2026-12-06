import { createMenuPosition, moveMenuFocus } from "./navigation-menu";
import { compareTreeEntries } from "../shared/tree-order.js";
import { dependencyFolderKind } from "../shared/dependency-folders.js";
import {
  treeFilterKeys,
  treeBatchLimit,
  viewerRequestByteLimit,
  expansionRowLimit,
  type TreeBatch,
  type Entry,
  type FileAction,
  type SelectedFile,
  type State,
  type TreeFilters,
  type TreeListing,
  type TreeFilterState,
  type TreeGitFolder,
  type ViewContext,
  type ViewerOutput,
} from "../shared/viewer-api";
import type { ViewerClient } from "./api";
import { element, errorMessage, notify, notifyIfUnchanged, notifyOnCompletion } from "./dom";

export type NavigateArgs = ["parent"] | ["top", string];
const dependencyLabels = {
  node: "Node.js の依存フォルダ",
  python: "Python の仮想環境",
  nuget: "NuGet の依存フォルダ",
};
const svgNamespace = "http://www.w3.org/2000/svg";
const iconPaths = {
  chevron: "m6 4 4 4-4 4",
  folder: "M2 4h4l1.5 2H14v7H2Z",
  folderOpen: "M2 12.5V4h4l1.5 2H14v1.5 M2 13l2.2-5.5H15L13 13Z",
  file: "M4 2h5l3 3v9H4Z M9 2v3h3",
  document: "M4 2h5l3 3v9H4Z M9 2v3h3 M6 8h4 M6 11h4",
  code: "m5 5-3 3 3 3 M11 5l3 3-3 3 M9 4l-2 8",
  media: "M2.5 3.5h11v9h-11Z M2.5 11l3-3 2 2 2-2 4 4 M10.5 6h.1",
  link: "M9 5h4v4 M13 5l-5 5 M7 4H3v9h9V9",
  top: "M3 3h10 M8 13V6m-3 3 3-3 3 3",
} as const;
type Icon = keyof typeof iconPaths;
type TreeStatus = Pick<TreeListing, "filters" | "git" | "gitMessage" | "selected">;
type TreeRow = {
  entry: Entry;
  group: HTMLElement;
  button: HTMLButtonElement;
  folder?: Folder;
  decorate(): void;
};
type Listing = {
  parent: Entry;
  container: HTMLElement;
  depth: number;
  rows: Map<string, TreeRow>;
};

function childPath(parent: string, name: string) {
  const separator = !parent.startsWith("/") && parent.includes("\\") ? "\\" : "/";
  return parent.endsWith(separator) ? parent + name : parent + separator + name;
}

const expansionLimits = { folders: 150, depth: 12, rows: expansionRowLimit, ms: 5000 } as const;
class ExpansionLimit extends Error {}
type ExpandAction = () => (() => Promise<void>) | undefined;
interface Folder {
  id: string;
  path: string;
  recursive: boolean;
  readonly expanded: boolean;
  collapse(): void;
  availableForWalk(started: number): boolean;
  needsListing(): boolean;
  open(wanted: () => boolean, budget?: { rows: number }, batch?: TreeBatch): Promise<Folder[]>;
}

function treeIcon(kind: Icon, className: string) {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", iconPaths[kind]);
  svg.append(path);
  return svg;
}

function fileIcon(entry: Entry): Icon {
  if (entry.directory) return "folder";
  if (entry.symlink) return "link";
  const dot = entry.name.lastIndexOf(".");
  if (dot < 0) return "file";
  const ext = entry.name.slice(dot + 1).toLowerCase();
  if (
    /^(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py[iw]?|rb|rs|go|java|csx?|sh|html|htm|css|jsonc?|ya?ml|toml|xml|sql)$/.test(
      ext,
    )
  )
    return "code";
  if (/^(?:md|markdown|mdown|txt|pdf|csv|tsv|rst)$/.test(ext)) return "document";
  if (/^(?:png|jpe?g|gif|svg|webp|avif|bmp|ico)$/.test(ext)) return "media";
  return "file";
}

export function createTree(
  api: ViewerClient,
  select: (entry: Entry, keepDiff?: boolean) => void,
  navigate: (...args: NavigateArgs) => Promise<void>,
  fileAction: (op: FileAction, id: string) => Promise<void>,
  mutateEntry: (entry: Entry, change: { name: string; directory: boolean } | null) => Promise<void>,
  retry: () => (() => Promise<void>) | undefined,
  refreshFilters: (restoreExpanded: boolean) => Promise<void>,
  expansionChanged: (id: string, expanded: boolean) => void,
  presentStatus: (
    result: TreeStatus,
    publishNotice: ReturnType<typeof notifyIfUnchanged>,
  ) => string | null | undefined,
  presentSelectedDeletion: (wasDeleted: (file: SelectedFile) => boolean) => void,
) {
  const tree = element("tree");
  const explorer = element("explorer");
  const heading = element("folder-name");
  const context = element("context-menu");
  const menuPosition = createMenuPosition(context, 0);
  let rootPrefix = "";
  let folderOccurrence = 0;
  let menuTrigger: {
    element: HTMLElement;
    entry: Entry | null;
    scrollTop: number;
    scrollLeft: number;
  } | null = null;
  const close = (focus?: HTMLElement, preventScroll = false) => {
    if (context.hidden) return;
    menuPosition.close();
    menuTrigger = null;
    context.hidden = true;
    context.replaceChildren();
    if (focus?.isConnected) focus.focus({ preventScroll });
  };
  // Folder restoration and retained Git rows can move an otherwise unchanged
  // trigger. Keep the open menu only when it still belongs at that position.
  function checkMenuAfterLayout() {
    const anchor = menuTrigger?.element;
    if (!anchor) return;
    const top = anchor.getBoundingClientRect().top;
    return () => {
      if (menuTrigger?.element === anchor && anchor.getBoundingClientRect().top !== top)
        close(context.contains(document.activeElement) ? anchor : undefined, true);
    };
  }
  // The menu follows viewport coordinates, not a row that just scrolled away.
  explorer.addEventListener(
    "scroll",
    () => {
      if (
        menuTrigger &&
        (menuTrigger.scrollTop !== explorer.scrollTop ||
          menuTrigger.scrollLeft !== explorer.scrollLeft)
      )
        close(context.contains(document.activeElement) ? menuTrigger.element : undefined, true);
    },
    { passive: true },
  );
  document.addEventListener("click", () => close());
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !context.contains(event.target)) close();
  });
  window.addEventListener("blur", () => close());
  document.addEventListener("keydown", (event) => {
    if (context.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(menuTrigger?.element);
    } else if (event.key === "Tab") close(menuTrigger?.element);
  });
  context.onpointermove = () => delete context.dataset["keyboard"];
  context.onkeydown = (event) => moveMenuFocus(context, event);
  function menu(
    event: MouseEvent | KeyboardEvent,
    entry: Entry | null,
    root = false,
    expand?: ExpandAction,
  ) {
    event.preventDefault();
    close();
    const trigger = event.currentTarget as HTMLElement;
    menuTrigger = {
      element: trigger,
      entry,
      scrollTop: explorer.scrollTop,
      scrollLeft: explorer.scrollLeft,
    };
    const rect = trigger.getBoundingClientRect();
    const x = event instanceof MouseEvent ? event.clientX : rect.left;
    const y = event instanceof MouseEvent ? event.clientY : rect.bottom;
    function addItem(label: string, action: () => Promise<void>) {
      const button = document.createElement("button");
      button.className = "navigation-item";
      button.type = "button";
      button.tabIndex = -1;
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      button.onclick = () => {
        close(trigger);
        void action();
      };
      context.append(button);
    }
    if (entry) {
      addItem("パスをコピー", async () => {
        const finish = notifyOnCompletion();
        try {
          await navigator.clipboard.writeText(entry.path);
          finish("パスをコピーしました。");
        } catch {
          finish(
            "パスをコピーできませんでした。ブラウザーのクリップボード設定を確認してください。",
          );
        }
      });
    }
    if (entry?.directory) {
      const action = expand?.();
      if (action) addItem("フォルダ内を全て展開", action);
      if (!entry.deleted) {
        addItem("ファイルマネージャーで開く", () => fileAction("open-folder", entry.id));
      }
      if (!entry.deleted && !entry.symlink) {
        for (const directory of [false, true]) {
          const kind = directory ? "フォルダ" : "ファイル";
          addItem(`${kind}を追加`, async () => {
            const name = window.prompt(`追加する${kind}の名前を入力してください。`);
            if (name) await mutateEntry(entry, { name, directory });
          });
        }
      }
    } else if (entry && !entry.deleted) {
      addItem("ファイルマネージャーで開く", () => fileAction("reveal", entry.id));
      addItem("ファイルを編集", () => fileAction("edit", entry.id));
    }
    if (entry && !root && !entry.deleted && !entry.symlink) {
      addItem(entry.directory ? "フォルダを削除" : "ファイルを削除", async () => {
        const contents = entry.directory ? "とその中身をすべて" : "を";
        const target = entry.path.startsWith(rootPrefix)
          ? entry.path.slice(rootPrefix.length)
          : entry.path;
        if (window.confirm(`「${target}」${contents}削除します。この操作は元に戻せません。`))
          await mutateEntry(entry, null);
      });
    }
    const recovery = root ? retry() : undefined;
    if (recovery) addItem("再試行", recovery);
    if (!context.childElementCount) return;
    context.setAttribute(
      "aria-label",
      !entry || entry.directory ? "フォルダの操作" : "ファイルの操作",
    );
    context.toggleAttribute("data-keyboard", !(event instanceof MouseEvent));
    context.hidden = false;
    menuPosition.open(x, y);
    context.querySelector<HTMLButtonElement>("button")?.focus();
  }
  function keyboardMenu(
    event: KeyboardEvent,
    entry: Entry | null,
    root = false,
    expand?: ExpandAction,
  ) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
      menu(event, entry, root, expand);
  }
  function bindHeading(entry: Entry | null, expand?: ExpandAction) {
    rootPrefix = entry ? childPath(entry.path, "") : "";
    heading.oncontextmenu = (event) => menu(event, entry, true, expand);
    heading.onkeydown = (event) => keyboardMenu(event, entry, true, expand);
  }
  bindHeading(null);
  function bindRowMenu(button: HTMLButtonElement, entry: Entry, expand?: ExpandAction) {
    const kind = entry.directory ? "フォルダ" : "ファイル";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-description", `Shift+F10で${kind}の操作メニューを開きます。`);
    button.oncontextmenu = (event) => menu(event, entry, false, expand);
    button.onkeydown = (event) => keyboardMenu(event, entry, false, expand);
  }
  let generation = 0;
  let metadataRequest: AbortController | undefined;
  let searchRequest: AbortController | undefined;
  let listingRequest: AbortController | undefined;
  const cancelSearch = () => searchRequest?.abort();
  let expansion = 0;
  let currentRows = () => false;
  let folderRestoration = Promise.resolve();
  const folderIdentities = new WeakMap<Element, string>();
  const fileSelections = new WeakMap<
    HTMLButtonElement,
    { id: string; select: (keepDiff?: boolean) => void }
  >();

  function changedNeighbours() {
    if (!currentRows()) return {};
    const selected = tree.querySelector<HTMLButtonElement>(".tree-file[aria-current]");
    const currentFile = selected && fileSelections.get(selected);
    if (!currentFile) return {};
    const seen = new Set([currentFile.id]);
    let previous: HTMLButtonElement | undefined;
    let afterSelection = false;
    for (const row of tree.querySelectorAll<HTMLButtonElement>(
      ".tree-file[aria-current], .tree-file.changed",
    )) {
      // A collapsed selection still anchors the diff, but hidden rows are never targets.
      if (row === selected) {
        afterSelection = true;
        continue;
      }
      const file = fileSelections.get(row);
      if (!file || seen.has(file.id) || row.closest(".tree-children[hidden]")) continue;
      // A shortcut supplies another view of a change, not another changed file.
      seen.add(file.id);
      if (afterSelection) return { previous, next: row };
      previous = row;
    }
    return { previous };
  }

  const changedFiles = {
    availability() {
      const { previous, next } = changedNeighbours();
      return { previous: !!previous, next: !!next };
    },
    move(direction: "previous" | "next") {
      const row = changedNeighbours()[direction];
      if (!row) return;
      fileSelections.get(row)?.select(true);
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
  };
  function retainFolderFocus(trigger: Element | null, scope: "folder" | "parent") {
    const target = scope === "parent" ? trigger?.closest(".tree-children") : trigger;
    const id = target ? folderIdentities.get(target) : undefined;
    if (id === undefined) return undefined;
    return () => {
      // The heading is a temporary fallback; a newer action owns any later focus.
      const currentGeneration = generation;
      let ownsHeadingFocus = document.activeElement === heading;
      if (!ownsHeadingFocus) return;
      const release = () => {
        ownsHeadingFocus = false;
      };
      heading.addEventListener("blur", release, { once: true });
      const complete = (canRestore: boolean) => {
        heading.removeEventListener("blur", release);
        if (!canRestore || !ownsHeadingFocus || generation !== currentGeneration) return;
        const matches = Array.from(
          tree.querySelectorAll<HTMLButtonElement>(".tree-entry[aria-expanded]"),
        ).filter(
          (row) => folderIdentities.get(row) === id && !row.closest(".tree-children[hidden]"),
        );
        // Two visible aliases are not a uniquely recoverable keyboard target.
        if (matches.length === 1) matches[0]?.focus();
      };
      void folderRestoration.then(
        () => complete(true),
        () => complete(false),
      );
    };
  }
  function cancelExpansion() {
    expansion++;
  }
  function report(error: unknown) {
    tree.dispatchEvent(new CustomEvent("tree-error", { detail: error }));
  }
  async function render(
    state: State,
    view: ViewContext,
    expandedFolders: ReadonlySet<string>,
    filters: TreeFilters,
    query = "",
    currentQuery = () => true,
    pendingId: string | null = null,
    restoreExpanded = true,
    revealFolder?: string,
  ) {
    const current = ++generation;
    folderRestoration = Promise.resolve();
    cancelSearch();
    metadataRequest?.abort();
    // Restored and manually expanded folders may share a render, but never its replacement.
    listingRequest?.abort();
    listingRequest = undefined;
    const listingSignal = () => (listingRequest ??= new AbortController()).signal;
    cancelExpansion();
    close();
    tree.replaceChildren();
    const active = () => generation === current && currentQuery();
    currentRows = active;
    const plain = !query.trim() && !filters.changedOnly && !filters.excludeIgnored;
    const phase = plain ? { phase: "plain" as const } : {};
    let selectedId = pendingId ? null : view.selected;
    let selectedButton: HTMLButtonElement | undefined;
    let pendingButton: HTMLButtonElement | undefined;

    let rootFilters: TreeFilterState;
    const treeContext = (restore: boolean): ViewContext => ({
      ...view,
      selected: restore ? pendingId : null,
    });
    function markSelected(button: HTMLButtonElement) {
      if (selectedButton === button) return;
      selectedButton?.classList.remove("selected");
      selectedButton?.removeAttribute("aria-current");
      selectedButton = button;
      button.classList.add("selected");
      button.setAttribute("aria-current", "true");
    }
    function showStatus(
      result: TreeStatus,
      publishNotice: ReturnType<typeof notifyIfUnchanged> = notify,
    ) {
      const id = presentStatus(result, publishNotice);
      if (id === undefined) return;
      selectedId = id;
      pendingId = null;
      if (id && pendingButton) markSelected(pendingButton);
    }
    // One Git scope can be visible in multiple branches through a shortcut.
    const listings = new Map<string, Set<Listing>>();
    const queued = new Set<string>();
    let restoring = true;
    let bulkExpansionStarted = false;
    let pumping = false;

    async function list(
      id: string,
      restoreSelection: boolean,
      batch?: TreeBatch,
      deleted = false,
    ): Promise<TreeListing> {
      const folder = batch?.folders[id];
      if (folder && "error" in folder) throw new Error(folder.error);
      if (folder && "limited" in folder) throw new ExpansionLimit();
      return batch && folder
        ? {
            entries: folder.entries,
            filters: batch.filters,
            ...(batch.gitMessage && { gitMessage: batch.gitMessage }),
          }
        : api(
            "list",
            { id, ...filters, ...(!deleted ? phase : {}) },
            treeContext(restoreSelection),
            listingSignal(),
          );
    }
    function filtersDiffer(next: TreeFilterState) {
      return (
        !plain &&
        treeFilterKeys.some(
          (key) =>
            next.applied[key] !== rootFilters.applied[key] ||
            next.unavailable[key] !== rootFilters.unavailable[key],
        )
      );
    }
    async function reloadForChangedFilters(id: string, walking: boolean) {
      // A directory can gain or lose Git support between two listings. Keep
      // the entire tree on one set of filters, using the original preferences.
      expansionChanged(id, true);
      // The old rows will be replaced. Keep keyboard users in the Explorer,
      // without moving focus from Settings or another independent control.
      if (tree.contains(document.activeElement) || context.contains(document.activeElement))
        heading.focus({ preventScroll: true });
      const nextGeneration = generation + 1;
      try {
        // The ordinary listing owner also supplies recovery if this reload fails.
        // A mismatch during automatic expansion must not restart the same walk.
        await refreshFilters(!walking);
      } catch (error) {
        if (generation === nextGeneration && currentQuery()) report(error);
      }
    }
    async function walk(folders: Folder[], wanted: () => boolean, all = false, target?: string) {
      const shouldReveal = (folder: Folder) =>
        target === folder.path ||
        (target !== undefined && target.startsWith(childPath(folder.path, "")));
      if (!active() || !wanted()) return;
      const started = expansion;
      const showFailure = all ? notifyIfUnchanged() : undefined;
      const queue: { folder: Folder; depth: number }[] = [];
      const deadline = performance.now() + expansionLimits.ms;
      const budget = { rows: expansionLimits.rows };
      let limited = false;
      let failed = "";
      let opened = 0;
      const enqueue = (items: Folder[], depth: number) => {
        for (const folder of items) {
          if (
            !shouldReveal(folder) &&
            (!folder.recursive || (!all && !expandedFolders.has(folder.id)))
          )
            continue;
          if (depth > expansionLimits.depth || queue.length >= expansionLimits.folders) {
            limited = true;
            return;
          }
          queue.push({ folder, depth });
        }
      };
      enqueue(folders, 1);
      let batch: TreeBatch | undefined;
      const batching = all || plain;
      const envelopeBytes = batching
        ? new TextEncoder().encode(
            JSON.stringify({
              op: "list-batch",
              ids: [],
              ...filters,
              ...phase,
              context: treeContext(false),
            }),
          ).length
        : 0;
      for (const [index, { folder, depth }] of queue.entries()) {
        if (!active() || !wanted()) return;
        if (!folder.availableForWalk(started)) continue;
        if (performance.now() >= deadline) {
          limited = true;
          break;
        }
        try {
          const needsRequest = folder.needsListing() && !batch?.folders[folder.id];
          if (needsRequest && !budget.rows) throw new ExpansionLimit();
          if (needsRequest && batching) {
            const ids: string[] = [];
            let length = envelopeBytes;
            for (const item of queue.slice(index, index + treeBatchLimit)) {
              if (!item.folder.availableForWalk(started) || !item.folder.needsListing()) continue;
              length += item.folder.id.length + 3;
              if (length > viewerRequestByteLimit) break;
              ids.push(item.folder.id);
            }
            // Single folders and long IDs use the normal list request.
            if (ids.length > 1)
              batch = await api(
                "list-batch",
                { ids, ...filters, ...phase },
                treeContext(false),
                listingSignal(),
              );
          }
          const descendants = await folder.open(
            () => wanted() && folder.availableForWalk(started) && performance.now() < deadline,
            budget,
            batch,
          );
          if (!active() || !wanted()) return;
          if (performance.now() >= deadline) {
            limited = true;
            break;
          }
          if (!folder.availableForWalk(started) || !folder.expanded) continue;
          opened++;
          if (all || shouldReveal(folder)) expansionChanged(folder.id, true);
          enqueue(descendants, depth + 1);
        } catch (error) {
          if (error instanceof ExpansionLimit) limited = true;
          else failed ||= errorMessage(error);
        }
      }
      if (showFailure && active() && wanted() && (limited || failed)) {
        const summary = opened
          ? "サブフォルダを一部だけ展開しました。"
          : "サブフォルダを展開できませんでした。";
        showFailure(summary + (failed || "表示の上限に達しました。残りは個別に開けます。"));
      }
    }
    function expandAll(folders: Folder[]) {
      bulkExpansionStarted = true;
      const run = ++expansion;
      return walk(folders, () => run === expansion, true);
    }
    function appendEmpty(container: HTMLElement, depth: number, text: string) {
      const empty = document.createElement("small");
      empty.className = "muted tree-empty";
      empty.style.setProperty("--tree-depth", String(depth));
      empty.textContent = text;
      container.append(empty);
    }
    function draw(
      entries: (Entry & { displayPath?: string })[],
      container: HTMLElement,
      depth: number,
      listing?: Listing,
      before: HTMLElement | null = null,
    ): Folder[] {
      const folders: Folder[] = [];
      for (const entry of entries) {
        const group = document.createElement("div");
        group.className = "tree-group";
        const button = document.createElement("button");
        button.className = entry.directory ? "tree-entry" : "tree-entry tree-file";
        if (!entry.directory) {
          // Loading another occurrence of the same file is not a new selection.
          if (entry.id === selectedId && !selectedButton?.isConnected) markSelected(button);
          if (entry.id === pendingId) pendingButton = button;
        }
        if (entry.directory) button.setAttribute("aria-expanded", "false");
        const kind = fileIcon(entry);
        const icon = treeIcon(kind, `tree-icon tree-icon-${kind}`);
        const dependency =
          entry.directory && !entry.symlink ? dependencyFolderKind(entry.path) : undefined;
        if (dependency) {
          const badge = document.createElementNS(svgNamespace, "path");
          badge.setAttribute("class", "tree-package-badge");
          badge.setAttribute(
            "d",
            "m8.5 9 3.25-1.75L15 9v4l-3.25 1.75L8.5 13Z M8.5 9l3.25 1.75L15 9 M11.75 10.75v4",
          );
          icon.append(badge);
        }
        const name = document.createElement("span");
        name.className = "tree-label";
        name.textContent = entry.displayPath ?? entry.name;
        button.style.setProperty("--tree-depth", String(depth));
        if (entry.directory) button.append(treeIcon("chevron", "tree-chevron"));
        button.append(icon, name);
        let topButton: HTMLButtonElement | undefined;
        const row = entry.directory ? document.createElement("div") : group;
        if (entry.directory) {
          row.className = "tree-folder-row";
          group.append(row);
          topButton = document.createElement("button");
          topButton.type = "button";
          topButton.className = "icon-button tree-top-button";
          topButton.title = "このフォルダをトップにして表示する";
          topButton.setAttribute("aria-label", topButton.title);
          topButton.append(treeIcon("top", "tree-icon"));
          topButton.onclick = openAsTop;
        }
        function openAsTop() {
          if (active() && !entry.deleted) void navigate("top", entry.id);
        }
        let dot: HTMLElement | undefined;
        function decorate() {
          button.classList.toggle("dependency-folder", Boolean(dependency && !entry.deleted));
          button.classList.toggle("ignored-folder", Boolean(entry.ignored && !entry.deleted));
          button.classList.toggle("changed", entry.changed);
          button.classList.toggle("deleted", entry.deleted);
          const moveFocus = entry.deleted && document.activeElement === topButton;
          if (topButton) topButton.hidden = entry.deleted;
          const statuses = [
            entry.deleted ? "削除済み" : "",
            entry.symlink ? "シンボリックリンク" : "",
            dependency && !entry.deleted ? dependencyLabels[dependency] : "",
            entry.ignored && !entry.deleted ? "Gitで無視" : "",
            entry.changed ? "Gitの変更あり" : "",
          ].filter(Boolean);
          button.setAttribute(
            "aria-label",
            [entry.displayPath ?? entry.name, ...statuses].join(" · "),
          );
          if (moveFocus) button.focus({ preventScroll: true });
          if (entry.changed && !dot) {
            dot = document.createElement("span");
            dot.className = "change-dot";
            dot.setAttribute("aria-hidden", "true");
            button.append(dot);
          } else if (!entry.changed && dot) {
            dot.remove();
            dot = undefined;
          }
        }
        decorate();
        row.append(button);
        if (topButton) row.append(topButton);
        container.insertBefore(group, before);
        let clearFolderFailure: (() => void) | undefined;
        let manualChoice = 0;
        function createFolder(): Folder {
          const nested = document.createElement("div");
          nested.className = "tree-children";
          if (dependency) nested.setAttribute("data-defer-restore", "");
          // A real folder and a shortcut can list the same server entry in two places.
          const nestedId = `children-${entry.id}`;
          nested.id = document.getElementById(nestedId)
            ? `tree-folder-occurrence-${++folderOccurrence}`
            : nestedId;
          nested.style.setProperty("--tree-depth", String(depth));
          nested.hidden = true;
          folderIdentities.set(nested, entry.id);
          button.setAttribute("aria-controls", nested.id);
          group.append(nested);
          let listed: Folder[] | undefined;
          let pending: Promise<TreeListing> | undefined;
          function setExpanded(open: boolean) {
            const checkMenu = checkMenuAfterLayout();
            nested.hidden = !open;
            icon
              .querySelector("path")
              ?.setAttribute("d", open ? iconPaths.folderOpen : iconPaths.folder);
            button.setAttribute("aria-expanded", String(open));
            checkMenu?.();
          }
          return {
            id: entry.id,
            path: entry.path,
            get recursive() {
              return !entry.symlink && !entry.deleted && !dependency;
            },
            get expanded() {
              return !nested.hidden;
            },
            collapse: () => setExpanded(false),
            availableForWalk: (started) =>
              manualChoice <= started &&
              button.isConnected &&
              !button.closest(".tree-children[hidden]"),
            needsListing: () => !listed && !pending,
            async open(wanted, budget, batch) {
              if (!active() || !button.isConnected || !wanted()) return [];
              if (!listed) {
                // Share the listing, not the decision to update the tree. A manual
                // open may supersede the saved walk while both await this request.
                pending ??= list(entry.id, false, batch, entry.deleted).finally(() => {
                  pending = undefined;
                });
                const next = await pending;
                if (!active() || !button.isConnected || !wanted()) return [];
                if (filtersDiffer(next.filters)) {
                  await reloadForChangedFilters(entry.id, Boolean(budget));
                  return [];
                }
                if (!listed) {
                  if (budget) {
                    if (next.entries.length > budget.rows) throw new ExpansionLimit();
                    budget.rows -= next.entries.length;
                  }
                  listed = drawListing(entry, next, nested, depth + 1);
                }
              }
              setExpanded(true);
              clearFolderFailure?.();
              clearFolderFailure = undefined;
              return listed;
            },
          };
        }
        const folder = entry.directory ? createFolder() : undefined;
        listing?.rows.set(entry.id, { entry, group, button, ...(folder && { folder }), decorate });
        if (folder) {
          folderIdentities.set(button, entry.id);
          if (topButton) folderIdentities.set(topButton, entry.id);
          folders.push(folder);
          const recursive = () => (folder.recursive ? () => expandAll([folder]) : undefined);
          bindRowMenu(button, entry, recursive);
          if (topButton) bindRowMenu(topButton, entry, recursive);
        } else bindRowMenu(button, entry);
        function selectFile(keepDiff?: boolean) {
          if (!active()) return;
          selectedId = entry.id;
          pendingId = null;
          markSelected(button);
          select(entry, keepDiff);
        }
        if (!folder) fileSelections.set(button, { id: entry.id, select: selectFile });

        let opening = false;
        button.onclick = async () => {
          if (!active() || opening) return;
          const folderAction = folder ? ++expansion : 0;
          const showFailure = notifyIfUnchanged();
          try {
            if (folder) {
              manualChoice = folderAction;
              if (folder.expanded) {
                folder.collapse();
                expansionChanged(entry.id, false);
              } else {
                // Only the direct listing locks the toggle. The parent is already
                // usable while its remembered descendants load in the background.
                opening = true;
                const descendants = await folder.open(active).finally(() => {
                  opening = false;
                });
                if (!active() || !button.isConnected) return;
                expansionChanged(entry.id, true);
                // An explicit click under an install folder lists only the directory chosen.
                if (!dependency && !button.closest(".tree-children[data-defer-restore]"))
                  await walk(descendants, () => manualChoice === folderAction && folder.expanded);
              }
            } else selectFile();
          } catch (error) {
            if (active() && button.isConnected) {
              // Only a successful retry of this folder may clear its own diagnostic.
              if (!folder) report(error);
              else if (folderAction === expansion)
                clearFolderFailure = showFailure(errorMessage(error));
            }
          }
        };
      }
      return folders;
    }

    function drawListing(
      parent: Entry,
      result: TreeListing,
      container: HTMLElement,
      depth: number,
    ) {
      const listing: Listing | undefined =
        plain && !parent.deleted ? { parent, container, depth, rows: new Map() } : undefined;
      // A browser and its local server may collate filenames differently.
      const folders = draw(result.entries.toSorted(compareTreeEntries), container, depth, listing);
      if (!result.entries.length) {
        const { changedOnly, excludeGit, excludeIgnored } = result.filters.applied;
        const message = changedOnly
          ? result.gitMessage
            ? "確認できた範囲に変更ファイルはありません"
            : "変更ファイルはありません"
          : excludeGit || excludeIgnored
            ? "表示する項目はありません"
            : "空のフォルダ";
        appendEmpty(container, depth, message);
      }
      if (listing) {
        const occurrences = listings.get(parent.id);
        if (occurrences) occurrences.add(listing);
        else listings.set(parent.id, new Set([listing]));
        queued.add(parent.id);
        if (!restoring) void applyMetadata();
      }
      return folders;
    }

    function applyFolder(
      listing: Listing,
      delta: Extract<TreeGitFolder, { changedIds: string[] }>,
    ) {
      const changed = new Set(delta.changedIds);
      const ignored = new Set(delta.ignoredIds);
      const deleted = new Map(delta.deleted.map((entry) => [entry.id, entry]));
      let removedSubtree = false;
      let restoreFocusTo: string | undefined;
      for (const row of listing.rows.values()) {
        const isIgnored = row.entry.directory && !row.entry.symlink && ignored.has(row.entry.id);
        const retained = deleted.get(row.entry.id);
        const isDeleted = Boolean(retained);
        if (
          row.entry.changed === (changed.has(row.entry.id) || isDeleted) &&
          row.entry.deleted === isDeleted &&
          Boolean(row.entry.ignored) === isIgnored
        )
          continue;
        // A vanished working-tree replacement may differ in kind from Git's
        // retained entry. Its controls, children and sort position belong to
        // the old row, not to the entry that will be inserted below.
        if (
          retained &&
          !row.entry.deleted &&
          (row.entry.directory !== retained.directory ||
            row.entry.symlink ||
            (row.folder && !row.folder.needsListing()))
        ) {
          const ownedMenu = menuTrigger && row.group.contains(menuTrigger.element);
          if (
            row.group.contains(document.activeElement) ||
            (ownedMenu && context.contains(document.activeElement))
          )
            restoreFocusTo = row.entry.id;
          if (ownedMenu) close();
          row.entry.deleted = true;
          row.group.remove();
          listing.rows.delete(row.entry.id);
          removedSubtree ||= Boolean(row.folder);
          continue;
        }
        const menuChanged = row.entry.deleted !== isDeleted && menuTrigger?.entry === row.entry;
        row.entry.changed = changed.has(row.entry.id) || isDeleted;
        row.entry.deleted = isDeleted;
        row.entry.ignored = isIgnored;
        if (isDeleted) row.entry.externalKind = null;
        row.decorate();
        if (menuChanged)
          close(context.contains(document.activeElement) ? row.button : undefined, true);
      }
      if (removedSubtree) {
        for (const [id, children] of listings) {
          for (const child of children) if (!child.container.isConnected) children.delete(child);
          if (!children.size) {
            queued.delete(id);
            listings.delete(id);
          }
        }
      }
      if (deleted.size)
        presentSelectedDeletion(
          ({ id, path }) =>
            deleted.has(id) ||
            // Every deleted path is absent on disk, even if the former working
            // directory was never listed and Git retained a file at that path.
            (path !== undefined &&
              delta.deleted.some((entry) =>
                path.startsWith(childPath(childPath(listing.parent.path, entry.name), "")),
              )),
        );
      const additional: Entry[] = delta.deleted
        .filter(({ id }) => !listing.rows.has(id))
        .map((entry) => ({
          ...entry,
          path: childPath(listing.parent.path, entry.name),
          deleted: true,
          symlink: false,
          changed: true,
          externalKind: null,
        }))
        .sort(compareTreeEntries);
      if (!additional.length) return;
      listing.container.querySelector(":scope > .tree-empty")?.remove();
      const siblings = Array.from(listing.rows.values()).values();
      let sibling = siblings.next().value;
      for (const added of additional) {
        while (sibling && compareTreeEntries(sibling.entry, added) < 0)
          sibling = siblings.next().value;
        draw([added], listing.container, listing.depth, listing, sibling?.group ?? null);
      }
      if (restoreFocusTo) listing.rows.get(restoreFocusTo)?.button.focus({ preventScroll: true });
    }

    async function applyMetadata() {
      if (pumping || !queued.size || !active()) return;
      pumping = true;
      const request = new AbortController();
      metadataRequest = request;
      const publishNotice = notifyIfUnchanged();
      const encoder = new TextEncoder();
      const limited = "表示の上限に達したため、Gitの変更をすべて確認できませんでした。";
      try {
        while (queued.size && active()) {
          const ids: string[] = [];
          const requestContext = treeContext(Boolean(rootEntry && queued.has(rootEntry.id)));
          let bytes = encoder.encode(
            JSON.stringify({
              op: "tree-git",
              ids,
              excludeGit: filters.excludeGit,
              context: requestContext,
            }),
          ).length;
          let warning = "";
          for (const id of queued) {
            const size = id.length + 3;
            if (
              ids.length >= treeBatchLimit ||
              (ids.length && bytes + size > viewerRequestByteLimit)
            )
              break;
            queued.delete(id);
            if (bytes + size > viewerRequestByteLimit) {
              warning ||= limited;
              continue;
            }
            ids.push(id);
            bytes += size;
          }
          try {
            if (ids.length) {
              const result = await api(
                "tree-git",
                { ids, excludeGit: filters.excludeGit },
                requestContext,
                request.signal,
              );
              if (!active()) return;
              if (result.git === "ready") {
                const checkMenu = checkMenuAfterLayout();
                for (const id of ids) {
                  const occurrences = listings.get(id);
                  const delta = result.folders[id];
                  if (occurrences && delta && "changedIds" in delta) {
                    for (const listing of occurrences) applyFolder(listing, delta);
                  } else if (delta && "limited" in delta) warning ||= limited;
                  else
                    warning ||=
                      delta && "error" in delta
                        ? `Gitの変更を一部確認できませんでした。${delta.error}`
                        : "Gitの変更を一部確認できませんでした。ページを再読み込みしてください。";
                }
                checkMenu?.();
              }
              // The initial batch owns filter status and saved selection. Later
              // child batches update only their own rows.
              if (rootEntry && ids.includes(rootEntry.id)) showStatus(result, publishNotice);
              else warning ||= result.gitMessage ?? "";
            }
          } catch (error) {
            if (!active()) return;
            publishNotice(errorMessage(error));
          }
          if (warning) publishNotice(warning);
          // Keep descendant badges batched until the saved folders have been walked.
          if (restoring) break;
        }
      } finally {
        if (metadataRequest === request) metadataRequest = undefined;
        pumping = false;
      }
    }
    const heading = element("folder-name");
    heading.textContent = state.root?.name ?? "ファイルをすぐに確認。";
    heading.title = state.root?.displayPath ?? "";
    const location = element("location");
    location.hidden = Boolean(state.root);
    location.textContent =
      state.root?.displayPath ?? "ターミナルから miru <path> でフォルダを開けます。";
    element<HTMLButtonElement>("parent").disabled = !state.root?.canParent;
    const rootEntry = state.root
      ? {
          ...state.root,
          path: state.root.displayPath,
          directory: true,
          deleted: false,
          symlink: false,
          changed: false,
        }
      : null;
    bindHeading(rootEntry);
    if (rootEntry) {
      if (query.trim()) {
        const request = new AbortController();
        searchRequest = request;
        let result: ViewerOutput<"tree-search">;
        try {
          result = await api(
            "tree-search",
            { query, ...filters },
            treeContext(true),
            request.signal,
          );
        } catch (error) {
          if (request.signal.aborted) return;
          throw error;
        } finally {
          if (searchRequest === request) searchRequest = undefined;
        }
        if (!active()) return;
        rootFilters = result.filters;
        showStatus(result);
        if (result.entries.length) draw(result.entries, tree, 0);
        else {
          const message = result.truncated ? "検索は途中までです" : "一致する項目はありません";
          appendEmpty(tree, 0, message);
          if (!result.truncated && !result.gitMessage) notify(message);
        }
        if (result.truncated)
          report(new Error("すべての検索結果を確認できませんでした。" + (result.gitMessage ?? "")));
        return;
      }
      const result = await list(rootEntry.id, true).catch((error: unknown) => {
        if (active()) throw error;
        return;
      });
      if (!active() || !result) return;
      rootFilters = result.filters;
      showStatus(result);
      const folders = drawListing(rootEntry, result, tree, 0);
      bindHeading(rootEntry, () =>
        folders.some((folder) => folder.recursive) ? () => expandAll(folders) : undefined,
      );
      // Direct folder choices retire only a branch from the saved walk.
      // A new explicit bulk walk can replace the initial background walk.
      const startMetadata = () => {
        restoring = false;
        if (plain) void applyMetadata();
      };
      if (restoreExpanded && (expandedFolders.size || revealFolder)) {
        // A missing saved file needs the root Git result, not unrelated folder listings.
        if (plain && pendingId) void applyMetadata();
        folderRestoration = walk(folders, () => !bulkExpansionStarted, false, revealFolder).finally(
          startMetadata,
        );
      } else startMetadata();
    }
  }
  return { render, changedFiles, cancelSearch, retainFolderFocus };
}
