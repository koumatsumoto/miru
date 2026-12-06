import type { renderDiagramPng } from "@koumatsumoto/miru-diagram/browser";
import type { Theme } from "../../shared/theme";
import { isRasterMime, type Content } from "../../shared/viewer-api";
import { palette, themeVariables } from "../colors";
import documentCss from "../document.css?inline";
import syntaxCss from "../reading/syntax.css?inline";
import { cancelReading, highlightBlocks, parseDocument } from "../reading/worker-client";
import { isHighlightable } from "../reading/limits";
import { applyTokens, codeDisplayText, plainCode } from "../reading/token-dom";
import { checkDocumentLimits, markdownDom } from "./markdown-dom";
import { resolveImages, type ReadResource } from "./images";

let lifetime = new AbortController();
export function disposePreview() {
  lifetime.abort();
  lifetime = new AbortController();
  cancelReading();
}
const csp =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; navigate-to 'none'";
const voidTags = new Set(["img", "br", "hr"]);
const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;");

// Only the DOM produced by markdownDom and first-party preview components is serialized.
// Encode CR explicitly because an HTML parser otherwise normalizes CRLF.
function serialize(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escape(node.nodeValue ?? "");
  const element = node as HTMLElement;
  const name = element.localName;
  const attributes = Array.from(
    element.attributes,
    (value) => " " + value.name + '="' + escape(value.value) + '"',
  ).join("");
  const start = "<" + name + attributes + ">";
  return voidTags.has(name)
    ? start
    : start + Array.from(element.childNodes, serialize).join("") + "</" + name + ">";
}
function frame(root: HTMLElement, theme: Theme) {
  const iframe = document.createElement("iframe");
  iframe.title = "隔離プレビュー";
  iframe.className = "document-preview";
  iframe.setAttribute("sandbox", "");
  iframe.referrerPolicy = "no-referrer";
  iframe.srcdoc =
    '<!doctype html><html lang="ja" class="document-preview" data-theme="' +
    theme +
    '"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"><meta name="referrer" content="no-referrer">' +
    "<style>:root{" +
    themeVariables(theme) +
    ";color-scheme:" +
    theme +
    "}" +
    documentCss +
    syntaxCss +
    "</style></head>" +
    serialize(root) +
    "</html>";
  return iframe;
}
function previewFallback(source: string) {
  const panel = document.createElement("div");
  const notice = document.createElement("p");
  notice.className = "message";
  notice.textContent = "Markdown のプレビューを表示できません。原文を表示します。";
  panel.append(notice, plainCode(codeDisplayText(source)));
  return panel;
}
const maxDiagramsPerDocument = 8;
const diagramTimeBudgetMs = 5_000;

function loadDiagramRenderer(signal: AbortSignal) {
  return new Promise<typeof renderDiagramPng | undefined>((resolve) => {
    const timeout = setTimeout(stop, diagramTimeBudgetMs);
    signal.addEventListener("abort", stop, { once: true });
    function stop() {
      finish();
    }
    function finish(renderer?: typeof renderDiagramPng) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      resolve(renderer);
    }
    // The bundled module is local. Loading it cannot be aborted, but a viewer can stop waiting.
    void import("@koumatsumoto/miru-diagram/browser").then(
      ({ renderDiagramPng }) => finish(renderDiagramPng),
      stop,
    );
  });
}

