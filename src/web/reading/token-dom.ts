import { validTokens, type Token, type TokenResult } from "@koumatsumoto/miru-highlight";

export function applyTokens(node: HTMLElement, source: string, result: TokenResult | undefined) {
  const tokens: readonly Token[] | undefined =
    result?.status === "ok" && Array.isArray(result.tokens) ? result.tokens : undefined;
  if (!tokens?.length || !validTokens(source, tokens)) return;
  const doc = node.ownerDocument;
  const fragment = doc.createDocumentFragment();
  let from = 0;
  for (const token of tokens) {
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

// DOM text does not break on CR. Keep the visible text the same UTF-16 length as its source.
export const codeDisplayText = (source: string) => source.replace(/\r(?!\n)/gu, "\n");
