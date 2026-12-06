import {
  tokenKinds,
  type Registry,
  type Language,
  type Token,
  type TokenKind,
  type TokenResult,
} from "./types.ts";
const validKinds: ReadonlySet<TokenKind> = new Set(tokenKinds);
class Limit extends Error {}
class Invalid extends Error {}
const boundary = (source: string, at: number) =>
  !(
    source.charCodeAt(at - 1) >= 0xd800 &&
    source.charCodeAt(at - 1) <= 0xdbff &&
    source.charCodeAt(at) >= 0xdc00 &&
    source.charCodeAt(at) <= 0xdfff
  );
function valid(source: string, from: number, to: number, kind: TokenKind, floor: number) {
  return (
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    floor <= from &&
    from < to &&
    to <= source.length &&
    validKinds.has(kind) &&
    boundary(source, from) &&
    boundary(source, to)
  );
}
export function validTokens(source: string, tokens: readonly Token[]): boolean {
  let end = 0;
  for (const token of tokens) {
    if (token === null || typeof token !== "object") return false;
    const { from, to, kind } = token;
    if (!valid(source, from, to, kind, end)) return false;
    end = to;
  }
  return true;
}
export function displayIntervals(source: string, tokens: readonly Token[]): number {
  let end = 0;
  let count = 0;
  for (const { from, to } of tokens) {
    count += from > end ? 2 : 1;
    end = to;
  }
  return count + Number(end < source.length);
}
export function tokenize(
  registry: Registry,
  language: Language | undefined,
  source: string,
  options: { maxTokens: number; maxEmbeddedDepth: number },
): TokenResult {
  if (!language) return { status: "plain", reason: "unknown-language" };
  if (Number.isNaN(options.maxTokens) || Number.isNaN(options.maxEmbeddedDepth))
    return { status: "plain", reason: "limit" };
  function scan(def: Language, input: string, stack: readonly string[], budget: number): Token[] {
    const tokens: Token[] = [];
    let count = 0;
    def.scan({
      source: input,
      emit(from, to, kind) {
        const last = tokens.at(-1);
        if (!valid(input, from, to, kind, last?.to ?? 0)) throw new Invalid();
        if (last?.to === from && last.kind === kind) last.to = to;
        else {
          count += from > (last?.to ?? 0) ? 2 : 1;
          tokens.push({ from, to, kind });
        }
        if (count > budget) throw new Limit();
      },
      embedded(info, text) {
        const found = registry.forFence(info);
        if (!found || stack.includes(found.id) || stack.length > options.maxEmbeddedDepth)
          return [];
        try {
          return scan(found, text, [...stack, found.id], budget - count);
        } catch {
          return [];
        }
      },
    });
    // Emitting already counts tokens and gaps; only the trailing plain span is left.
    if (count + Number((tokens.at(-1)?.to ?? 0) < input.length) > budget) throw new Limit();
    return tokens;
  }
  try {
    return { status: "ok", tokens: scan(language, source, [language.id], options.maxTokens) };
  } catch (error) {
    return { status: "plain", reason: error instanceof Limit ? "limit" : "invalid-tokens" };
  }
}
