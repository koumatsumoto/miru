import type { LineLocation, State } from "../shared/viewer-api";
import type { ViewerClient } from "./api";
import { availableModes, displayMode, externalKind } from "./file-modes";
import { renderDiff } from "./diff";
import { element, errorMessage, notify } from "./dom";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";
import { disposePreview, renderPreview, renderSource } from "./preview/document";
import { readMode, type Mode, type TabView } from "./tab-view";
import { currentTheme } from "./theme";
import { createCodeRangeGutter } from "./reading/code-range-gutter";
import { sourceLines } from "./reading/source-locations";

export function createFilePane(api: ViewerClient) {
  const content = element("content");
  let generation = 0;
  let themedPreview = false;
  let rangeGutter: ReturnType<typeof createCodeRangeGutter> | undefined;
  let clearFailure: (() => void) | undefined;
  function message(text: string) {
    const p = document.createElement("p");
    p.className = "message";
    p.textContent = text;
    content.replaceChildren(p);
  }
  function updateControls(entry: State["selected"], mode: Mode | undefined, busy: boolean) {
    element("file-bar").hidden = !entry;
    element("external").hidden = !externalKind(entry);
    mode = displayMode(entry, mode);
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-mode]")) {
      const choice = readMode(button.dataset["mode"]);
      const active = choice !== undefined && choice === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      button.disabled = busy || !choice || !availableModes(entry).includes(choice);
    }
    element("diff-options").hidden = mode !== "diff" || !entry;
  }
  async function show(
    entry: State["selected"],
    view: TabView,
    keepContent = false,
    location?: LineLocation,
  ) {
    const current = ++generation;
    clearFailure?.();
    clearFailure = undefined;
    rangeGutter?.dispose();
    rangeGutter = undefined;
    themedPreview = false;
    const { context, stage } = view;
    const mode = displayMode(entry, view.mode);
    disposePreview();
    if (!entry) {
      element("file-name").textContent = "";
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    element("file-name").textContent = entry.name;
    if (!mode) {
      if (location) notify("行番号はUTF-8のコード表示でのみ指定できます。");
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    if (!keepContent) content.replaceChildren();
    content.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (current === generation) content.replaceChildren(createLoadingSkeleton());
    }, skeletonDelay);
    try {
      let view: HTMLElement;
      let lineSource: { text: string; relativePath: string } | undefined;
      if (mode === "diff") {
        const result = await api("diff", { id: entry.id, stage }, context);
        if (current !== generation) return;
        if (result.message) {
          message(result.message);
          return;
        }
        view = await renderDiff(result.before, result.after);
        if (result.notice) {
          const wrapper = document.createElement("div");
          wrapper.className = "diff-notice";
          const notice = document.createElement("p");
          notice.className = "message";
          notice.textContent = result.notice;
          wrapper.append(notice, view);
          view = wrapper;
        }
      } else {
        const file = await api("read", { id: entry.id }, context);
        if (current !== generation) return;
        if (mode === "code" || file.mime === "text/html") {
          view = await renderSource(file, entry.name);
        } else {
          // Only the isolated Markdown document bakes its theme into the rendered result.
          themedPreview = !file.binary && file.mime === "text/markdown";
          view = await renderPreview(file, currentTheme(), entry.name, (reference) =>
            api("resource", { id: entry.id, reference }, context),
          );
        }
        if (
          view instanceof HTMLPreElement &&
          !file.binary &&
          file.relativePath &&
          (!file.data || file.mime === "image/svg+xml") &&
          (mode === "code" || file.mime !== "text/markdown")
        )
          lineSource = { text: view.textContent ?? "", relativePath: file.relativePath };
      }
      if (current !== generation) return;
      if (lineSource && view instanceof HTMLPreElement) {
        if (location && !sourceLines(lineSource.text, location)) {
          notify("指定された行はファイルの範囲外です。");
          location = undefined;
        }
        rangeGutter = createCodeRangeGutter(view, {
          source: lineSource.text,
          relativePath: lineSource.relativePath,
          ...(location ? { location } : {}),
          clipboard: (text) => navigator.clipboard.writeText(text),
        });
        content.replaceChildren(rangeGutter.element);
        rangeGutter.reveal();
      } else {
        content.replaceChildren(view);
        if (location) notify("行番号はUTF-8のコード表示でのみ指定できます。");
      }
    } catch (error) {
      if (current === generation) {
        const text = errorMessage(error);
        message(text);
        clearFailure = notify(text);
      }
    } finally {
      clearTimeout(loadingTimer);
      if (current === generation) content.removeAttribute("aria-busy");
    }
  }
  return {
    show,
    updateControls,
    hasSourceGutter: () => rangeGutter?.element.parentElement === content,
    needsThemeRefresh: () => themedPreview,
  };
}
