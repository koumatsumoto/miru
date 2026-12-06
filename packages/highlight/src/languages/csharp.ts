import type { Language, ScanContext } from "../types.ts";

const keywords = new Set(
  (
    "abstract as base break case catch checked class const continue default delegate do else enum " +
    "event explicit extern finally fixed for foreach goto if implicit in interface internal is lock " +
    "namespace new operator out override params private protected public readonly ref return sealed " +
    "sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using virtual " +
    "volatile while __arglist __makeref __reftype __refvalue"
  ).split(" "),
);
const types = new Set(
  "bool byte char decimal double float int long object sbyte short string uint ulong ushort void".split(
    " ",
  ),
);
const typeHeads = new Set(["class", "struct", "interface", "record"]);
const fileTypeModifiers = new Set([
  "abstract",
  "partial",
  "readonly",
  "ref",
  "sealed",
  "static",
  "unsafe",
]);
const directives = new Set(
  "define undef if elif else endif line error warning region endregion pragma nullable load r".split(
    " ",
  ),
);
const directiveText = new Set(["region", "endregion", "error", "warning"]);
const lineBreak = /[\r\n\u0085\u2028\u2029]/u;
const horizontal = /[\t\v\f\p{Zs}]/u;
const idStart = /[_\p{L}\p{Nl}]/u;
const idPart = /[\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}\p{Cf}]/u;
const escapedPoint = /\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})/y;
const digits = "[0-9](?:_*[0-9])*";
const exponent = `[eE][+-]?${digits}`;
const integerSuffix = "(?:[uU][lL]?|[lL][uU]?)?";
const number = new RegExp(
  `0[xX](?:_*[\\da-fA-F])+${integerSuffix}|0[bB](?:_*[01])+${integerSuffix}|` +
    `(?:${digits}\\.${digits}|\\.${digits})(?:${exponent})?[fFdDmM]?|` +
    `${digits}${exponent}[fFdDmM]?|${digits}[fFdDmM]|${digits}${integerSuffix}`,
  "y",
);
const operator =
  />>>=|>>>|>>=|<<=|\?\?=|=>|::|\.\.|\?\.|\?\?|<<|>>|\+\+|--|->|&&|\|\||[+\-*/%&|^!=<>]=|[+\-*/%&|^!=<>~?]/y;

function identifierEnd(source: string, from: number) {
  let i = from;
  for (;;) {
    let point = source.codePointAt(i);
    if (point === undefined) break;
    const first = i === from;
    let end = i + (point > 0xffff ? 2 : 1);
    if (point === 92) {
      escapedPoint.lastIndex = i;
      const escape = escapedPoint.exec(source)?.[0];
      if (!escape) break;
      point = Number.parseInt(escape.slice(2), 16);
      if (point > 0x10ffff) break;
      end = i + escape.length;
    }
    if (point < 128) {
      if (
        !(
          point === 95 ||
          (point >= 65 && point <= 90) ||
          (point >= 97 && point <= 122) ||
          (!first && point >= 48 && point <= 57)
        )
      )
        break;
    } else if (!(first ? idStart : idPart).test(String.fromCodePoint(point))) break;
    i = end;
  }
  return i;
}

function nextCharacter(source: string, i: number) {
  const point = source.codePointAt(i);
  return point === undefined ? source.length : i + (point > 0xffff ? 2 : 1);
}
function runEnd(source: string, i: number, c: string) {
  while (source[i] === c) i++;
  return i;
}
function lineEnd(source: string, i: number) {
  while (i < source.length && !lineBreak.test(source.charAt(i))) i++;
  return i;
}
function commentEnd(source: string, i: number) {
  if (source.startsWith("//", i)) return lineEnd(source, i + 2);
  if (!source.startsWith("/*", i)) return undefined;
  const end = source.indexOf("*/", i + 2);
  return end < 0 ? source.length : end + 2;
}
function afterPadding(source: string, i: number) {
  while (i < source.length && horizontal.test(source.charAt(i))) i++;
  return i;
}
function afterCodeTrivia(source: string, i: number) {
  for (;;) {
    i = afterPadding(source, i);
    if (lineBreak.test(source.charAt(i))) i++;
    else {
      const end = commentEnd(source, i);
      if (end === undefined) return i;
      i = end;
    }
  }
}
function isDirectiveStart(source: string, i: number) {
  while (i > 0 && horizontal.test(source.charAt(i - 1))) i--;
  return i === 0 || (i === 1 && source[0] === "\ufeff") || lineBreak.test(source.charAt(i - 1));
}

