import { foldSearchText } from "../shared/search-case";
import type { LineLocation, SelectedFile, Stage, State, ViewContext } from "../shared/viewer-api";
import { ApiError, reconnect, type ViewerClient } from "./api";
import { renderDiff } from "./diff";
import { element, errorMessage, notifyIfUnchanged } from "./dom";
import {
  classifySource,
  externalKind,
  resolveMode,
  supportsMode,
  type FileSource,
} from "./file-modes";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";
import { renderPreview } from "./preview/document";
import { createCodeRangeGutter, type SourceSelection } from "./reading/code-range-gutter";
import { sourceLineContent } from "./reading/source-locations";
import { renderSource, type SourceView } from "./reading/source-view";
import { cancelReading } from "./reading/worker-client";
import { readMode, type Mode, type TabView } from "./tab-view";
import { currentTheme } from "./theme";

/** A search hint lives only until this read or its same-file retry completes. */
export type ReadingLocation = LineLocation & { searchTerm?: string };

// Selections read the current file and Git state; a sync also keeps the reader’s place.
// Redisplaying changes the presentation of the selection already loaded.
export type FilePaneAction = "select" | "sync" | "redisplay";

type FileData = {
  entry: SelectedFile;
  controller: AbortController;
  source?: FileSource;
  sourceError?: string;
  stages: Stage[];
  candidates?: Stage[];
  gitError?: string;
  sourceReady?: Promise<void>;
  sourceRead?: symbol;
  stagesReady?: Promise<void>;
  parkedSource?: SourcePosition;
};

type SourcePosition = { left: number; top: number; selection: SourceSelection | undefined };

