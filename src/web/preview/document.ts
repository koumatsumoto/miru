import type { renderDiagramPng } from "@koumatsumoto/miru-diagram/browser";
import type { Theme } from "../../shared/theme";
import { palette, themeVariables } from "../colors";
import documentCss from "../document.css?inline";
import type { PreviewSource } from "../file-modes";
import syntaxCss from "../reading/syntax.css?inline";
import { highlightBlocks, parseDocument } from "../reading/worker-client";
import { applyTokens, codeDisplayText, plainCode } from "../reading/token-dom";
import { checkDocumentLimits, markdownDom } from "./markdown-dom";
import { resolveImages, type ReadResource } from "./images";

const csp =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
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
  let html = "<" + name;
  for (const attribute of element.attributes)
    html += " " + attribute.name + '="' + escape(attribute.value) + '"';
  html += ">";
  if (voidTags.has(name)) return html;
  for (let child = element.firstChild; child; child = child.nextSibling) html += serialize(child);
  return html + "</" + name + ">";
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
      figure.append(image, details);
      pre.replaceWith(figure);
      details.append(summary, pre);
    } catch (error) {
      if (signal.aborted) return;
      const message = doc.createElement("p");
      message.className = "mermaid-error";
      message.textContent = error instanceof Error ? error.message : "図を描画できません。";
      pre.before(message);
    }
  }
}
async function markdown(source: string, theme: Theme, resource: ReadResource, signal: AbortSignal) {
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
function contentNotice(text: string) {
  const element = document.createElement("p");
  element.className = "message";
  element.textContent = text;
  return element;
}

export async function renderPreview(
  source: PreviewSource,
  theme: Theme,
  resource: ReadResource,
  signal: AbortSignal,
) {
  if (source.kind === "markdown") {
    if (source.text === "") return contentNotice("このMarkdownファイルは空です。");
    return markdown(source.text, theme, resource, signal);
  }
  const wrapper = document.createElement("div");
  wrapper.className = "image-preview";
  const image = document.createElement("img");
  image.alt = "選択した画像";
  image.addEventListener(
    "error",
    () => {
      if (!signal.aborted)
        image.replaceWith(
          contentNotice("画像を表示できません。ファイルの内容または画像形式を確認してください。"),
        );
    },
    { once: true },
  );
  image.src = "data:" + source.mime + ";base64," + source.data;
  wrapper.append(image);
  return wrapper;
}