// Contextual words remain identifiers when a declaration/operator is not apparent locally.
function contextual(
  source: string,
  end: number,
  word: string,
  previous: string,
  allowAlias: boolean,
) {
  if (previous === "." || previous === "?." || previous === "::" || previous === "->") return false;
  if (word === "get" || word === "set" || word === "init") {
    const restricted = ["private", "protected", "internal"].includes(previous);
    if (!restricted && !["{", "}", ";"].includes(previous)) return false;
    const i = afterCodeTrivia(source, end);
    return source[i] === ";" || source[i] === "{" || (restricted && source.startsWith("=>", i));
  }
  if (!["record", "var", "yield", "global", "await", "partial", "file", "where"].includes(word))
    return false;
  const adjacent = afterPadding(source, end);
  const i = afterCodeTrivia(source, adjacent);
  if (word === "global" && source.startsWith("::", i)) return allowAlias;
  const name = i + Number(source[i] === "@");
  const nextEnd = identifierEnd(source, name);
  if (nextEnd === name) return false;
  const next = source.slice(i, nextEnd);
  if (word === "where") {
    // Only after an explicit list end; a type named where in a switch case has the same tail.
    if (
      (previous !== ">" && previous !== ")") ||
      keywords.has(next) ||
      types.has(next) ||
      ["true", "false", "null"].includes(next)
    )
      return false;
    const colon = afterCodeTrivia(source, nextEnd);
    return source[colon] === ":" && source[colon + 1] !== ":";
  }
  if (word === "yield") return next === "return" || next === "break";
  if (word === "await") return next === "using" || next === "foreach";
  if (word === "global") return next === "using";
  if (word === "partial") return typeHeads.has(next);
  if (word === "file") {
    let head = next;
    let end = nextEnd;
    while (fileTypeModifiers.has(head)) {
      const start = afterCodeTrivia(source, end);
      end = identifierEnd(source, start);
      head = source.slice(start, end);
    }
    return typeHeads.has(head) || head === "enum" || head === "delegate";
  }
  if (word === "record") {
    const tail = afterPadding(source, nextEnd);
    // Only the explicit record forms may cross trivia. Keep the heuristic for
    // an implicit declaration local, since "record" can also be an identifier.
    if (next === "struct" || next === "class") return true;
    if (i !== adjacent || (next === "with" && source[tail] === "{")) return false;
    return (
      !keywords.has(next) && !types.has(next) && ["(", "{", ":", "<"].includes(source.charAt(tail))
    );
  }
  const tail = afterCodeTrivia(source, nextEnd);
  return (
    ["", "{", "}", ";", "(", "using", "ref", "out"].includes(previous) &&
    (source[tail] === "=" ||
      (source.startsWith("in", tail) && identifierEnd(source, tail) === tail + 2))
  );
}

type Code = {
  mode: "code";
  owner: Text | undefined;
  braces: number;
  grouping: number;
  last: string;
};
type Text = {
  mode: "text";
  quote: string;
  quotes: number;
  holes: number;
  verbatim: boolean;
  raw: boolean;
  multiline: boolean;
  start: number;
};
const code = (owner?: Text): Code => ({ mode: "code", owner, braces: 0, grouping: 0, last: "" });

