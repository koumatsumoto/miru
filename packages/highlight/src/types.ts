export const tokenKinds = [
  "keyword",
  "type",
  "function",
  "property",
  "string",
  "number",
  "literal",
  "comment",
  "regexp",
  "operator",
  "punctuation",
  "delimiter",
  "tag",
  "attribute",
  "heading",
  "emphasis",
  "strong",
  "strike",
  "link",
  "code",
  "marker",
] as const;
export type TokenKind = (typeof tokenKinds)[number];
/** A display annotation over a half-open UTF-16 source range, not a complete lexer token stream. */
export interface Token {
  from: number;
  to: number;
  kind: TokenKind;
}
export interface ScanContext {
  source: string;
  emit(from: number, to: number, kind: TokenKind): void;
  embedded(info: string, source: string): readonly Token[];
}
export interface Language {
  id: string;
  extensions: readonly string[];
  aliases: readonly string[];
  /** Literal basenames, matched before filename families and extensions. */
  filenames?: readonly string[];
  /** Literal dot-terminated prefixes, followed by one or more nonempty dot-separated parts. */
  filenamePrefixes?: readonly string[];
  scan(context: ScanContext): void;
}
export interface Registry {
  /** A path by default; a known basename may contain a literal POSIX backslash. */
  forFilename(name: string, input?: "path" | "basename"): Language | undefined;
  forFence(info: string): Language | undefined;
}
/** "ok" checks annotation bounds and budget, not whether the source is valid syntax. */
export type TokenResult =
  | { status: "ok"; tokens: readonly Token[] }
  | { status: "plain"; reason: "unknown-language" | "limit" | "invalid-tokens" };
