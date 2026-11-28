import type { TokenKind } from "../index.ts";

export function jsxOpening(source: string, at: number, typed: boolean): boolean {
  if (!/^<(?:>|[$_\p{ID_Start}])/u.test(source.slice(at, at + 4))) return false;
  // TSX's disambiguating trailing comma, default, or constraint takes
  // precedence over JSX in an arrow's type parameter list.
  return (
    !typed ||
    !/^<[$_\p{ID_Start}][$\p{ID_Continue}]*(?:[ \t]*,|[ \t]*=|[ \t]+extends\b[^>\r\n]{0,500}>[ \t]*\()/u.test(
      source.slice(at, at + 512),
    )
  );
}
interface JSXContext {
  source: string;
  emit(from: number, to: number, kind: TokenKind): void;
}
export function scanJsx(
  context: JSXContext,
  start: number,
  expression: (start: number) => number,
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
