import type { LineLocation, State } from "../shared/viewer-api";
import type { ViewerClient } from "./api";
import { availableModes, displayMode, externalKind } from "./file-modes";
import { renderDiff } from "./diff";
import { element, errorMessage, notify } from "./dom";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";
import { disposePreview, renderPreview, renderSource, type SourceView } from "./preview/document";
import { readMode, type Mode, type TabView } from "./tab-view";
import { currentTheme } from "./theme";
import { createCodeRangeGutter, type SourceSelection } from "./reading/code-range-gutter";

export function createFilePane(api: ViewerClient) {
  const content = element("content");
  const fileName = element("file-name");
  const modeButtons = document.querySelectorAll<HTMLButtonElement>("[data-mode]");
  let pendingRead:
    | {
        controller: AbortController;
        selection: SourceSelection | undefined;
        retainedSource: HTMLElement | undefined;
        location: LineLocation | undefined;
      }
    | undefined;
  // Only an unread explicit reference can survive a failed same-file sync.
  let unreadLocation: LineLocation | undefined;
  let themedPreview = false;
  let rangeGutter: ReturnType<typeof createCodeRangeGutter> | undefined;
  let clearPaneNotice: (() => void) | undefined;
  function message(text: string) {
    const p = document.createElement("p");
    p.className = "message";
    p.textContent = text;
    content.replaceChildren(p);
  }
  function updateControls(entry: State["selected"], busy: boolean) {
    element("file-bar").hidden = !entry;
    element("external").hidden = !externalKind(entry);
    const choices = availableModes(entry);
    for (const button of modeButtons) {
      const choice = readMode(button.dataset["mode"]);
      button.disabled = busy || !choice || !choices.includes(choice);
    }
  }
  // A Git update can change which modes are available without displaying a different mode.
  function presentMode(mode: Mode | undefined) {
    for (const button of modeButtons) {
      const choice = readMode(button.dataset["mode"]);
      const active = choice !== undefined && choice === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    element("diff-options").hidden = mode !== "diff";
  }
  async function show(
    entry: State["selected"],
    view: TabView,
    keepContent = false,
    location?: LineLocation,
  ) {
    // An in-app sync keeps this file and mode. Keep its range even if another
    // sync supersedes the replacement read before a new gutter can render.
    // Keep the one-shot reference until the first replacement gutter can actually paint it.
    if (keepContent) location ??= pendingRead?.location ?? unreadLocation;
    unreadLocation = undefined;
    const selection =
      keepContent && !location ? (rangeGutter?.selection() ?? pendingRead?.selection) : undefined;
    // A sync of the same source keeps the reader geometry, even across a second pending sync.
    const retainedSource =
      keepContent && !location ? (rangeGutter?.element ?? pendingRead?.retainedSource) : undefined;
    pendingRead?.controller.abort();
    pendingRead = undefined;
    clearPaneNotice?.();
    clearPaneNotice = undefined;
    rangeGutter?.dispose();
    rangeGutter = undefined;
    themedPreview = false;
    const { context, stage } = view;
    const mode = displayMode(entry, view.mode);
    presentMode(mode);
    disposePreview();
    const name = entry?.name ?? "";
    fileName.textContent = name;
    fileName.title = entry?.path ?? name;
    if (!entry) {
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    if (!mode) {
      if (location) clearPaneNotice = notify("行番号はUTF-8のコード表示でのみ指定できます。");
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pendingRead = { controller, selection, location, retainedSource };
    if (retainedSource) retainedSource.inert = true;
    if (!keepContent) content.replaceChildren();
    content.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (!retainedSource && !signal.aborted) content.replaceChildren(createLoadingSkeleton());
    }, skeletonDelay);
    try {
      let view: HTMLElement;
      let lineSource: (SourceView & { relativePath: string }) | undefined;
      if (mode === "diff") {
        const result = await api("diff", { id: entry.id, stage }, context, signal);
        if (signal.aborted) return;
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
        const file = await api("read", { id: entry.id }, context, signal).catch(
          (error: unknown) => {
            if (mode === "code" && !signal.aborted) unreadLocation = location;
            throw error;
          },
        );
        if (signal.aborted) return;
        // Only the isolated Markdown document bakes its theme into the rendered result.
        const rawMode = mode === "code" || file.mime === "text/html";
        themedPreview = !rawMode && !file.binary && file.mime === "text/markdown";
        const rendered = rawMode
          ? await renderSource(file, entry.name)
          : await renderPreview(file, currentTheme(), entry.name, (reference) =>
              api("resource", { id: entry.id, reference }, context, signal),
            );
        if (!rendered || signal.aborted) return;
        view = rendered.element;
        if (rendered.source !== undefined && file.relativePath)
          lineSource = { ...rendered, relativePath: file.relativePath };
      }
      if (signal.aborted) return;
      if (lineSource) {
        rangeGutter = createCodeRangeGutter(lineSource.element, {
          source: lineSource.source,
          relativePath: lineSource.relativePath,
          ...(location ? { location } : {}),
          ...(selection ? { selection } : {}),
          clipboard: (text) => navigator.clipboard.writeText(text),
        });
        if (rangeGutter.locationOutOfRange)
          clearPaneNotice = notify("指定された行はファイルの範囲外です。");
        content.replaceChildren(rangeGutter.element);
        rangeGutter.reveal();
      } else {
        content.replaceChildren(view);
        if (location) clearPaneNotice = notify("行番号はUTF-8のコード表示でのみ指定できます。");
      }
    } catch (error) {
      if (!signal.aborted) {
        const text = errorMessage(error);
        message(text);
        clearPaneNotice = notify(text);
      }
    } finally {
      clearTimeout(loadingTimer);
      if (!signal.aborted) {
        pendingRead = undefined;
        content.removeAttribute("aria-busy");
      }
    }
  }
  return {
    show,
    updateControls,
    hasSourceGutter: () => rangeGutter?.element.parentElement === content,
    needsThemeRefresh: () => themedPreview,
  };
}
