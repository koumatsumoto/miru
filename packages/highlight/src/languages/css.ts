import type { Language, ScanContext } from "../types.ts";

const space = /[\t\n\f\r ]/u;
const nameStart = /(?:[_a-z\u0080-\u{10ffff}]|-(?=[-_a-z\u0080-\u{10ffff}\\])|\\[^\r\n\f])/iuy;
const name =
  /(?:[-_a-z0-9\u0080-\u{10ffff}]|\\(?:[0-9a-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\r\n\f]))+/iuy;
const hexEscape = /[0-9a-fA-F]{1,6}(?:\r\n|[\t\n\f\r ])?/y;
const number = /[+-]?(?:[0-9]*\.[0-9]+|[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
// A wildcard is part of the six-place limit. Check shape, not code-point bounds.
const fontRange =
  /u\+(?:(?=[\da-f?]{1,6}(?![\da-f?]))[\da-f]*\?+|[\da-f]{1,6}(?:-[\da-f]{1,6})?)(?=[ \t\n\f\r,;}]|\/\*|$)/iy;
const hexColor = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
// CSS page-margin boxes contain declarations when directly inside @page.
const pageMarginBox =
  /^(?:(?:top|bottom)-(?:center|(?:left|right)(?:-corner)?)|(?:left|right)-(?:top|middle|bottom))$/u;
const fontFeatureBlocks = new Set([
  "stylistic",
  "historical-forms",
  "styleset",
  "character-variant",
  "swash",
  "ornaments",
  "annotation",
]);
const declarationAtRules = new Set([
  "counter-style",
  "font-palette-values",
  "position-try",
  "property",
  "view-transition",
]);
// These groups admit direct declarations only when they inherit a style-rule context.
const nestedStyleGroupAtRules = new Set([
  "container",
  "layer",
  "media",
  "scope",
  "starting-style",
  "supports",
]);

function matchEnd(pattern: RegExp, source: string, from: number) {
  pattern.lastIndex = from;
  return pattern.test(source) ? pattern.lastIndex : from;
}

function identifierEnd(source: string, from: number) {
  return matchEnd(nameStart, source, from) > from ? matchEnd(name, source, from) : from;
}

// Compare ASCII names and hex colors after decoding escapes, without changing source ranges.
function asciiName(value: string) {
  if (value.includes("\\")) {
    value = value.replace(
      /\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(.))/giu,
      (_, hex: string | undefined, letter: string = "") => {
        if (!hex) return letter;
        const code = Number.parseInt(hex, 16);
        return code <= 0x7f ? String.fromCharCode(code) : "\ufffd";
      },
    );
  }
  return value.toLowerCase();
}

// Quoted arguments use the ordinary string scanner. Unquoted URLs (including a
// partial URL at EOF) are opaque until their first unescaped closing parenthesis.
function unquotedUrlEnd(source: string, from: number, open: number) {
  if (asciiName(source.slice(from, open)) !== "url") return open;
  let i = open + 1;
  while (i < source.length && space.test(source.charAt(i))) i++;
  if (source[i] === "'" || source[i] === '"') return open;
  while (i < source.length && source[i] !== ")") {
    if (source[i] === "\\" && i + 1 < source.length) i++;
    i++;
  }
  return i;
}

function stringEnd(source: string, from: number) {
  const quote = source[from];
  let i = from + 1;
  while (i < source.length) {
    const c = source[i++];
    if (c === quote) return i;
    if (c === "\r" || c === "\n" || c === "\f") return i - 1;
    if (c === "\\" && i < source.length) {
      // The single whitespace after a hex escape may be a newline.
      const end = matchEnd(hexEscape, source, i);
      i = end > i ? end : i + (source.startsWith("\r\n", i) ? 2 : 1);
    }
  }
  return i;
}

function commentEnd(source: string, from: number) {
  const end = source.indexOf("*/", from + 2);
  return end < 0 ? source.length : end + 2;
}

function colonAfterTrivia(source: string, from: number) {
  let at = from;
  while (at < source.length) {
    if (space.test(source.charAt(at))) at++;
    else if (source.startsWith("/*", at)) at = commentEnd(source, at);
    else return source[at] === ":" ? at : -1;
  }
  return -1;
}

// A top-level block after a value prefix belongs to a nested selector, not a declaration.
function ruleBlockAfterColon(source: string, from: number) {
  let brackets = 0;
  let hasValue = false;
  for (let i = from; i < source.length;) {
    const c = source.charAt(i++);
    if (space.test(c)) continue;
    if (c === "/" && source[i] === "*") {
      i = commentEnd(source, i - 1);
      continue;
    }
    if (!brackets && (c === ";" || c === "}")) return false;
    if (!brackets && c === "{") return hasValue;
    hasValue = true;
    if (c === "'" || c === '"') i = stringEnd(source, i - 1);
    else if (c === "(" || c === "[") brackets++;
    else if ((c === ")" || c === "]") && brackets) brackets--;
    else {
      const start = i - 1;
      const end = matchEnd(name, source, start);
      if (end > start) {
        const close = source[end] === "(" ? unquotedUrlEnd(source, start, end) : end;
        i = close > end ? Math.min(close + 1, source.length) : end;
      }
    }
  }
  return false;
}

type Block = "style" | "descriptors" | "font-face" | "page" | "font-features" | "rules";

