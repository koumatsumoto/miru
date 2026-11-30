import type { Language, ScanContext } from "../index.ts";

const commandWords = new Set(
  "if then elif else fi for while until do done case esac function".split(" "),
);
const commandFollows = new Set(["if", "then", "elif", "else", "while", "until", "do"]);
const operators = [
  "<<<",
  "<<-",
  ";;&",
  "&>>",
  "<<",
  ">>",
  "&&",
  "||",
  "|&",
  ";;",
  ";&",
  "<&",
  ">&",
  "<>",
  ">|",
  "&>",
];
const isNewline = (c: string | undefined) => c === "\r" || c === "\n";
const isBlank = (c: string | undefined) => c === " " || c === "\t";
const isBoundary = (c: string | undefined) =>
  c === undefined || isNewline(c) || isBlank(c) || "|&;()<>".includes(c);
const name = /[A-Za-z_][A-Za-z_0-9]*/y;
const maxPendingHereDocs = 32;
const maxGroupDepth = 64;
const isDoubleEscape = (c: string | undefined) =>
  c === '"' || c === "\\" || c === "$" || c === "`" || isNewline(c);

function lineEnd(source: string, at: number) {
  while (at < source.length && !isNewline(source[at])) at++;
  return at;
}

function nextLine(source: string, at: number) {
  if (source[at] === "\r" && source[at + 1] === "\n") return at + 2;
  return at < source.length ? at + 1 : at;
}

function escapeEnd(source: string, at: number) {
  return isNewline(source[at + 1]) ? nextLine(source, at + 1) : Math.min(at + 2, source.length);
}

function operatorAt(source: string, start: number) {
  for (const operator of operators) {
    if (source.startsWith(operator, start)) return [operator, start + operator.length] as const;
    if (source[start] !== operator[0]) continue;
    // Match the logical operator, but keep its original source interval.
    let at = start + 1;
    let index = 1;
    for (; index < operator.length; index++) {
      while (source[at] === "\\" && isNewline(source[at + 1])) at = escapeEnd(source, at);
      if (source[at] !== operator[index]) break;
      at++;
    }
    if (index === operator.length) return [operator, at] as const;
  }
  return [source.charAt(start), start + 1] as const;
}

type Group = ")" | "}" | '"' | "'" | "`" | "ansi";

// Only locate the end of a group. Do not evaluate parameter or command text.
function groupEnd(source: string, at: number, close: Group) {
  const stack = [{ close, wordStart: true }];
  while (at < source.length) {
    const state = stack.at(-1);
    if (!state) break;
    const top = state.close;
    const c = source.charAt(at);
    const next = source[at + 1];
    if (c === (top === "ansi" ? "'" : top)) {
      stack.pop();
    } else if (top === "'") {
      // Single quotes make every intervening character literal.
    } else if (c === "\\" && (top !== '"' || isDoubleEscape(next))) {
      if (top === ")" && !isNewline(next)) state.wordStart = false;
      at = escapeEnd(source, at);
      continue;
    } else if (top !== "`" && top !== "ansi") {
      const inQuote = top === '"';
      if (top === ")" && c === "#" && state.wordStart) {
        at = lineEnd(source, at);
        continue;
      }
      let nested: Group | undefined;
      if (c === "$" && (next === "{" || next === "(" || (!inQuote && next === "'"))) {
        nested = next === "{" ? "}" : next === "(" ? ")" : "ansi";
        at++;
      } else if (c === "`" || (!inQuote && (c === '"' || c === "'"))) {
        nested = c;
      } else if (top === ")" && c === "(") {
        nested = ")";
      }
      if (nested) {
        if (stack.length >= maxGroupDepth) return source.length;
        state.wordStart = c === "(";
        stack.push({ close: nested, wordStart: true });
      } else if (top === ")") state.wordStart = isBoundary(c);
    }
    at++;
  }
  return at;
}

