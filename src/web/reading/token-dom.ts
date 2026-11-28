import { validTokens, type TokenResult } from "@koumatsumoto/miru-highlight";
import { isHighlightable } from "./limits";
import { highlightBlocks } from "./worker-client";

export function applyTokens(node: HTMLElement, source: string, result: TokenResult | undefined) {
  if (
    result?.status !== "ok" ||
    !Array.isArray(result.tokens) ||
    !result.tokens.length ||
    !validTokens(source, result.tokens)
  )
    return;
  const doc = node.ownerDocument;
  const fragment = doc.createDocumentFragment();
  let from = 0;
  for (const token of result.tokens) {
    if (token.from > from) fragment.append(doc.createTextNode(source.slice(from, token.from)));
    const span = doc.createElement("span");
    span.className = "token-" + token.kind;
    span.textContent = source.slice(token.from, token.to);
    fragment.append(span);
    from = token.to;
  }
  if (from < source.length) fragment.append(doc.createTextNode(source.slice(from)));
  node.replaceChildren(fragment);
  (node.closest("pre") ?? node).classList.add("syntax-highlighted");
}
export function plainCode(source: string) {
  const pre = document.createElement("pre");
  pre.className = "code";
  pre.textContent = source;
  return pre;
}
export async function renderCode(source: string, filename: string) {
  const pre = plainCode(source);
  if (filename && isHighlightable(source)) {
    const [result] = await highlightBlocks([{ source, hint: { filename } }]);
    applyTokens(pre, source, result);
  }
  return pre;
}
