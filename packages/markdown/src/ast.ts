export interface Range {
  from: number;
  to: number;
}
export type Role =
  | "headingMarker"
  | "quoteMarker"
  | "listMarker"
  | "taskMarker"
  | "fenceMarker"
  | "fenceInfo"
  | "codeDelimiter"
  | "emphasisDelimiter"
  | "linkDelimiter"
  | "linkLabel"
  | "linkDestination"
  | "referenceLabel"
  | "tablePipe"
  | "tableDelimiter";
export interface Mark {
  role: Role;
  range: Range;
}
export interface Node {
  range: Range;
  marks: Mark[];
}
export interface SourceSegment extends Range {
  valueFrom: number;
  valueTo: number;
}
export interface DocumentNode extends Node {
  kind: "document";
  children: Block[];
}
export type Dialect = "commonmark" | "gfm";
export interface ParseOptions {
  dialect: Dialect;
  extendedAutolinks?: boolean;
  tagFilter?: boolean;
  limits?: { maxNodes: number; maxDepth: number };
}
export class MarkdownLimitError extends Error {}
export interface CodeBlock extends Node {
  kind: "codeBlock";
  form: "fenced" | "indented";
  fence?: { marker: string; length: number };
  info: string;
  value: string;
  sourceMap: SourceSegment[];
}
export type Alignment = "left" | "center" | "right" | null;
export interface TableCell extends Node {
  children: Inline[];
}
export interface Definition extends Node {
  kind: "definition";
  label: string;
  destination: string;
  title: string | null;
}
export type Block =
  | (Node & { kind: "paragraph"; children: Inline[] })
  | (Node & {
      kind: "heading";
      level: number;
      form: "atx" | "setext";
      children: Inline[];
      /** Body fragments for Setext headings, excluding the underline and container prefixes. */
      sourceRanges?: Range[];
    })
  | (Node & { kind: "thematicBreak" })
  | (Node & { kind: "blockQuote"; children: Block[] })
  | (Node & { kind: "list"; ordered: boolean; start: number; tight: boolean; children: ListItem[] })
  | CodeBlock
  | Definition
  | RawHtml
  | (Node & { kind: "table"; align: Alignment[]; header: TableCell[]; rows: TableCell[][] });
export interface ListItem extends Node {
  kind: "listItem";
  task: "checked" | "unchecked" | null;
  children: Block[];
}
export interface RawHtml extends Node {
  kind: "rawHtml";
  value: string;
  filteredValue?: string;
  sourceMap: SourceSegment[];
}
interface StyledInline extends Node {
  /** Original fragments when the enclosing range also includes skipped container prefixes. */
  sourceRanges?: Range[];
}
export type Inline =
  | (Node & { kind: "text"; value: string })
  | (StyledInline & { kind: "codeSpan"; value: string })
  | (Node & { kind: "softBreak" | "hardBreak" })
  | (StyledInline & { kind: "emphasis" | "strong" | "delete"; children: Inline[] })
  | (StyledInline & {
      kind: "link" | "image";
      destination: string;
      title: string | null;
      children: Inline[];
    })
  | RawHtml;
