import { parseDiagram, type Diagram } from "@koumatsumoto/miru-diagram";
import { diffLines, type DiffPart } from "@koumatsumoto/miru-diff";
import { createRegistry, tokenize, type TokenResult } from "@koumatsumoto/miru-highlight";
import { javascript } from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import { parseMarkdown, type DocumentNode } from "@koumatsumoto/miru-markdown";

export const document: DocumentNode = parseMarkdown("# Miru", { dialect: "gfm" });
export const diagram: Diagram = parseDiagram("flowchart LR\nA-->B");
export const diff: DiffPart[] | undefined = diffLines("before", "after");
const registry = createRegistry([javascript, markdownLanguage]);
export const tokens: TokenResult = tokenize(registry, registry.forFence("md"), "# Miru", {
  maxTokens: 100,
  maxEmbeddedDepth: 1,
});
