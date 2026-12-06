import * as diagrams from "@koumatsumoto/miru-diagram";
import { diffLines, diffLinesWithInlineChanges, type DiffPart } from "@koumatsumoto/miru-diff";
import {
  createRegistry,
  tokenize,
  type Language,
  type TokenResult,
} from "@koumatsumoto/miru-highlight";
import {
  csharp,
  css,
  csv,
  dotenv,
  gitattributes,
  gitignore,
  html,
  javascript,
  json,
  jsonc,
  jsx,
  python,
  shell,
  sql,
  toml,
  tsv,
  tsx,
  typescript,
  xml,
  yaml,
} from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import { parseMarkdown, type DocumentNode } from "@koumatsumoto/miru-markdown";

export const document: DocumentNode = parseMarkdown("# Miru", { dialect: "gfm" });
export const diagram: diagrams.Diagram = diagrams.parseDiagram(
  "flowchart LR\nA[下書き] --> B[公開]",
);
export const pureDiagramHasRenderer = Object.hasOwn(diagrams, "renderDiagramPng");
export const diff: DiffPart[] | undefined = diffLines("same\nold\n", "same\nnew\n");
export const inlineDiff: DiffPart[] | undefined = diffLinesWithInlineChanges(
  "色: 赤\n",
  "色: 青\n",
);

const toy: Language = {
  id: "toy",
  extensions: [".toy"],
  aliases: ["example"],
  scan(ctx) {
    ctx.emit(0, 1, "number");
  },
};
const registry = createRegistry([
  csharp,
  css,
  csv,
  dotenv,
  gitattributes,
  gitignore,
  html,
  javascript,
  json,
  jsonc,
  jsx,
  python,
  shell,
  sql,
  toml,
  tsv,
  tsx,
  typescript,
  xml,
  yaml,
  markdownLanguage,
  toy,
]);
const options = { maxTokens: 100, maxEmbeddedDepth: 1 };
export const standalone: TokenResult = tokenize(
  registry,
  registry.forFilename("a.toy"),
  "1",
  options,
);
const source = "~~~example\n1\n~~~";
export const fenced: TokenResult = tokenize(registry, registry.forFence("md"), source, options);
export const embeddedNumber =
  fenced.status === "ok" &&
  fenced.tokens.some(({ kind, from, to }) => kind === "number" && source.slice(from, to) === "1");