function parameterEnd(source: string, at: number) {
  const c = source[at + 1];
  if (c === "{") return groupEnd(source, at + 2, "}");
  if (c !== undefined && /[0-9*@#?$!-]/.test(c)) return at + 2;
  name.lastIndex = at + 1;
  return name.test(source) ? name.lastIndex : at;
}

function doubleQuoted({ source, emit }: ScanContext, start: number) {
  let at = start + 1;
  let plain = start;
  while (at < source.length) {
    const c = source.charAt(at);
    const next = source[at + 1];
    if (c === "\\" && isDoubleEscape(next)) {
      at = escapeEnd(source, at);
    } else if (c === "`" || (c === "$" && next === "(")) {
      at = groupEnd(source, at + (c === "$" ? 2 : 1), c === "$" ? ")" : "`");
    } else if (c === "$") {
      const end = parameterEnd(source, at);
      if (end > at) {
        if (at > plain) emit(plain, at, "string");
        emit(at, end, "property");
        plain = at = end;
      } else at++;
    } else {
      at++;
      if (c === '"') break;
    }
  }
  if (at > plain) emit(plain, at, "string");
  return at;
}

interface HereDoc {
  delimiter: string;
  quoted: boolean;
  stripTabs: boolean;
}

function hereDelimiter(source: string, start: number, stripTabs: boolean) {
  let at = start;
  for (;;) {
    while (isBlank(source[at])) at++;
    if (source[at] !== "\\" || !isNewline(source[at + 1])) break;
    at = escapeEnd(source, at);
  }
  const from = at;
  const parts: string[] = [];
  let quote: "'" | '"' | undefined;
  let quoted = false;
  if (source[at] === "#") return;
  while (at < source.length) {
    const c = source.charAt(at);
    if (!quote && isBoundary(c)) break;
    if (c === quote) quote = undefined;
    else if (!quote && (c === '"' || c === "'")) {
      quote = c;
      quoted = true;
    } else if (c === "\\" && quote !== "'" && (!quote || isDoubleEscape(source[at + 1]))) {
      if (!isNewline(source[at + 1])) {
        const escaped = source[at + 1];
        if (escaped === undefined) return;
        parts.push(escaped);
        quoted = true;
      }
      at = escapeEnd(source, at);
      continue;
    } else {
      // Specialized Bash quoting and substitutions in delimiter words are outside the subset.
      if (!quote && c === "$" && (source[at + 1] === "'" || source[at + 1] === "(")) return;
      parts.push(c);
    }
    at++;
  }
  if (quote || from === at) return;
  return { from, to: at, doc: { delimiter: parts.join(""), stripTabs, quoted } };
}

function hereBody(
  { source, emit }: ScanContext,
  start: number,
  { delimiter, stripTabs, quoted }: HereDoc,
) {
  let at = start;
  let logicalStart = start;
  let prefixLength = 0;
  let matching = true;
  while (at < source.length) {
    const end = lineEnd(source, at);
    let word = at;
    if (stripTabs && prefixLength === 0) while (source[word] === "\t") word++;
    let fragmentEnd = end;
    let continued = false;
    if (!quoted && end < source.length && source[end - 1] === "\\") {
      let backslash = end - 1;
      while (backslash > word && source[backslash - 1] === "\\") backslash--;
      continued = (end - backslash) % 2 === 1;
      if (continued) fragmentEnd--;
    }
    if (matching) {
      const length = fragmentEnd - word;
      matching =
        prefixLength + length <= delimiter.length &&
        delimiter.startsWith(source.slice(word, fragmentEnd), prefixLength);
      prefixLength += length;
    }
    if (!continued) {
      if (matching && prefixLength === delimiter.length) {
        if (logicalStart > start) emit(start, logicalStart, "string");
        if (end > logicalStart) emit(logicalStart, end, "marker");
        return nextLine(source, end);
      }
      logicalStart = nextLine(source, end);
      prefixLength = 0;
      matching = true;
    }
    at = nextLine(source, end);
  }
  if (at > start) emit(start, at, "string");
  return at;
}

export const shell: Language = {
  id: "shell",
  extensions: [".sh", ".bash"],
  aliases: ["bash", "sh"],
  scan(context) {
    const { source, emit } = context;
    const pending: HereDoc[] = [];
    let wordStart = true;
    // An assignment prefix allows another assignment, but not a reserved word.
    let position: "command" | "assignment" | "argument" = "command";
    function takeWord() {
      if (wordStart) position = "argument";
      wordStart = false;
    }
    let at = source[0] === "\ufeff" ? 1 : 0;
    while (at < source.length) {
      const start = at;
      const c = source.charAt(at);
      const next = source[at + 1];
      if (isBlank(c)) {
        at++;
        wordStart = true;
      } else if (isNewline(c)) {
        at = nextLine(source, at);
        for (const doc of pending) at = hereBody(context, at, doc);
        pending.length = 0;
        wordStart = true;
        position = "command";
      } else if (wordStart && c === "#") {
        at = lineEnd(source, at);
        emit(start, at, "comment");
      } else if (c === "\\") {
        at = escapeEnd(source, at);
        if (!isNewline(next)) takeWord();
      } else if (
        c === '"' ||
        c === "'" ||
        c === "`" ||
        (c === "$" && (next === "'" || next === "("))
      ) {
        if (c === '"') at = doubleQuoted(context, at);
        else {
          const close = c === "$" ? (next === "'" ? "ansi" : ")") : c;
          at = groupEnd(source, at + (c === "$" ? 2 : 1), close);
          emit(start, at, "string");
        }
        takeWord();
      } else if (c === "$") {
        at = parameterEnd(source, at);
        if (at > start) emit(start, at, "property");
        else at++;
        takeWord();
      } else if (wordStart && position === "command" && "!{}".includes(c) && isBoundary(next)) {
        // These reserved words are ordinary text inside an argument or a larger word.
        emit(start, ++at, "keyword");
        wordStart = false;
        position = c === "}" ? "argument" : "command";
      } else if (wordStart && c === "(" && next === "(") {
        // Arithmetic uses << as a shift, not a here-document.
        at = groupEnd(source, at + 1, ")");
        emit(start, start + 2, "operator");
        if (at > start + 3 && source.slice(at - 2, at) === "))") emit(at - 2, at, "operator");
        wordStart = true;
        position = "argument";
      } else if ("|&;()<>".includes(c)) {
        const [operator, end] = operatorAt(source, at);
        at = end;
        emit(start, at, "operator");
        if (operator === "<<" || operator === "<<-") {
          const delimiter = hereDelimiter(source, at, operator === "<<-");
          if (delimiter) {
            if (pending.length >= maxPendingHereDocs) return;
            pending.push(delimiter.doc);
            emit(delimiter.from, delimiter.to, "marker");
            at = delimiter.to;
            wordStart = false;
            position = "argument";
            continue;
          }
        }
        wordStart = true;
        position = operator.includes("<") || operator.includes(">") ? "argument" : "command";
      } else {
        name.lastIndex = at;
        const word: string | undefined =
          wordStart && position !== "argument" ? name.exec(source)?.[0] : undefined;
        if (word) {
          at = name.lastIndex;
          const assignment = source.startsWith("+=", at) ? 2 : source[at] === "=" ? 1 : 0;
          if (assignment) {
            emit(start, at, "property");
            emit(at, at + assignment, "operator");
            at += assignment;
            position = "assignment";
          } else if (position === "command" && isBoundary(source[at]) && commandWords.has(word)) {
            emit(start, at, "keyword");
            if (!commandFollows.has(word)) position = "argument";
          } else position = "argument";
          wordStart = false;
        } else {
          at++;
          takeWord();
        }
      }
    }
  },
};
