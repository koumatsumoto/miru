import { diffLinesWithInlineChanges, type DiffPart } from "@koumatsumoto/miru-diff";
import { displayIntervals, tokenize, type TokenResult } from "@koumatsumoto/miru-highlight";
import {
  MarkdownLimitError,
  originalCodeText,
  parseMarkdown,
  type Block,
  type DocumentNode,
} from "@koumatsumoto/miru-markdown";
import { isDiagramFence } from "./fence-policy";
import { languages } from "./languages";
import { isHighlightable, syntaxLimits } from "./limits";

export interface Fence {
  from: number;
  languageId: string;
}
export interface HighlightBlock {
  source: string;
  hint: { filename: string } | { languageId: string };
}
export type RequestPayload =
  | { op: "parse"; source: string }
  | { op: "highlight"; blocks: HighlightBlock[] }
  | { op: "diff"; before: string; after: string };
export type Request = RequestPayload & { id: number };
export type Reply = { id: number } & (
  | { op: "parse"; document: DocumentNode; fences: Fence[] }
  | { op: "parse"; error: "limit" | "failed" }
  | { op: "highlight"; results: TokenResult[] }
  | { op: "diff"; parts: DiffPart[] | undefined }
);

function selectedFences(nodes: Block[], source: string) {
  const fences: Fence[] = [];
  let remaining = syntaxLimits.total;
  function select(blocks: Block[]) {
    for (const block of blocks) {
      if (fences.length >= syntaxLimits.blocks) return;
      if (block.kind === "blockQuote") select(block.children);
      else if (block.kind === "list") for (const item of block.children) select(item.children);
      else if (block.kind === "codeBlock" && block.form === "fenced") {
        const language = languages.forFence(block.info);
        if (!language || isDiagramFence(block.info)) continue;
        const code = originalCodeText(block, source);
        if (code.length > remaining || !isHighlightable(code)) continue;
        remaining -= code.length;
        fences.push({ from: block.range.from, languageId: language.id });
      }
    }
  }
  select(nodes);
  return fences;
}
function respond(request: Request): Reply {
  const { id, op } = request;
  if (op === "diff") {
    const deadline = performance.now() + 1_000;
    return {
      id,
      op,
      parts: diffLinesWithInlineChanges(
        request.before,
        request.after,
        () => performance.now() >= deadline,
      ),
    };
  }
  if (op === "parse") {
    try {
      const document = parseMarkdown(request.source, {
        dialect: "gfm",
        limits: { maxNodes: 100_000, maxDepth: 128 },
      });
      return { id, op, document, fences: selectedFences(document.children, request.source) };
    } catch (error) {
      return { id, op, error: error instanceof MarkdownLimitError ? "limit" : "failed" };
    }
  }
  let remaining: number = syntaxLimits.tokens;
  let remainingInput = syntaxLimits.total;
  let blocks = 0;
  const results: TokenResult[] = request.blocks.map(({ source, hint }) => {
    const language =
      "filename" in hint
        ? languages.forFilename(hint.filename, "basename")
        : languages.forFence(hint.languageId);
    if (!language) return { status: "plain", reason: "unknown-language" };
    if (
      remaining === 0 ||
      blocks >= syntaxLimits.blocks ||
      source.length > remainingInput ||
      !isHighlightable(source)
    )
      return { status: "plain", reason: "limit" };
    blocks++;
    remainingInput -= source.length;
    const result = tokenize(languages, language, source, {
      maxTokens: remaining,
      maxEmbeddedDepth: 1,
    });
    if (result.status === "ok") remaining -= displayIntervals(source, result.tokens);
    return result;
  });
  return { id, op, results };
}
globalThis.onmessage = (event: MessageEvent<Request>) =>
  globalThis.postMessage(respond(event.data));
