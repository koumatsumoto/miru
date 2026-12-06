import type { CodeSource } from "../file-modes";
import { isHighlightable } from "./limits";
import { applyTokens, codeDisplayText, plainCode } from "./token-dom";
import { highlightBlocks } from "./worker-client";

export interface SourceView {
  element: HTMLPreElement;
  source: string;
}

type FileView = { element: HTMLElement; source?: never } | SourceView;

function renderCode(source: string, filename: string, signal: AbortSignal): SourceView {
  const display = codeDisplayText(source);
  const element = plainCode(display);
  if (isHighlightable(source))
    void highlightBlocks([{ source, hint: { filename } }]).then(([result]) => {
      if (signal.aborted || result?.status !== "ok") return;
      const doc = element.ownerDocument;
      function paint() {
        if (signal.aborted) return;
        // Between pressing the mouse and moving it the selection is still collapsed.
        // Leave its anchor in place until the browser finishes the drag.
        if (element.matches(":active")) {
          const waiting = new AbortController();
          const options = { capture: true, signal: AbortSignal.any([signal, waiting.signal]) };
          const released = () => {
            waiting.abort();
            requestAnimationFrame(paint);
          };
          doc.addEventListener("pointerup", released, options);
          doc.addEventListener("pointercancel", released, options);
          doc.defaultView?.addEventListener("blur", released, options);
          return;
        }
        const selection = doc.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(element, true))
          doc.addEventListener("selectionchange", paint, { once: true, signal });
        else applyTokens(element, display, result);
      }
      paint();
    });
  return { element, source };
}

export function renderSource(source: CodeSource, filename: string, signal: AbortSignal): FileView {
  if (source.kind === "unavailable") return { element: plainCode(source.text) };
  if (source.kind === "svg") {
    // SVG is still delivered as image bytes; only the selected file's source is displayed.
    const binary = atob(source.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return renderCode(
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes),
      filename,
      signal,
    );
  }
  return renderCode(source.text, filename, signal);
}
