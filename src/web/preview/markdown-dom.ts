import {
  originalCodeText,
  type Block,
  type Inline,
  type DocumentNode,
} from "@koumatsumoto/miru-markdown";
import { isDiagramFence } from "../reading/fence-policy";
import { codeDisplayText } from "../reading/token-dom";
import { RawHtml } from "./raw-html";
import type { ImageJob } from "./images";

const maxDomNodes = 100_000;
const maxDomDepth = 128;

function imageDimension(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/u.test(value)) return;
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : undefined;
}

function unsupportedMarkdownNode(_node: never): never {
  throw new Error("Unsupported Markdown node");
}

export function checkDocumentLimits(root: HTMLElement) {
  const stack = [{ parent: root as Element, depth: 0 }];
  let count = 0;
  while (stack.length) {
    const { parent, depth } = stack.pop()!;
    count += parent.childNodes.length;
    if (count > maxDomNodes) throw new Error("Preview DOM node limit");
    if (depth > maxDomDepth) throw new Error("Preview DOM nesting limit");
    for (const child of parent.children) stack.push({ parent: child, depth: depth + 1 });
  }
}

export function markdownDom(
  doc: Document,
  ast: DocumentNode,
  source: string,
  selected: ReadonlyMap<number, string>,
) {
  const root = doc.body;
  const images: ImageJob[] = [];
  const diagrams: HTMLPreElement[] = [];
  const highlights: Array<{ node: HTMLElement; source: string; languageId: string }> = [];
  const depths = new WeakMap<HTMLElement, number>([[root, 0]]);
  let count = 0;
  function append(node: Node, parent: HTMLElement) {
    if (++count > maxDomNodes) throw new Error("Preview DOM node limit");
    parent.append(node);
  }
  function element<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, name: K) {
    const depth = depths.get(parent)! + 1;
    if (depth > maxDomDepth) throw new Error("Preview DOM nesting limit");
    const node = doc.createElement(name);
    append(node, parent);
    depths.set(node, depth);
    return node;
  }
  function text(parent: HTMLElement, value: string) {
    if (value) append(doc.createTextNode(value), parent);
  }
  function image(parent: HTMLElement, attrs: Map<string, string>) {
    const node = element(parent, "img");
    const alt = attrs.get("alt") ?? "";
    node.alt = alt;
    const title = attrs.get("title");
    if (title !== undefined) node.title = title;
    const width = imageDimension(attrs.get("width"));
    const height = imageDimension(attrs.get("height"));
    if (width !== undefined) node.setAttribute("width", String(width));
    if (height !== undefined) node.setAttribute("height", String(height));
    if (width && height) {
      // max-width can shrink the preview. Scale the author's box, not the image's natural ratio.
      node.style.aspectRatio = `${width} / ${height}`;
      node.style.height = "auto";
    }
    images.push({ node, reference: attrs.get("src") ?? "", alt });
  }
  const render = { text, element, image };
  function plain(nodes: Inline[]): string {
    return nodes
      .map((node) => {
        switch (node.kind) {
          case "text":
          case "codeSpan":
            return node.value;
          case "softBreak":
          case "hardBreak":
            return " ";
          case "emphasis":
          case "strong":
          case "delete":
          case "link":
          case "image":
            return plain(node.children);
          case "rawHtml":
            return "";
          default:
            return unsupportedMarkdownNode(node);
        }
      })
      .join("");
  }
  function inline(parent: HTMLElement, nodes: Inline[]) {
    // Table cells and tight list items can contain flow content directly.
    const raw = new RawHtml(parent, render, !["th", "td", "li"].includes(parent.localName));
    for (const node of nodes) {
      const next = raw.parent;
      switch (node.kind) {
        case "text":
          text(next, node.value);
          break;
        case "softBreak":
          text(next, "\n");
          break;
        case "hardBreak":
          element(next, "br");
          break;
        case "codeSpan":
          text(element(next, "code"), node.value);
          break;
        case "link":
          inline(element(next, "span"), node.children);
          break;
        case "emphasis":
          inline(element(next, "em"), node.children);
          break;
        case "strong":
          inline(element(next, "strong"), node.children);
          break;
        case "delete":
          inline(element(next, "del"), node.children);
          break;
        case "rawHtml":
          raw.append(node.value);
          break;
        case "image": {
          const attrs = new Map([
            ["src", node.destination],
            ["alt", plain(node.children)],
          ]);
          if (node.title !== null) attrs.set("title", node.title);
          image(next, attrs);
          break;
        }
        default:
          unsupportedMarkdownNode(node);
      }
    }
  }
  function task(parent: HTMLElement, state: "checked" | "unchecked" | null) {
    if (!state) return;
    const check = element(parent, "span");
    check.className = "task-check";
    check.setAttribute("role", "img");
    check.setAttribute("aria-label", state === "checked" ? "完了" : "未完了");
    text(check, state === "checked" ? "☑" : "☐");
    text(parent, " ");
  }
  function blocks(
    parent: HTMLElement,
    nodes: Block[],
    tight = false,
    taskState: "checked" | "unchecked" | null = null,
  ) {
    const raw = new RawHtml(parent, render);
    for (const node of nodes) {
      const next = raw.parent;
      switch (node.kind) {
        case "paragraph": {
          const p = tight ? next : element(next, "p");
          task(p, taskState);
          taskState = null;
          inline(p, node.children);
          break;
        }
        case "heading":
          inline(element(next, `h${node.level as 1 | 2 | 3 | 4 | 5 | 6}`), node.children);
          break;
        case "blockQuote":
          blocks(element(next, "blockquote"), node.children);
          break;
        case "thematicBreak":
          element(next, "hr");
          break;
        case "list": {
          const list = element(next, node.ordered ? "ol" : "ul");
          if (node.ordered && node.start !== 1) list.setAttribute("start", String(node.start));
          // Keep list semantics when an entire list uses custom task markers.
          if (node.children.some((item) => item.task)) list.setAttribute("role", "list");
          for (const item of node.children) {
            const li = element(list, "li");
            if (item.task) li.className = "task-list-item";
            blocks(li, item.children, node.tight, item.task);
          }
          break;
        }
        case "table": {
          const table = element(next, "table");
          const head = element(table, "thead");
          const cells = (where: HTMLElement, row: typeof node.header, name: "th" | "td") => {
            const tr = element(where, "tr");
            for (const [i, cell] of row.entries()) {
              const td = element(tr, name);
              const align = node.align[i];
              if (align) td.className = "align-" + align;
              inline(td, cell.children);
            }
          };
          cells(head, node.header, "th");
          if (node.rows.length) {
            const body = element(table, "tbody");
            for (const row of node.rows) cells(body, row, "td");
          }
          break;
        }
        case "codeBlock": {
          const pre = element(next, "pre");
          const code = element(pre, "code");
          const value = originalCodeText(node, source);
          if (node.form === "fenced" && isDiagramFence(node.info)) {
            // Keep the exact diagram input while giving each standalone CR a visible break.
            let from = 0;
            for (const { index } of value.matchAll(/\r(?!\n)/gu)) {
              const end = index + 1;
              text(code, value.slice(from, end));
              element(code, "br");
              from = end;
            }
            text(code, value.slice(from));
            diagrams.push(pre);
          } else {
            text(code, codeDisplayText(value));
            const languageId = selected.get(node.range.from);
            if (languageId) highlights.push({ node: code, source: value, languageId });
          }
          break;
        }
        case "rawHtml":
          raw.append(node.value);
          break;
        case "definition":
          break;
        default:
          unsupportedMarkdownNode(node);
      }
    }
  }
  blocks(root, ast.children);
  return { root, images, diagrams, highlights };
}
