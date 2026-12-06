import {
  parseMarkdown,
  originalRanges,
  originalCodeWithMap,
  MarkdownLimitError,
  type Block,
  type Inline,
  type Mark,
  type Range,
  type RawHtml,
} from "@koumatsumoto/miru-markdown";
import type { Language, ScanContext, TokenKind } from "@koumatsumoto/miru-highlight";
import { emitRanges, type Candidate } from "./ranges.ts";

const inlineKinds: Partial<Record<Inline["kind"], TokenKind>> = {
  codeSpan: "code",
  emphasis: "emphasis",
  strong: "strong",
  delete: "strike",
  link: "link",
  image: "link",
};
export const markdownLanguage: Language = {
  id: "markdown",
  extensions: [".md", ".markdown", ".mdown"],
  aliases: ["md", "mdown"],
  scan,
};
function scan(context: ScanContext) {
  const { source, embedded } = context;
  let tree;
  try {
    tree = parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 100_000, maxDepth: 128 } });
  } catch (error) {
    if (error instanceof MarkdownLimitError) return;
    throw error;
  }
  const ranges: Candidate[] = [];
  const add = (range: Range, kind: TokenKind, priority: number) => {
    if (range.to > range.from) ranges.push({ ...range, kind, priority });
  };
  function rawHtml(node: RawHtml, priority: number) {
    // A multiline tag can cross a list or quote prefix that is not HTML.
    for (const part of node.sourceMap) add(part, "tag", priority);
  }
  function markers(marks: Mark[]) {
    for (const { role, range } of marks) {
      if (role === "linkLabel") continue;
      add(
        range,
        role === "linkDestination" || role === "referenceLabel" ? "link" : "marker",
        role === "linkDestination" ? 500 : 1000,
      );
    }
  }
  function inlines(nodes: Inline[], depth: number) {
    for (const node of nodes) {
      const kind = inlineKinds[node.kind];
      if (node.kind === "rawHtml") rawHtml(node, depth);
      else if (kind) {
        const parts = ("sourceRanges" in node && node.sourceRanges) || [node.range];
        for (const part of parts) add(part, kind, kind === "code" ? 400 : depth);
      }
      markers(node.marks);
      if ("children" in node) inlines(node.children, depth + 1);
    }
  }
  function blocks(nodes: Block[]) {
    for (const node of nodes) {
      markers(node.marks);
      if (node.kind === "heading" || node.kind === "paragraph") {
        if (node.kind === "heading")
          for (const part of node.sourceRanges ?? [node.range]) add(part, "heading", 0);
        inlines(node.children, 1);
      } else if (node.kind === "blockQuote") blocks(node.children);
      else if (node.kind === "list") {
        for (const item of node.children) {
          markers(item.marks);
          blocks(item.children);
        }
      } else if (node.kind === "table") {
        for (const row of [node.header, ...node.rows])
          for (const cell of row) {
            markers(cell.marks);
            inlines(cell.children, 1);
          }
      } else if (node.kind === "codeBlock") {
        for (const part of node.sourceMap) add(part, "code", 400);
        const code = originalCodeWithMap(node, source);
        for (const token of embedded(node.info, code.value)) {
          for (const part of originalRanges(code.sourceMap, token.from, token.to))
            add(part, token.kind, 800);
        }
      } else if (node.kind === "rawHtml") rawHtml(node, 5);
      else if (node.kind === "thematicBreak") add(node.range, "marker", 1000);
    }
  }
  blocks(tree.children);
  emitRanges(ranges, context.emit);
}
