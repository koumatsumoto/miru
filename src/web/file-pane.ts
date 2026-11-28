import type { State } from "../shared/viewer-api";
import type { ViewerClient } from "./api";
import { renderDiff } from "./diff";
import { element } from "./dom";
import { createLoadingSkeleton, skeletonDelay } from "./loading-skeleton";
import { disposePreview, renderPreview } from "./preview";
import { renderCode } from "./syntax";
import type { Mode, TabView } from "./tab-view";
import { currentTheme } from "./theme";

export function createFilePane(api: ViewerClient) {
  const content = element("content");
  let generation = 0;
  function message(text: string) {
    const p = document.createElement("p");
    p.className = "message";
    p.textContent = text;
    content.replaceChildren(p);
  }
  function updateControls(entry: State["selected"], mode: Mode | undefined, busy: boolean) {
    element("file-bar").hidden = !entry;
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-mode]")) {
      button.classList.toggle("active", button.dataset.mode === mode);
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
      button.disabled = busy || !entry;
    }
    element("diff-options").hidden = mode !== "diff" || !entry;
  }
  async function show(entry: State["selected"], view: TabView, keepContent = false) {
    const current = ++generation;
    const { context, mode, stage } = view;
    disposePreview();
    element("external").hidden = true;
    if (!entry) {
      element("file-name").textContent = "";
      content.replaceChildren();
      content.removeAttribute("aria-busy");
      return;
    }
    element("file-name").textContent = entry.name;
    if (!keepContent) content.replaceChildren();
    content.setAttribute("aria-busy", "true");
    const loadingTimer = setTimeout(() => {
      if (current === generation) content.replaceChildren(createLoadingSkeleton());
    }, skeletonDelay);
    try {
      let view: HTMLElement;
      if (mode === "diff") {
        const result = await api("diff", { id: entry.id, stage }, context);
        if (current !== generation) return;
        if (result.message) {
          message(result.message);
          return;
        }
        view = renderDiff(result.before, result.after);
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
        element("external").hidden = file.mime !== "text/html";
        if (mode === "code") {
          const source =
            file.binary || file.data ? "この画像・バイナリのソースは表示できません。" : file.text;
          view = await renderCode(
            source,
            file.binary || file.data ? "" : entry.name,
            currentTheme(),
          );
        } else
          view = await renderPreview(file, currentTheme(), entry.name, (reference) =>
            api("resource", { id: entry.id, reference }, context),
          );
      }
      if (current === generation) content.replaceChildren(view);
    } catch (error) {
      if (current === generation)
        message(`${(error as Error).message} 削除済みファイルは差分を選んでください。`);
    } finally {
      clearTimeout(loadingTimer);
      if (current === generation) content.removeAttribute("aria-busy");
    }
  }
  return { show, updateControls };
}