async function diagrams(nodes: HTMLPreElement[], theme: Theme, signal: AbortSignal) {
  if (!nodes.length || signal.aborted) return;
  const deadline = performance.now() + diagramTimeBudgetMs;
  const render = await loadDiagramRenderer(signal);
  const { bg, canvas, fg, muted, accent, selected } = palette[theme];
  const colors = { bg, canvas, fg, muted, accent, selected };
  for (const [index, pre] of nodes.entries()) {
    if (signal.aborted) return;
    const doc = pre.ownerDocument;
    try {
      if (index >= maxDiagramsPerDocument)
        throw new Error(`Mermaidは1文書につき${maxDiagramsPerDocument}個まで表示できます。`);
      // Yield between diagrams so a new file or theme can supersede this preview.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) return;
      if (performance.now() >= deadline) throw new Error("図を描画できる時間を超えました。");
      if (!render) throw new Error("図を描画できません。");
      const { kind, png } = render(pre.textContent ?? "", colors);
      const figure = doc.createElement("figure");
      figure.className = "mermaid-figure";
      const image = doc.createElement("img");
      image.alt =
        {
          flow: "フローチャート",
          sequence: "シーケンス図",
          er: "ER図",
          pie: "円グラフ",
          state: "状態図",
          timeline: "タイムライン",
          class: "クラス図",
        }[kind] + "（ソースを展開して内容を確認できます）";
      image.src = png;
      const details = doc.createElement("details");
      const summary = doc.createElement("summary");
      summary.textContent = "Mermaidソース";
      details.append(summary, pre.cloneNode(true));
      figure.append(image, details);
      pre.replaceWith(figure);
    } catch (error) {
      if (signal.aborted) return;
      const message = doc.createElement("p");
      message.className = "mermaid-error";
      message.textContent = error instanceof Error ? error.message : "図を描画できません。";
      pre.before(message);
    }
  }
}
async function markdown(source: string, theme: Theme, resource: ReadResource) {
  const { signal } = lifetime;
  const active = () => !signal.aborted;
  const parsed = await parseDocument(source);
  if (!active()) return;
  if (!parsed) return previewFallback(source);
  try {
    const dom = markdownDom(
      document.implementation.createHTMLDocument(),
      parsed.document,
      source,
      new Map(parsed.fences.map(({ from, languageId }) => [from, languageId])),
    );
    const color = async () => {
      const results = await highlightBlocks(
        dom.highlights.map(({ source, languageId }) => ({ source, hint: { languageId } })),
      );
      if (active())
        for (const [i, { node, source }] of dom.highlights.entries())
          applyTokens(node, codeDisplayText(source), results[i]);
    };
    await Promise.all([
      color(),
      resolveImages(dom.images, resource, active),
      diagrams(dom.diagrams, theme, signal),
    ]);
    if (!active()) return;
    checkDocumentLimits(dom.root);
    return frame(dom.root, theme);
  } catch {
    return active() ? previewFallback(source) : undefined;
  }
}
export interface SourceView {
  element: HTMLPreElement;
  source: string;
}

type FileView = { element: HTMLElement; source?: never } | SourceView;

function renderCode(source: string, filename: string): SourceView {
  const display = codeDisplayText(source);
  const element = plainCode(display);
  const { signal } = lifetime;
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

const unsupportedContent = "バイナリまたはUTF-8以外のテキストは表示できません。";

function contentNotice(text: string): FileView {
  const element = document.createElement("p");
  element.className = "message";
  element.textContent = text;
  return { element };
}

export async function renderSource(content: Content, filename: string): Promise<FileView> {
  if (content.binary) return contentNotice(unsupportedContent);
  if (content.mime === "image/svg+xml") {
    // SVG is still delivered as image bytes; only the selected file's source is displayed.
    const binary = atob(content.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return renderCode(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), filename);
  }
  if (content.data || isRasterMime(content.mime))
    return { element: plainCode("この画像・バイナリのソースは表示できません。") };
  return renderCode(content.text, filename);
}

export async function renderPreview(
  content: Content,
  theme: Theme,
  filename: string,
  resource: ReadResource,
): Promise<FileView | undefined> {
  if (content.binary) return contentNotice(unsupportedContent);
  if (isRasterMime(content.mime) && !content.data) return contentNotice("画像ファイルが空です。");
  if (content.mime === "text/markdown") {
    if (content.text === "") return contentNotice("このMarkdownファイルは空です。");
    const element = await markdown(content.text, theme, resource);
    return element ? { element } : undefined;
  }
  if (content.mime === "image/svg+xml") return renderSource(content, filename);
  if (content.mime.startsWith("image/")) {
    const wrapper = document.createElement("div");
    wrapper.className = "image-preview";
    const image = document.createElement("img");
    image.alt = "選択した画像";
    const { signal } = lifetime;
    image.addEventListener(
      "error",
      () => {
        if (!signal.aborted)
          image.replaceWith(
            contentNotice("画像を表示できません。ファイルの内容または画像形式を確認してください。")
              .element,
          );
      },
      { once: true },
    );
    image.src = "data:" + content.mime + ";base64," + content.data;
    wrapper.append(image);
    return { element: wrapper };
  }
  return renderCode(content.text, filename);
}
