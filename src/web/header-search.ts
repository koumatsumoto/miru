import { errorMessage } from "./dom";
import {
  hasTwoSearchCharacters,
  type ContentSearch,
  type HeaderSearch,
} from "../shared/viewer-api";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";

export type SearchDestination =
  | { id: string; directory: boolean; line?: never }
  | { id: string; directory: false; line: number };

interface HeaderSearchOptions {
  form: HTMLFormElement;
  query: HTMLInputElement;
  panel: HTMLElement;
  paths: HTMLButtonElement;
  contents: HTMLButtonElement;
  summary: HTMLElement;
  results: HTMLElement;
  loading: HTMLElement;
  isBusy: () => boolean;
  search: (value: string, signal: AbortSignal) => Promise<HeaderSearch>;
  searchContents: (value: string, signal: AbortSignal) => Promise<ContentSearch>;
  open: (destination: SearchDestination) => Promise<void>;
  notify: (message: string) => () => void;
}
type Search = { value: string; generation: number; mode: "path" | "content" };

export function bindHeaderSearch({
  form,
  query,
  panel,
  paths,
  contents,
  summary,
  results,
  loading,
  isBusy,
  search,
  searchContents,
  open,
  notify,
}: HeaderSearchOptions) {
  const document = form.ownerDocument;
  loading.append(createLoadingSkeleton());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let composing = false;
  let activeGeneration: number | undefined;
  let pending: Search | undefined;
  let activeRequest: AbortController | undefined;
  let searchFailed = false;
  let resultFocus: "waiting" | "requested" | "ready" = "waiting";
  let clearNotice: (() => void) | undefined;
  let modeOnScreen: Search["mode"] = "path";

  function setMode(mode: Search["mode"]) {
    modeOnScreen = mode;
    paths.setAttribute("aria-pressed", String(mode === "path"));
    contents.setAttribute("aria-pressed", String(mode === "content"));
  }

  function hideLoading() {
    loading.hidden = true;
    form.removeAttribute("aria-busy");
  }

  function announce(message: string) {
    clearNotice = notify(message);
  }

  function dismissResults(close = true) {
    clearNotice?.();
    clearNotice = undefined;
    clearTimeout(timer);
    pending = undefined;
    activeRequest?.abort();
    searchFailed = false;
    resultFocus = "waiting";
    if (close) {
      panel.hidden = true;
      setMode("path");
    }
    summary.textContent = "";
    results.hidden = true;
    results.replaceChildren();
    hideLoading();
    return ++generation;
  }

  function clear() {
    dismissResults();
    query.value = "";
  }

  function queueSearch(mode: Search["mode"], delay = 220) {
    const value = query.value.trim();
    if (!hasTwoSearchCharacters(value) || composing || isBusy()) {
      dismissResults();
      return;
    }
    const current = dismissResults(false);
    panel.hidden = false;
    setMode(mode);
    if (mode === "content") summary.textContent = "検索中…";
    timer = setTimeout(() => {
      void showSearch({ value, generation: current, mode });
    }, delay);
  }

  function resultButton(label: string, destination: SearchDestination, excerpt?: string) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "result";
    button.textContent = label;
    if (excerpt !== undefined) {
      const snippet = document.createElement("span");
      snippet.className = "content-snippet";
      snippet.textContent = excerpt;
      button.append(snippet);
    }
    button.onclick = () => void open(destination);
    results.append(button);
  }

  function focusFirstResult() {
    // With no matches, offer the other search. A failed request can retry its own mode.
    const [active, other] = modeOnScreen === "path" ? [paths, contents] : [contents, paths];
    (results.querySelector("button") ?? (searchFailed ? active : other)).focus();
  }

  async function showSearch(next: Search) {
    const { value, generation: current, mode } = next;
    if (current !== generation || isBusy()) return;
    if (activeGeneration !== undefined) {
      pending = next;
      return;
    }
    activeGeneration = current;
    form.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (current === generation) loading.hidden = false;
    }, skeletonDelay);
    activeRequest = new AbortController();
    try {
      if (mode === "content") {
        const result = await searchContents(value, activeRequest.signal);
        if (current !== generation) return;
        if (result.skipped === "excluded-root") {
          summary.textContent = "検索対象外";
          announce("このフォルダは全文検索の対象外です。ファイル名検索は使えます。");
          return;
        }
        for (const item of result.results)
          resultButton(
            `${item.displayPath}:${item.line}`,
            { id: item.id, directory: false, line: item.line },
            item.snippet,
          );
        summary.textContent = `${result.results.length}行${result.truncated ? " · 途中まで" : ""}`;
        announce(
          result.truncated
            ? `全文検索 ${result.results.length}件（途中まで。語句またはトップフォルダを絞ってください。）`
            : `全文検索 ${result.results.length}件`,
        );
      } else {
        const result = await search(value, activeRequest.signal);
        if (current !== generation) return;
        for (const item of result.results)
          resultButton(`${item.directory ? "▸" : "·"} ${item.displayPath}`, {
            id: item.id,
            directory: item.directory,
          });
        summary.textContent = `${result.results.length}件${result.truncated ? " · 途中まで" : ""}`;
        announce(
          result.truncated
            ? "検索結果は途中までです。必要に応じて検索範囲を絞ってください。"
            : `${result.results.length}件`,
        );
      }
      results.hidden = !results.childElementCount;
    } catch (error) {
      if (current === generation) {
        searchFailed = true;
        summary.textContent = "";
        announce(errorMessage(error));
      }
    } finally {
      clearTimeout(loadingTimer);
      activeRequest = undefined;
      if (current === generation) {
        hideLoading();
        const requested = resultFocus === "requested";
        resultFocus = "ready";
        if (requested && document.activeElement === query) focusFirstResult();
      }
      activeGeneration = undefined;
      const waiting = pending;
      pending = undefined;
      if (waiting) void showSearch(waiting);
    }
  }

  query.addEventListener("compositionstart", () => {
    composing = true;
    dismissResults();
  });
  query.addEventListener("compositionend", () => {
    composing = false;
    queueSearch("path");
  });
  query.addEventListener("input", (event) => {
    if (composing || (event as InputEvent).isComposing) return;
    queueSearch("path");
  });
  function selectMode(mode: Search["mode"]) {
    if (modeOnScreen !== mode || searchFailed) queueSearch(mode, 0);
  }
  paths.onclick = () => selectMode("path");
  contents.onclick = () => selectMode("content");
  form.onsubmit = (event) => {
    event.preventDefault();
    if (
      !composing &&
      results.hidden &&
      resultFocus !== "requested" &&
      modeOnScreen === "path" &&
      activeGeneration !== generation &&
      pending?.generation !== generation
    )
      queueSearch("path", 0);
  };
  query.addEventListener("focus", () => {
    if (panel.hidden && !composing && hasTwoSearchCharacters(query.value.trim()))
      queueSearch("path");
  });
  query.addEventListener("blur", () => {
    if (resultFocus === "requested") resultFocus = "waiting";
  });
  function dismissOutside(target: EventTarget | null) {
    if (!panel.hidden && target instanceof Node && !form.contains(target)) dismissResults();
  }
  document.addEventListener("pointerdown", (event) => dismissOutside(event.target));
  form.addEventListener("focusout", (event) => dismissOutside(event.relatedTarget));
  document.defaultView?.addEventListener("blur", () => {
    if (panel.hidden) return;
    const focused = document.activeElement;
    if (form.contains(focused) || focused?.matches("iframe.document-preview")) dismissResults();
  });
  form.addEventListener("keydown", (event) => {
    if (composing || event.isComposing) return;
    if (event.key === "Escape" && query.value) {
      event.preventDefault();
      clear();
      query.focus();
    } else if (
      event.key === "ArrowDown" &&
      event.target === query &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      // Opening a vanished result preserves the query but discards its stale candidates.
      if (panel.hidden && hasTwoSearchCharacters(query.value.trim())) queueSearch("path", 0);
      if (panel.hidden) return;
      event.preventDefault();
      if (resultFocus === "ready") focusFirstResult();
      else resultFocus = "requested";
    }
  });

  return {
    clear,
    setBusy(value: boolean) {
      query.disabled = value;
      panel.inert = value;
      if (value) dismissResults();
    },
  };
}
