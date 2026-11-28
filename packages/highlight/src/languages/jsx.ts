import type { TokenKind } from "../index.ts";

export function jsxOpening(source: string, at: number, typed: boolean): boolean {
  if (!/^<(?:>|[$_\p{ID_Start}])/u.test(source.slice(at, at + 4))) return false;
  // TSX's disambiguating trailing comma, default, or constraint takes
  // precedence over JSX in an arrow's type parameter list.
  if (!typed) return true;
  const head = source.slice(at, at + 512);
  const parameter = /^<((?:(?:const|in|out)\s+)*)[$_\p{ID_Start}][$\p{ID_Continue}]*\s*/u.exec(
    head,
  );
  if (!parameter) return true;
  const next = head.slice(parameter[0].length);
  if (/^[,=]/u.test(next)) return false;
  if (parameter[1] || /^extends\b/u.test(next)) {
    const end = typeArgumentEnd(source, at);
    if (end !== undefined && /^\s*\(/u.test(source.slice(end, end + 512))) return false;
  }
  return true;
}

function typeArgumentEnd(source: string, from: number) {
  if (source[from] !== "<") return;
  const end = Math.min(source.length, from + 4096);
  const grouped: string[] = [];
  const close: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  let angle = 1;
  for (let at = from + 1; at < end; at++) {
    const char = source[at];
    if (char === "'" || char === '"' || char === "\x60") {
      at++;
      while (at < end && source[at] !== char) at += source[at] === "\\" ? 2 : 1;
    } else if (source.startsWith("/*", at)) {
      const stop = source.indexOf("*/", at + 2);
      if (stop < 0 || stop >= end) return;
      at = stop + 1;
    } else if (source.startsWith("//", at)) {
      while (at + 1 < end && !/[\r\n]/u.test(source[at + 1])) at++;
    } else if (Object.hasOwn(close, char)) grouped.push(close[char]);
    else if (char === grouped.at(-1)) grouped.pop();
    else if (grouped.length === 0) {
      if (char === "<") angle++;
      else if (char === ">" && source[at - 1] !== "=" && --angle === 0) return at + 1;
      else if (char === "/" || char === ";") return;
    }
  }
}
interface JSXContext {
  source: string;
  emit(from: number, to: number, kind: TokenKind): void;
}
export function scanJsx(
  context: JSXContext,
  start: number,
  expression: (start: number) => number,
  typeArguments?: (start: number, end: number) => void,
): number {
  const { source, emit } = context;
  const tagName = /[$_\p{ID_Start}][$\p{ID_Continue}.:-]*/uy;
  let i = start;
  let elements = 0;
  while (i < source.length) {
    if (source[i] === "<") {
      const closing = source[i + 1] === "/";
      let next = i + (closing ? 2 : 1);
      tagName.lastIndex = next;
      const name = tagName.exec(source);
      if (!name && source[next] !== ">") {
        i++;
        continue;
      }
      emit(i, next, "punctuation");
      if (name) {
        emit(next, tagName.lastIndex, "tag");
        next = tagName.lastIndex;
        if (!closing && typeArguments) {
          let argument = next;
          while (/[ \t\r\n]/u.test(source[argument] ?? "")) argument++;
          const end = typeArgumentEnd(source, argument);
          if (end !== undefined) {
            typeArguments(argument, end);
            next = end;
          }
        }
      }
      let selfClosed = false;
      while (next < source.length) {
        const at = next;
        const char = source[next++];
        if (char === ">" || (char === "/" && source[next] === ">")) {
          selfClosed = char === "/";
          if (selfClosed) next++;
          emit(at, next, "punctuation");
          break;
        }
        if (char === "{") {
          emit(at, next, "punctuation");
          next = expression(next);
        } else if (char === "'" || char === '"') {
          const end = source.indexOf(char, next);
          next = end < 0 ? source.length : end + 1;
          emit(at, next, "string");
        } else if (char === "=") emit(at, next, "operator");
        else {
          tagName.lastIndex = at;
          if (tagName.exec(source)) {
            next = tagName.lastIndex;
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
      i = expression(i + 1);
    } else {
      i++;
    }
  }
  return i;
}
