import type { TokenKind } from "../index.ts";

const lineTerminator = /[\r\n\u2028\u2029]/u;

function commentEnd(source: string, start: number) {
  if (source.startsWith("/*", start)) {
    const end = source.indexOf("*/", start + 2);
    return end < 0 ? source.length : end + 2;
  }
  if (source.startsWith("//", start)) {
    let at = start + 2;
    while (at < source.length && !lineTerminator.test(source.charAt(at))) at++;
    return at;
  }
  return undefined;
}

function skipTrivia(
  source: string,
  start: number,
  onComment?: (from: number, to: number) => void,
): number {
  let at = start;
  while (at < source.length) {
    if (/\s/u.test(source.charAt(at))) at++;
    else {
      const end = commentEnd(source, at);
      if (end === undefined) break;
      onComment?.(at, end);
      at = end;
    }
  }
  return at;
}

export function jsxOpening(source: string, at: number, typed: boolean): boolean {
  if (source[at] !== "<") return false;
  const head = source.slice(at, at + 512);
  const start = skipTrivia(head, 1);
  if (!/^(?:>|[$_\p{ID_Start}])/u.test(head.slice(start, start + 2))) return false;
  // TSX's disambiguating trailing comma, default, or constraint takes
  // precedence over JSX in an arrow's type parameter list.
  if (!typed) return true;
  const name = /[$_\p{ID_Start}][$\p{ID_Continue}]*/uy;
  name.lastIndex = start;
  let parameter = name.exec(head);
  if (!parameter) return true;
  let after = skipTrivia(head, name.lastIndex);
  let hasModifier = false;
  while (["const", "in", "out"].includes(parameter[0]) && after > name.lastIndex) {
    name.lastIndex = after;
    const next = name.exec(head);
    if (!next) break;
    parameter = next;
    after = skipTrivia(head, name.lastIndex);
    hasModifier = true;
  }
  const next = head.slice(after);
  if (/^[,=]/u.test(next)) return false;
  const constraint = /^extends\b/u.test(next);
  // "extends" is also a legal JSX attribute; do not read its value as a type.
  if (constraint && /^[=>/]/u.test(next.slice(skipTrivia(next, 7)))) return true;
  if (hasModifier || constraint) {
    const end = typeArgumentEnd(source, at);
    if (end !== undefined) {
      const tail = source.slice(end, end + 512);
      if (tail[skipTrivia(tail, 0)] === "(") return false;
    }
  }
  return true;
}

