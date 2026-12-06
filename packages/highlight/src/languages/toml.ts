import type { Language } from "../index.ts";

const newline = (char: string | undefined) => char === "\r" || char === "\n";
const valueDelimiters = " \t\r\n#,={}[]\"'";
const localDate = /^\d{4}-\d{2}-\d{2}$/u;
const clock = "\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?";
const offset = "(?:[Zz]|[+-]\\d{2}:\\d{2})?";
const localTime = new RegExp(`^${clock}$`, "u");
const dateTime = new RegExp(`^\\d{4}-\\d{2}-\\d{2}[Tt]${clock}${offset}$`, "u");
const number =
  /^(?:0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|[+-]?(?:inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?))$/u;
type Container = "array" | "table-key" | "table-value";

function quotedEnd(source: string, from: number, quote: "'" | '"', multiline: boolean) {
  let at = from + (multiline ? 3 : 1);
  while (at < source.length && (multiline || !newline(source[at]))) {
    if (quote === '"' && source[at] === "\\") {
      at++;
      if (at < source.length && (multiline || !newline(source[at]))) at++;
      continue;
    }
    if (source[at] === quote) {
      if (!multiline) return at + 1;
      if (source[at + 1] === quote && source[at + 2] === quote) {
        at += 3;
        // A multiline string can end with one or two literal copies of its quote.
        for (let suffix = 0; suffix < 2 && source[at] === quote; suffix++) at++;
        return at;
      }
    }
    at++;
  }
  return at;
}

export const toml: Language = {
  id: "toml",
  filenames: ["uv.lock"],
  extensions: [".toml"],
  aliases: [],
  scan({ source, emit }) {
    // Per-level key/value context, not a parsed or resolved configuration.
    const stack: Container[] = [];
    const bareKey = /[A-Za-z0-9_-]+/uy;
    const clockAt = new RegExp(`${clock}${offset}`, "yu");
    let pairKey = true;
    let leading = true;
    let header = 0;
    for (let at = source.charCodeAt(0) === 0xfeff ? 1 : 0; at < source.length;) {
      const start = at++;
      const char = source[start];
      if (newline(char)) {
        leading = true;
        header = 0;
        if (!stack.length) pairKey = true;
        continue;
      }
      if (char === " " || char === "\t") continue;

      const parent = stack.at(-1);
      if (leading && !parent && char === "[") {
        header = source[at] === "[" ? 2 : 1;
        at = start + header;
        emit(start, at, "punctuation");
        leading = false;
        pairKey = false;
        continue;
      }
      leading = false;
      const isKey = header !== 0 || (parent ? parent === "table-key" : pairKey);
      if (char === "#") {
        while (at < source.length && !newline(source[at])) at++;
        emit(start, at, "comment");
      } else if (char === "'" || char === '"') {
        const multiline = !isKey && source[at] === char && source[at + 1] === char;
        at = quotedEnd(source, start, char, multiline);
        emit(start, at, isKey ? "property" : "string");
      } else if (header && char === "]") {
        if (header === 2 && source[at] === "]") at++;
        header = 0;
        emit(start, at, "punctuation");
      } else if (char === "=") {
        if (parent === "table-key") stack[stack.length - 1] = "table-value";
        else if (!parent) pairKey = false;
        emit(start, at, "operator");
      } else if (char === "{" || char === "[") {
        stack.push(char === "{" ? "table-key" : "array");
        emit(start, at, "punctuation");
      } else if (char === "}" || char === "]" || char === ",") {
        if (char === "}" && parent?.startsWith("table-")) stack.pop();
        else if (char === "]" && parent === "array") stack.pop();
        else if (char === "," && parent === "table-value") stack[stack.length - 1] = "table-key";
        emit(start, at, "punctuation");
      } else if (isKey) {
        if (char === ".") {
          emit(start, at, "punctuation");
          continue;
        }
        bareKey.lastIndex = start;
        if (bareKey.test(source)) {
          at = bareKey.lastIndex;
          emit(start, at, "property");
        }
      } else {
        while (at < source.length && !valueDelimiters.includes(source.charAt(at))) at++;
        const value = source.slice(start, at);
        if (localDate.test(value)) {
          if (source[at] === " ") {
            clockAt.lastIndex = at + 1;
            if (
              clockAt.test(source) &&
              (clockAt.lastIndex === source.length ||
                valueDelimiters.includes(source.charAt(clockAt.lastIndex)))
            ) {
              at = clockAt.lastIndex;
            }
          }
          emit(start, at, "literal");
        } else if (
          localTime.test(value) ||
          dateTime.test(value) ||
          value === "true" ||
          value === "false"
        ) {
          emit(start, at, "literal");
        } else if (number.test(value)) {
          emit(start, at, "number");
        }
      }
    }
  },
};