export function createFilePane(api: ViewerClient) {
  const content = element("content");
  const fileName = element("file-name");
  const fileBar = element("file-bar");
  const modeButtons = document.querySelectorAll<HTMLButtonElement>("[data-mode]");
  const diffOptions = element("diff-options");
  const stageControl = element<HTMLSelectElement>("stage");
  let selected: State["selected"] = null;
  let busy = true;
  let data: FileData | undefined;
  let effectiveMode: Mode | undefined;
  let committedMode: Mode | undefined;
  // The committed rendering may still be awaiting colors or an image decode.
  let presentation: AbortController | undefined;
  let pendingRead:
    | {
        requestedMode: Mode;
        selection: SourceSelection | undefined;
        retainedSource: HTMLElement | undefined;
        location: ReadingLocation | undefined;
        recoveredPosition: SourcePosition | undefined;
      }
    | undefined;
  // A failed same-file sync can be retried without losing the reader's view.
  let unreadLocation: ReadingLocation | undefined;
  let unreadPosition: SourcePosition | undefined;
  let themedPreview = false;
  let rangeGutter: ReturnType<typeof createCodeRangeGutter> | undefined;
  let clearPaneNotice: (() => void) | undefined;
  function message(text: string) {
    const p = document.createElement("p");
    p.className = "message";
    p.textContent = text;
    content.replaceChildren(p);
  }
  function available() {
    const current = selected && data?.entry.id === selected.id ? data : undefined;
    return { ...current?.source, stages: current?.stages ?? [] };
  }
  function renderControls() {
    fileBar.hidden = !selected;
    const choices = available();
    for (const button of modeButtons) {
      const choice = readMode(button.dataset["mode"]);
      const supported = choice !== undefined && supportsMode(choices, choice);
      if (!supported && document.activeElement === button) content.focus({ preventScroll: true });
      button.hidden = choice !== "diff" && !supported;
      button.disabled = busy || !supported;
    }
    for (const option of stageControl.options)
      option.disabled = !choices.stages.some((stage) => stage === option.value);
  }
  function updateControls(entry: State["selected"], pending: boolean) {
    selected = entry;
    busy = pending;
    renderControls();
  }
  async function readSource(current: FileData, context: ViewContext, signal: AbortSignal) {
    // A fresh read supersedes an earlier reply even if its underlying body has already arrived.
    const version = Symbol();
    current.sourceRead = version;
    const ownsResult = () => current.sourceRead === version && !signal.aborted;
    try {
      const file = await api("read", { id: current.entry.id }, context, signal);
      if (!ownsResult()) return;
      current.source = classifySource(file);
      delete current.sourceError;
    } catch (error) {
      if (!ownsResult()) return;
      delete current.source;
      current.sourceError = errorMessage(error);
    }
    renderControls();
  }
  function readStages(current: FileData, context: ViewContext, signal: AbortSignal) {
    return api("diff-stages", { id: current.entry.id }, context, signal).then(
      (result) => {
        if (signal.aborted) return;
        current.stages = result.stages;
        current.candidates = result.candidates ?? result.stages;
        if (result.message === undefined) delete current.gitError;
        else current.gitError = result.message;
        renderControls();
      },
      (error: unknown) => {
        if (!signal.aborted)
          current.gitError =
            error instanceof ApiError && error.status === 403
              ? reconnect
              : "差分を取得できませんでした。ファイルを選び直して再試行してください。";
      },
    );
  }
  async function readComparison(
    current: FileData,
    context: ViewContext,
    stage: Stage,
    resolve: () => ReturnType<typeof resolveMode>,
    signal: AbortSignal,
  ) {
    const compare = (requested: Stage) =>
      api(
        "diff",
        {
          id: current.entry.id,
          stage: requested,
          knownCandidates: current.candidates ?? current.stages,
        },
        context,
        signal,
      );
    presentMode("diff");
    stageControl.value = stage;
    let diff = await compare(stage);
    if (signal.aborted) return;
    // A comparison can lose its text content without changing the Git status.
    if (
      diff.recheckStages === true ||
      diff.binary ||
      (!diff.message && !diff.notice && diff.before === diff.after)
    ) {
      await readStages(current, context, signal);
      if (signal.aborted) return;
      if (!current.stages.length && current.sourceReady) {
        current.sourceReady = readSource(current, context, current.controller.signal);
        await current.sourceReady;
        if (signal.aborted) return;
      }
      const next = resolve();
      if (next?.mode !== "diff") return next;
      if (next.stage !== stage) {
        // Keep the explanation for an unreadable side when its replacement can be shown.
        const unavailableNotice = diff.message ? diff.notice : undefined;
        stage = next.stage;
        stageControl.value = stage;
        diff = await compare(stage);
        if (unavailableNotice && !diff.message)
          diff = {
            ...diff,
            notice: diff.notice ? unavailableNotice + " " + diff.notice : unavailableNotice,
          };
      }
    }
    return { mode: "diff" as const, stage, diff };
  }
  function loadData(entry: SelectedFile, context: ViewContext): FileData {
    const controller = new AbortController();
    const { signal } = controller;
    const current: FileData = { entry, controller, stages: [] };
    if (!entry.deleted && externalKind(entry) !== "pdf")
      current.sourceReady = readSource(current, context, signal);
    current.stagesReady = readStages(current, context, signal);
    return current;
  }
  // A Git update can change which modes are available without displaying a different mode.
  function presentMode(mode: Mode | undefined) {
    effectiveMode = mode;
    for (const button of modeButtons) {
      const choice = readMode(button.dataset["mode"]);
      const active = choice !== undefined && choice === mode;
      button.setAttribute("aria-pressed", String(active));
    }
    // A changed file may no longer have a diff by the time keyboard navigation opens it.
    if (mode !== "diff" && diffOptions.contains(document.activeElement))
      content.focus({ preventScroll: true });
    diffOptions.hidden = mode !== "diff";
  }
  async function show(
    entry: State["selected"],
    view: TabView,
    action: FilePaneAction = "select",
    location?: ReadingLocation,
  ) {
    const keepContent = action === "sync";
    const reuseData = action === "redisplay" && entry !== null && data?.entry.id === entry.id;
    // An in-app sync keeps this file and mode. Keep its range even if another
    // sync supersedes the replacement read before a new gutter can render.
    // Keep the one-shot reference until the first replacement gutter can actually paint it.
    if (keepContent) location ??= pendingRead?.location ?? unreadLocation;
    // Switching views of the same file does not discard the place where the reader left its source.
    if (reuseData && !location && view.mode !== "code" && rangeGutter && data)
      data.parkedSource = {
        left: content.scrollLeft,
        top: content.scrollTop,
        selection: rangeGutter.selection(),
      };
    unreadLocation = undefined;
    const keepPosition = keepContent && !location;
    const recoveredPosition = keepPosition
      ? (pendingRead?.recoveredPosition ?? unreadPosition)
      : undefined;
    unreadPosition = undefined;
    const selection = keepPosition
      ? (rangeGutter?.selection() ?? pendingRead?.selection ?? recoveredPosition?.selection)
      : undefined;
    // A sync of the same source keeps the reader geometry, even across a second pending sync.
    const retainedSource = keepPosition
      ? (rangeGutter?.element ?? pendingRead?.retainedSource)
      : undefined;
    presentation?.abort();
    cancelReading();
    presentation = undefined;
    pendingRead = undefined;
    clearPaneNotice?.();
    clearPaneNotice = undefined;
    const notifyReadResult = notifyIfUnchanged();
    rangeGutter?.dispose();
    rangeGutter = undefined;
    themedPreview = false;
    const { context } = view;
    if (!reuseData) {
      const parkedSource = keepPosition ? data?.parkedSource : undefined;
      data?.controller.abort();
      data = entry ? loadData(entry, context) : undefined;
      if (data && parkedSource) data.parkedSource = parkedSource;
      renderControls();
    }
    const current = data;
    if (current && location) delete current.parkedSource;
    const previousMode = effectiveMode;
    committedMode = undefined;
    // Keep focus on the diff navigation controls while the next file is loading.
    const continuingDiff = previousMode === "diff" && view.mode === "diff";
    if (!entry || (!keepContent && !continuingDiff)) presentMode(undefined);
    const name = entry?.name ?? "";
    fileName.textContent = name;
    fileName.title = entry?.path ?? name;
    if (!entry || !current) {
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    presentation = new AbortController();
    const { signal } = presentation;
    pendingRead = {
      requestedMode: view.mode,
      selection,
      location,
      retainedSource,
      recoveredPosition,
    };
    if (retainedSource) retainedSource.inert = true;
    if (!keepContent) content.replaceChildren();
    content.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (!retainedSource && !signal.aborted) content.replaceChildren(createLoadingSkeleton());
    }, skeletonDelay);
    try {
      // A regular file can render as soon as its content is ready. Only an
      // explicit/requested Diff or a missing source mode needs to wait for Git.
      if (view.mode === "diff") {
        // The selection already started one stage check. Reuse it on first entry;
        // after leaving Diff, Git may have added a stage without removing the old one.
        if (current.stagesReady) await current.stagesReady;
        else if (!continuingDiff) await readStages(current, context, signal);
        if (signal.aborted) return;
        delete current.stagesReady;
      }
      if (view.mode !== "diff" || !current.stages.length) {
        // Leaving a comparison or finding it gone must show the current working copy, not its snapshot.
        if (
          reuseData &&
          !location &&
          current.sourceReady &&
          (previousMode === "diff" || view.mode === "diff")
        )
          current.sourceReady = readSource(current, context, current.controller.signal);
        // The next presentation of this file shares the fresh read; another file cancels it.
        if (current.sourceReady) await current.sourceReady;
      }
      if (signal.aborted) return;
      const resolve = () =>
        resolveMode({ ...current.source, stages: current.stages }, view.mode, view.stage);
      let resolved = resolve();
      if (!resolved && current.stagesReady) {
        await current.stagesReady;
        if (signal.aborted) return;
        resolved = resolve();
      }
      const display =
        resolved?.mode === "diff"
          ? await readComparison(current, context, resolved.stage, resolve, signal)
          : resolved;
      if (signal.aborted) return;
      // A working-copy failure can show a Git comparison instead of an error panel.
      // Neither replacement owns the retained source's scroll or line range.
      if (current.sourceError)
        unreadPosition = retainedSource
          ? { left: content.scrollLeft, top: content.scrollTop, selection }
          : recoveredPosition;
      if (display?.mode !== previousMode) content.replaceChildren();
      presentMode(display?.mode);
      if (location && current.sourceError) unreadLocation = location;
      if (!display) {
        const problem =
          current.sourceError ??
          current.source?.notice ??
          current.gitError ??
          (entry.deleted ? "表示できる差分がありません。" : undefined);
        if (problem) message(problem);
        else content.replaceChildren();
        if (problem && current.sourceError) clearPaneNotice = notifyReadResult(problem);
        else if (location)
          clearPaneNotice = notifyReadResult("行番号はUTF-8のコード表示でのみ指定できます。");
        return;
      }
      let renderedView: HTMLElement;
      let lineSource: (SourceView & { relativePath: string }) | undefined;
      const sourceFallback =
        view.mode !== "diff" && display.mode === "diff" ? current.sourceError : undefined;
      if (display.mode === "diff") {
        const result = display.diff;
        if (result.message) {
          message(result.message);
          return;
        }
        renderedView = await renderDiff(result.before, result.after);
        if (result.notice || sourceFallback) {
          const wrapper = document.createElement("div");
          wrapper.className = "diff-notice";
          // A file operation may own the shared status while this fallback is visible.
          const fallback =
            sourceFallback && `原文の代わりにGitの差分を表示しています。${sourceFallback}`;
          for (const text of [fallback, result.notice]) {
            if (!text) continue;
            const notice = document.createElement("p");
            notice.className = "message";
            notice.textContent = text;
            wrapper.append(notice);
          }
          wrapper.append(renderedView);
          renderedView = wrapper;
        }
      } else if (display.mode === "code") {
        const relativePath = current.source?.relativePath;
        const rendered = renderSource(display.source, entry.name, signal);
        renderedView = rendered.element;
        if (rendered.source !== undefined && relativePath)
          lineSource = { ...rendered, relativePath };
      } else {
        themedPreview = display.source.kind === "markdown";
        const rendered = await renderPreview(
          display.source,
          currentTheme(),
          (reference) => api("resource", { id: entry.id, reference }, context, signal),
          signal,
        );
        if (!rendered) return;
        renderedView = rendered;
      }
      if (signal.aborted) return;
      if (lineSource) {
        const position = recoveredPosition ?? current.parkedSource;
        const sourceSelection = selection ?? position?.selection;
        // The file may have changed since the search. Never relocate an ambiguous match.
        const staleMatch =
          location?.searchTerm !== undefined &&
          !foldSearchText(sourceLineContent(lineSource.source, location)).includes(
            foldSearchText(location.searchTerm),
          );
        rangeGutter = createCodeRangeGutter(lineSource.element, {
          source: lineSource.source,
          relativePath: lineSource.relativePath,
          ...(location && !staleMatch
            ? { location: { from: location.from, to: location.to } }
            : {}),
          ...(sourceSelection ? { selection: sourceSelection } : {}),
          clipboard: (text) => navigator.clipboard.writeText(text),
        });
        if (staleMatch)
          clearPaneNotice = notifyReadResult(
            "検索結果の行に語句が見つかりません。もう一度検索してください。",
          );
        else if (rangeGutter.locationOutOfRange)
          clearPaneNotice = notifyReadResult("指定された行はファイルの範囲外です。");
        content.replaceChildren(rangeGutter.element);
        if (position) content.scrollTo(position.left, position.top);
        delete current.parkedSource;
        rangeGutter.reveal();
      } else {
        content.replaceChildren(renderedView);
        if (sourceFallback) clearPaneNotice = notifyReadResult(sourceFallback);
        else if (location)
          clearPaneNotice = notifyReadResult("行番号はUTF-8のコード表示でのみ指定できます。");
      }
      // A readable fallback does not make a failed comparison a successful empty diff.
      if (view.mode === "diff" && display.mode !== "diff" && current.gitError && !clearPaneNotice)
        clearPaneNotice = notifyReadResult(current.gitError);
      committedMode = display.mode;
    } catch (error) {
      if (!signal.aborted) {
        const text = errorMessage(error);
        message(text);
        clearPaneNotice = notifyReadResult(text);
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
    observeDeletion(entry: SelectedFile, view: TabView) {
      // The tree may discover an external deletion while the user is still
      // reading the snapshot. Refresh its available actions without replacing it.
      if (pendingRead) {
        void show(entry, view);
        return;
      }
      data?.controller.abort();
      data = loadData(entry, view.context);
    },
    isShowing: (mode: Mode) =>
      committedMode === mode || (pendingRead?.requestedMode === mode && effectiveMode === mode),
    supports: (mode: Mode) => supportsMode(available(), mode),
    needsThemeRefresh: () => themedPreview,
  };
}