function childBlock(parent: Block | undefined, atRule: string): Block {
  if (!atRule || (parent === "style" && nestedStyleGroupAtRules.has(atRule))) return "style";
  if (atRule === "font-face") return "font-face";
  if (atRule === "page") return "page";
  if (atRule === "font-feature-values") return "font-features";
  if (
    declarationAtRules.has(atRule) ||
    (parent === "page" && pageMarginBox.test(atRule)) ||
    (parent === "font-features" && fontFeatureBlocks.has(atRule))
  )
    return "descriptors";
  return "rules";
}

function scan({ source, emit }: ScanContext) {
  const blocks: Block[] = [];
  let brackets = 0;
  let valueBraces = 0;
  let head = true;
  let value = false;
  let atRule = "";
  let attributeSelector: "name" | "value" | "flag" | undefined;
  let propertyColon = -1;
  let fontRangeValue = false;
  for (let i = Number(source.charCodeAt(0) === 0xfeff); i < source.length;) {
    const c = source.charAt(i);
    if (space.test(c)) {
      i++;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = commentEnd(source, i);
      emit(i, end, "comment");
      i = end;
      continue;
    }
    if (i === propertyColon) {
      emit(i, i + 1, "punctuation");
      i++;
      value = true;
      continue;
    }
    const wasHead = head;
    head = false;
    // @scope has selector lists inside its root and limit parentheses.
    const inSelector = !value && (!atRule || (atRule === "scope" && brackets > 0));
    const wordEnd =
      c === "@" ? identifierEnd(source, i + 1) : c === "#" ? matchEnd(name, source, i + 1) : i;
    if (c === '"' || c === "'") {
      const end = stringEnd(source, i);
      emit(i, end, "string");
      if (attributeSelector === "value") attributeSelector = "flag";
      i = end;
      continue;
    }
    if (wordEnd > i + 1) {
      if (c === "@") {
        if (wasHead && !brackets) atRule = asciiName(source.slice(i + 1, wordEnd));
        emit(i, wordEnd, "keyword");
      } else if (inSelector) emit(i, wordEnd, "attribute");
      else if (value && hexColor.test(asciiName(source.slice(i, wordEnd))))
        emit(i, wordEnd, "literal");
      i = wordEnd;
      continue;
    }
    // Unicode ranges are one lexical token only in the font-face descriptor.
    if (value && fontRangeValue && (c === "U" || c === "u")) {
      const end = matchEnd(fontRange, source, i);
      if (end > i) {
        emit(i, end, "literal");
        i = end;
        continue;
      }
    }
    const numeric = matchEnd(number, source, i);
    if (numeric > i) {
      const end = source[numeric] === "%" ? numeric + 1 : identifierEnd(source, numeric);
      emit(i, end, "number");
      i = end;
      continue;
    }
    const start = c === "." && !value ? i + 1 : i;
    const end = identifierEnd(source, start);
    if (end > start) {
      const block = blocks.at(-1);
      if (wasHead && !brackets && block && block !== "rules" && c !== ".") {
        const colon = colonAfterTrivia(source, end);
        if (
          colon >= 0 &&
          (block !== "style" ||
            source.startsWith("--", i) ||
            !ruleBlockAfterColon(source, colon + 1) ||
            asciiName(source.slice(i, end)).startsWith("--"))
        ) {
          propertyColon = colon;
          fontRangeValue =
            block === "font-face" && asciiName(source.slice(i, end)) === "unicode-range";
          emit(i, end, "property");
          i = end;
          continue;
        }
      }
      if (attributeSelector) {
        if (attributeSelector === "name") emit(i, end, "attribute");
        else if (attributeSelector === "value") {
          emit(i, end, "string");
          attributeSelector = "flag";
        } else if (/^[is]$/u.test(asciiName(source.slice(i, end)))) emit(i, end, "keyword");
      } else if (c === "." && !value) emit(i, end, "attribute");
      else if (source[end] === "(") {
        emit(i, end, "function");
        const close = unquotedUrlEnd(source, i, end);
        if (close > end) {
          emit(end, end + 1, "punctuation");
          if (close > end + 1) emit(end + 1, close, "string");
          if (close < source.length) emit(close, close + 1, "punctuation");
          i = Math.min(close + 1, source.length);
          continue;
        }
      } else if (inSelector) emit(i, end, "tag");
      i = end;
      continue;
    }
    if (/[{}:;,()[\]=>+~]/u.test(c) || (attributeSelector && "|^$*".includes(c)))
      emit(i, i + 1, "punctuation");
    if (c === "(" || c === "[") {
      brackets++;
      // Square blocks inside declaration values (e.g. grid line names) are not selectors.
      if (c === "[" && inSelector) attributeSelector = "name";
    } else if ((c === ")" || c === "]") && brackets > 0) {
      brackets--;
      if (c === "]") attributeSelector = undefined;
    } else if (attributeSelector === "name" && c === "=") attributeSelector = "value";
    // A declaration value can contain balanced blocks; their contents are not declarations.
    else if (value && c === "{") valueBraces++;
    else if (valueBraces && c === "}") valueBraces--;
    else if (!brackets && !valueBraces && (c === "{" || c === "}" || c === ";")) {
      if (c === "{") blocks.push(childBlock(blocks.at(-1), atRule));
      else if (c === "}") blocks.pop();
      head = true;
      value = fontRangeValue = false;
      atRule = "";
    }
    i++;
  }
}

export const css: Language = {
  id: "css",
  extensions: [".css"],
  aliases: [],
  scan,
};