function scan({ source, emit }: ScanContext) {
  // Iterative frames: nesting interpolation never consumes the JavaScript call stack.
  const root = code();
  const frames: (Code | Text)[] = [];
  const markString = (start: number, end: number) => {
    if (start < end) emit(start, end, "string");
  };
  // A directive is its own single-line language. In particular, "C:\" is an
  // entire quoted filename, not an escape followed by the next line of C#.
  function directiveTail(i: number, kind: string) {
    if (directiveText.has(kind)) return lineEnd(source, i);
    while (i < source.length && !lineBreak.test(source.charAt(i))) {
      const start = i,
        c = source.charAt(i);
      if (source.startsWith("//", i)) {
        i = lineEnd(source, i + 2);
        emit(start, i, "comment");
        break;
      }
      if (c === '"') {
        i++;
        while (i < source.length && source[i] !== '"' && !lineBreak.test(source.charAt(i))) i++;
        if (source[i] === '"') i++;
        emit(start, i, "string");
      } else if (c >= "0" && c <= "9") {
        do {
          i++;
        } while (source.charAt(i) >= "0" && source.charAt(i) <= "9");
        emit(start, i, "number");
      } else {
        const end = identifierEnd(source, i);
        if (end > i) {
          const word = source.slice(i, end);
          if ((kind === "if" || kind === "elif") && (word === "true" || word === "false"))
            emit(i, end, "literal");
          else if (kind === "line" && (word === "default" || word === "hidden"))
            emit(i, end, "keyword");
          i = end;
        } else if ("(),:".includes(c)) emit(i, ++i, "punctuation");
        else {
          operator.lastIndex = i;
          if (operator.test(source)) {
            i = operator.lastIndex;
            emit(start, i, "operator");
          } else i = nextCharacter(source, i);
        }
      }
    }
    return i;
  }
  function leaveField(owner: Text, i: number) {
    frames.pop();
    owner.start = i;
  }
  function beginText(at: number, quoteAt: number, dollars: number, verbatim: boolean) {
    const q = source.charAt(quoteAt);
    const run = !verbatim && q === '"' ? runEnd(source, quoteAt, q) - quoteAt : 1;
    const raw = run >= 3;
    const quotes = raw ? run : 1;
    const openEnd = quoteAt + quotes;
    const multiline =
      verbatim || (raw && lineBreak.test(source.charAt(afterPadding(source, openEnd))));
    frames.push({
      mode: "text",
      quote: q,
      quotes,
      holes: dollars,
      verbatim,
      raw,
      multiline,
      start: at,
    });
    return openEnd;
  }
  function escaped(i: number) {
    const next = i + 1;
    if (next >= source.length || lineBreak.test(source.charAt(next))) return next;
    return nextCharacter(source, next);
  }
  function textChunk(t: Text, i: number) {
    while (i < source.length) {
      const c = source.charAt(i);
      if (!t.multiline && lineBreak.test(c)) {
        markString(t.start, i);
        frames.pop();
        return i;
      }
      if (c === t.quote) {
        let end = i + 1;
        if (t.raw) {
          end = runEnd(source, i, c);
          if (end - i < t.quotes) {
            i = end;
            continue;
          }
        } else if (t.verbatim && source[end] === '"') {
          i = end + 1;
          continue;
        }
        if (
          !t.holes &&
          t.quote === '"' &&
          (source.startsWith("u8", end) || source.startsWith("U8", end))
        )
          end += 2;
        markString(t.start, end);
        frames.pop();
        return end;
      }
      if (t.holes && c === "{") {
        const end = runEnd(source, i, c);
        const n = end - i;
        if (t.raw ? n >= t.holes : n % 2 === 1) {
          markString(t.start, end - t.holes);
          emit(end - t.holes, end, "punctuation");
          frames.push(code(t));
          return end;
        }
        i = end;
      } else if (!t.raw && !t.verbatim && c === "\\") {
        // A backslash cannot quote an interpolation brace.
        i = t.holes && source[i + 1] === "{" ? i + 1 : escaped(i);
      } else i++;
    }
    return i;
  }
  function formatText(i: number, t: Text) {
    const start = i;
    const width = t.holes;
    while (i < source.length) {
      const c = source.charAt(i);
      if (c === "}") {
        const end = runEnd(source, i, c);
        if (end - i >= width) {
          markString(start, i);
          emit(i, i + width, "punctuation");
          leaveField(t, i + width);
          return i + width;
        }
        i = end;
      } else if (!t.multiline && !t.raw && lineBreak.test(c)) break;
      else if (!t.raw && !t.verbatim && c === "\\") i = escaped(i);
      else if (c === t.quote) {
        const end = runEnd(source, i, c);
        if ((t.raw && end - i < t.quotes) || (t.verbatim && (end - i) % 2 === 0)) i = end;
        else break;
      } else i++;
    }
    markString(start, i);
    leaveField(t, i);
    return i;
  }

  for (let i = 0; i < source.length;) {
    const f = frames.at(-1) ?? root;
    if (f.mode === "text") {
      i = textChunk(f, i);
      continue;
    }
    const start = i,
      c = source.charAt(i),
      next = source.charAt(i + 1);
    const comment = c === "/" ? commentEnd(source, i) : undefined;
    if (comment !== undefined) {
      emit(start, comment, "comment");
      i = comment;
      continue;
    }
    if (c === "#" && isDirectiveStart(source, i)) {
      if ((next === "!" && (i === 0 || (i === 1 && source[0] === "\ufeff"))) || next === ":") {
        i = lineEnd(source, i + 2);
        emit(start, i, "comment");
        continue;
      }
      const kindStart = afterPadding(source, i + 1);
      const end = identifierEnd(source, kindStart);
      const kind = source.slice(kindStart, end);
      if (directives.has(kind)) {
        emit(i, end, "keyword");
        i = directiveTail(end, kind);
        continue;
      }
    }
    if (c === "$") {
      const end = runEnd(source, i, "$");
      if (source[end] === '"' && (end === i + 1 || source.startsWith('"""', end))) {
        f.last = "value";
        i = beginText(i, end, end - i, false);
      } else if (end === i + 1 && source.startsWith('@"', end)) {
        f.last = "value";
        i = beginText(i, end + 1, 1, true);
      } else i = end;
      continue;
    }
    if (c === '"' || c === "'" || (c === "@" && (next === '"' || source.startsWith('$"', i + 1)))) {
      f.last = "value";
      const quoteAt = i + (c === "@" ? (next === "$" ? 2 : 1) : 0);
      i = beginText(i, quoteAt, c === "@" && next === "$" ? 1 : 0, c === "@");
      continue;
    }
    if (f.owner && c === "}" && f.braces === 0) {
      const end = runEnd(source, i, c);
      if (end - i >= f.owner.holes) {
        i += f.owner.holes;
        emit(start, i, "punctuation");
        leaveField(f.owner, i);
      } else {
        emit(i, end, "punctuation");
        i = end;
      }
      continue;
    }
    if (f.owner && !f.braces && !f.grouping && c === ":") {
      emit(i, i + 1, "punctuation");
      i = formatText(i + 1, f.owner);
      continue;
    }
    const name = i + Number(c === "@");
    const wordEnd = identifierEnd(source, name);
    if (wordEnd > name) {
      const word = source.slice(i, wordEnd);
      if (types.has(word)) emit(i, wordEnd, "type");
      else if (
        keywords.has(word) ||
        contextual(source, wordEnd, word, f.last, !f.owner || !!f.braces || !!f.grouping)
      )
        emit(i, wordEnd, "keyword");
      else if (word === "true" || word === "false" || word === "null") emit(i, wordEnd, "literal");
      f.last = word;
      i = wordEnd;
      continue;
    }
    if ((c >= "0" && c <= "9") || (c === "." && next >= "0" && next <= "9")) {
      number.lastIndex = i;
      if (number.test(source)) {
        i = number.lastIndex;
        emit(start, i, "number");
        f.last = "value";
        continue;
      }
    }
    operator.lastIndex = i;
    if (operator.test(source)) {
      i = operator.lastIndex;
      f.last = source.slice(start, i);
      emit(start, i, "operator");
    } else if ("()[]{}:;,.".includes(c)) {
      if (f.owner) {
        if (c === "{") f.braces++;
        if (c === "}") f.braces--;
        if (c === "(" || c === "[") f.grouping++;
        if ((c === ")" || c === "]") && f.grouping) f.grouping--;
      }
      f.last = c;
      emit(i, ++i, "punctuation");
    } else i = nextCharacter(source, i);
  }
  // An opening delimiter at EOF is a visible range even if no text loop ran.
  const last = frames.at(-1);
  if (last?.mode === "text") markString(last.start, source.length);
}

export const csharp: Language = {
  id: "csharp",
  extensions: [".cs", ".csx"],
  aliases: ["cs", "c#"],
  scan,
};
