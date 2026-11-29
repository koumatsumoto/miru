import type { ContentSearch, HeaderSearch } from "../shared/viewer-api";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";

interface HeaderSearchOptions {
  form: HTMLFormElement;
  query: HTMLInputElement;
  panel: HTMLElement;
  contents: HTMLButtonElement;
  results: HTMLElement;
  loading: HTMLElement;
  isBusy: () => boolean;
  search: (value: string) => Promise<HeaderSearch>;
  searchContents: (value: string, signal: AbortSignal) => Promise<ContentSearch>;
  open: (id: string, line?: number) => Promise<void>;
  notify: (message: string) => void;
}
type Search = { value: string; generation: number; mode: "path" | "content" };

export function bindHeaderSearch({
  form,
  query,
  panel,
  contents,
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
  let active = false;
  let pending: Search | undefined;
  let contentRequest: AbortController | undefined;

  function hideLoading() {
    loading.hidden = true;
    form.removeAttribute("aria-busy");
  }

  function dismissResults() {
    clearTimeout(timer);
    pending = undefined;
    contentRequest?.abort();
    panel.hidden = true;
    results.hidden = true;
    results.replaceChildren();
    contents.disabled = false;
    hideLoading();
    return ++generation;
  }

  function clear() {
    dismissResults();
    query.value = "";
  }

  function queueSearch(mode: Search["mode"], delay = 220) {
    const current = dismissResults();
    const value = query.value.trim();
    if (value.length < 2 || composing || isBusy()) return;
    panel.hidden = false;
    contents.disabled = mode === "content";
    if (mode === "content" && document.activeElement !== query) query.focus();
    timer = setTimeout(() => {
      void showSearch({ value, generation: current, mode });
    }, delay);
  }

  function resultButton(label: string, id: string, line?: number, excerpt?: string) {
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
    button.onclick = () => void open(id, line);
    results.append(button);
  }

  async function showSearch(next: Search) {
    const { value, generation: current, mode } = next;
    if (current !== generation || isBusy()) return;
    if (active) {
      pending = next;
      return;
    }
    active = true;
    notify("");
    form.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (current === generation) loading.hidden = false;
    }, skeletonDelay);
    try {
      if (mode === "content") {
        contentRequest = new AbortController();
        const result = await searchContents(value, contentRequest.signal);
        if (current !== generation) return;
        for (const item of result.results)
          resultButton(`${item.displayPath}:${item.line}`, item.id, item.line, item.snippet);
        notify(
          result.truncated
            ? `全文検索 ${result.results.length}件（途中まで。語句またはトップフォルダを絞ってください。）`
            : `全文検索 ${result.results.length}件`,
        );
      } else {
        const result = await search(value);
        if (current !== generation) return;
        for (const item of result.results)
          resultButton(`${item.directory ? "▸" : "·"} ${item.displayPath}`, item.id);
        notify(
          result.truncated
            ? "検索の上限に達しました。名前やパスを絞り込んでください。"
            : `${result.results.length}件`,
        );
      }
      results.hidden = !results.childElementCount;
    } catch (error) {
      if (current === generation) notify((error as Error).message);
    } finally {
      clearTimeout(loadingTimer);
      contentRequest = undefined;
      if (current === generation) {
        hideLoading();
        contents.disabled = false;
      }
      active = false;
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
    if (query.value.trim().length < 2) notify("");
    queueSearch("path");
  });
  contents.onclick = () => queueSearch("content", 0);
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!composing && panel.hidden) queueSearch("path", 0);
  };
  query.addEventListener("focus", () => {
    if (panel.hidden && query.value.trim().length >= 2 && !composing) queueSearch("path");
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !form.contains(event.target)) dismissResults();
  });
  form.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !form.contains(event.relatedTarget))
      dismissResults();
  });
  document.defaultView?.addEventListener("blur", () => {
    if (form.contains(document.activeElement)) dismissResults();
  });
  form.addEventListener("keydown", (event) => {
    if (composing || event.isComposing) return;
    if (event.key === "Escape" && query.value) {
      event.preventDefault();
      clear();
      notify("");
      query.focus();
    } else if (event.key === "ArrowDown" && event.target === query && !panel.hidden) {
      event.preventDefault();
      (results.querySelector("button") ?? contents).focus();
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
