import { treeFilterKeys, type TreeFilters, type TreeFilterState } from "../../shared/viewer-api";
import { element, errorMessage, notify } from "../dom";

export function bindTreeFilterControls(
  isBusy: () => boolean,
  render: (query: string, current: () => boolean) => Promise<void>,
  change: (key: keyof TreeFilters, input: HTMLInputElement) => Promise<void>,
  cancelSearch: () => void,
) {
  const explorer = element("explorer");
  const filterToggle = element<HTMLButtonElement>("tree-filter-toggle");
  const filterPanel = element("tree-filters");
  const treeQuery = element<HTMLInputElement>("tree-query");
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let treeQueryGeneration = 0;
  let pendingTreeQuery: number | undefined;
  function setFilterPanel(open: boolean, restoreFocus = false) {
    filterPanel.hidden = !open;
    filterToggle.setAttribute("aria-expanded", String(open));
    if (open) treeQuery.focus();
    else if (restoreFocus) filterToggle.focus();
  }
  filterToggle.onclick = () => setFilterPanel(filterPanel.hasAttribute("hidden"), true);
  document.addEventListener("pointerdown", (event) => {
    if (
      event.target instanceof Node &&
      !filterPanel.contains(event.target) &&
      !filterToggle.contains(event.target)
    )
      setFilterPanel(false);
  });
  explorer.addEventListener(
    "scroll",
    () => {
      if (filterPanel.hidden) return;
      const viewport = explorer.getBoundingClientRect();
      const panel = filterPanel.getBoundingClientRect();
      // Keyboard movement within a short window may reveal part of the popup.
      if (panel.bottom > viewport.top && panel.top < viewport.bottom) return;
      const ownsFocus = filterPanel.contains(document.activeElement);
      setFilterPanel(false);
      if (ownsFocus) filterToggle.focus({ preventScroll: true });
    },
    { passive: true },
  );
  window.addEventListener("blur", () => {
    if (!filterPanel.hidden && document.activeElement?.matches("iframe.document-preview"))
      setFilterPanel(false);
  });
  function closeWhenFocusLeaves(event: FocusEvent) {
    const target = event.relatedTarget;
    if (
      !filterPanel.hidden &&
      target instanceof Node &&
      !filterPanel.contains(target) &&
      !filterToggle.contains(target)
    )
      setFilterPanel(false);
  }
  for (const control of [filterPanel, filterToggle]) {
    control.addEventListener("focusout", closeWhenFocusLeaves);
    control.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !filterPanel.hidden && !event.isComposing) {
        event.preventDefault();
        setFilterPanel(false, true);
      }
    });
  }
  function updateFilterIndicator(filters = status?.applied) {
    const active =
      Boolean(filters?.excludeIgnored || filters?.changedOnly) || Boolean(treeQuery.value.trim());
    filterToggle.toggleAttribute("data-active", active);
    if (active) filterToggle.setAttribute("aria-description", "絞り込み中");
    else filterToggle.removeAttribute("aria-description");
  }

  const filterInputs = {
    excludeGit: element<HTMLInputElement>("exclude-git"),
    excludeIgnored: element<HTMLInputElement>("exclude-ignored"),
    changedOnly: element<HTMLInputElement>("changed-only"),
  } as const;
  let status: TreeFilterState | undefined;
  function updateControls(requested?: TreeFilters, next?: TreeFilterState) {
    if (next) status = next;
    const displayed = status?.applied ?? requested;
    updateFilterIndicator(displayed);
    for (const key of treeFilterKeys) {
      const input = filterInputs[key];
      const reason = status?.unavailable[key] ?? "";
      if (next || !isBusy()) input.checked = displayed?.[key] ?? key === "excludeGit";
      // Late Git metadata may disable the control reached by Tab after the plain listing.
      if (reason && !isBusy() && document.activeElement === input)
        treeQuery.focus({ preventScroll: true });
      // A failed first listing still lets the user turn off a saved filter and retry.
      input.disabled = isBusy() || (status ? Boolean(reason) : !requested?.[key]);
      input.parentElement!.title = reason;
      if (reason) input.setAttribute("aria-description", reason);
      else input.removeAttribute("aria-description");
    }
  }

  for (const key of treeFilterKeys) {
    const input = filterInputs[key];
    input.onchange = () => void change(key, input);
  }
  function resumePendingQuery() {
    const pending = pendingTreeQuery;
    pendingTreeQuery = undefined;
    if (pending !== undefined) void runTreeQuery(pending);
  }
  async function runTreeQuery(current: number) {
    if (current !== treeQueryGeneration) return;
    if (isBusy()) {
      pendingTreeQuery = current;
      return;
    }
    // A new render cancels the previous listing and Git reads. Only workspace operations must settle first.
    try {
      await render(treeQuery.value, () => current === treeQueryGeneration);
    } catch (error) {
      if (current === treeQueryGeneration) notify(errorMessage(error));
    }
  }
  function refreshTreeQuery() {
    updateFilterIndicator();
    notify("");
    invalidate();
    const current = treeQueryGeneration;
    filterTimer = setTimeout(() => void runTreeQuery(current), 130);
  }
  treeQuery.oninput = (event) => {
    if (!(event as InputEvent).isComposing) refreshTreeQuery();
  };
  treeQuery.addEventListener("compositionstart", invalidate);
  treeQuery.addEventListener("compositionend", refreshTreeQuery);

  function invalidate() {
    clearTimeout(filterTimer);
    treeQueryGeneration++;
    pendingTreeQuery = undefined;
    cancelSearch();
  }
  return {
    query: () => treeQuery.value,
    currentQuery() {
      const current = treeQueryGeneration;
      return () => current === treeQueryGeneration;
    },
    update: updateControls,
    resumePendingQuery,
    reset(sameFolder: boolean, clearQuery: boolean) {
      invalidate();
      status = undefined;
      if (!sameFolder || clearQuery) treeQuery.value = "";
    },
    invalidate,
  };
}