function typeArgumentEnd(source: string, from: number) {
  if (source[from] !== "<") return;
  const end = Math.min(source.length, from + 4096);
  const grouped: string[] = [];
  const close = { "(": ")", "[": "]", "{": "}" } as const;
  let angle = 1;
  for (let at = from + 1; at < end; at++) {
    const char = source[at];
    const delimiter = grouped.at(-1);
    // Template text can contain angle brackets. Interpolations can in turn
    // contain templates; treat the backticks and replacement braces as groups.
    if (delimiter === "\x60") {
      if (char === delimiter) grouped.pop();
      else if (char === "\\") at++;
      else if (char === "$" && source[at + 1] === "{") {
        grouped.push("}");
        at++;
      }
    } else if (char === "\x60") grouped.push(char);
    else if (char === "'" || char === '"') {
      at++;
      while (at < end && source[at] !== char) at += source[at] === "\\" ? 2 : 1;
    } else if (source.startsWith("/*", at)) {
      const stop = source.indexOf("*/", at + 2);
      if (stop < 0 || stop >= end) return;
      at = stop + 1;
    } else if (source.startsWith("//", at)) {
      while (at + 1 < end && !lineTerminator.test(source.charAt(at + 1))) at++;
    } else if (char === "(" || char === "[" || char === "{") grouped.push(close[char]);
    else if (char === delimiter) grouped.pop();
    else if (grouped.length === 0) {
      if (char === "<") angle++;
      else if (char === ">" && source[at - 1] !== "=" && --angle === 0) return at + 1;
      else if (char === "/" || char === ";") return;
    }
  }
  return undefined;
}
interface JSXContext {
  source: string;
  emit(from: number, to: number, kind: TokenKind): void;
}
export function scanJsx(
  context: JSXContext,
  start: number,
  maxAttributeDepth: number,
  expression: (start: number, attributeDepth: number) => number,
  typeArguments?: (start: number, end: number) => void,
  attributeDepth = 0,
): number {
  const { source, emit } = context;
  const tagPart = /[$_\p{ID_Start}][$\p{ID_Continue}-]*/uy;
  const attributeName = /[$_\p{ID_Start}][$\p{ID_Continue}.:-]*/uy;
  const emitComment = (from: number, to: number) => emit(from, to, "comment");
  let i = start;
  let elements = 0;
  while (i < source.length) {
    if (source[i] === "<") {
      const closing = source[i + 1] === "/" && source[i + 2] !== "*" && source[i + 2] !== "/";
      const openerEnd = i + (closing ? 2 : 1);
      let next = skipTrivia(source, openerEnd);
      tagPart.lastIndex = next;
      const name = tagPart.test(source);
      if (!name && source[next] !== ">") {
        i++;
        continue;
      }
      emit(i, openerEnd, "punctuation");
      if (next > openerEnd) skipTrivia(source, openerEnd, emitComment);
      if (name) {
        // A JSX member or namespace separator may have trivia on either side.
        do {
          emit(next, tagPart.lastIndex, "tag");
          next = skipTrivia(source, tagPart.lastIndex, emitComment);
          if (source[next] !== "." && source[next] !== ":") break;
          emit(next, next + 1, "tag");
          next = skipTrivia(source, next + 1, emitComment);
          tagPart.lastIndex = next;
        } while (tagPart.test(source));
      }
      let pendingTypeArguments = name && !closing ? typeArguments : undefined;
      let selfClosed = false;
      let awaitingAttributeValue = false;
      while (next < source.length) {
        const at = next;
        const char = source.charAt(next++);
        if (/\s/u.test(char)) continue;
        // Unlike JSX child text, a tag's trivia can contain JS comments.
        const comment = char === "/" ? commentEnd(source, at) : undefined;
        if (comment !== undefined) {
          next = comment;
          emit(at, next, "comment");
          continue;
        }
        if (pendingTypeArguments) {
          const end = typeArgumentEnd(source, at);
          if (end !== undefined) pendingTypeArguments(at, end);
          pendingTypeArguments = undefined;
          if (end !== undefined) {
            next = end;
            continue;
          }
        }
        const directValue = awaitingAttributeValue && char === "<";
        awaitingAttributeValue = char === "=";
        if (char === ">" || char === "/") {
          emit(at, next, "punctuation");
          if (char === ">") break;
          // Only a slash immediately before the closing bracket, ignoring
          // trivia in the tag, makes this a self-closing element.
          selfClosed = true;
          continue;
        }
        selfClosed = false;
        // A direct element or fragment is one value of the surrounding tag.
        if (directValue && attributeDepth < maxAttributeDepth && jsxOpening(source, at, false))
          next = scanJsx(
            context,
            at,
            maxAttributeDepth,
            expression,
            typeArguments,
            attributeDepth + 1,
          );
        else if (char === "{") {
          emit(at, next, "punctuation");
          next = expression(next, attributeDepth);
        } else if (char === "'" || char === '"') {
          const end = source.indexOf(char, next);
          next = end < 0 ? source.length : end + 1;
          emit(at, next, "string");
        } else if (char === "=") emit(at, next, "operator");
        else {
          attributeName.lastIndex = at;
          if (attributeName.exec(source)) {
            next = attributeName.lastIndex;
            emit(at, next, "attribute");
          }
        }
      }
      i = next;
      if (closing) elements--;
      else if (!selfClosed) elements++;
      if (elements <= 0) return i;
    } else if (source[i] === "{") {
      emit(i, i + 1, "punctuation");
      i = expression(i + 1, attributeDepth);
    } else {
      i++;
    }
  }
  return i;
}
