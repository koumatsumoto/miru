import type { Language, ScanContext } from "../types.ts";

function fieldSpace(char: string | undefined) {
  return char === " " || char === "\t" || char === "\r";
}

function forEachLine(source: string, scan: (start: number, end: number) => void) {
  let start = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (start < source.length) {
    // Git reads LF-delimited records and strips one trailing CR, including at EOF.
    const next = source.indexOf("\n", start);
    const end = next < 0 ? source.length : next;
    scan(start, end > start && source[end - 1] === "\r" ? end - 1 : end);
    start = end + 1;
  }
}

function escaped(source: string, at: number, floor: number): boolean {
  let start = at;
  while (start > floor && source[start - 1] === "\\") start--;
  return (at - start) % 2 === 1;
}

function scanIgnore({ source, emit }: ScanContext) {
  forEachLine(source, (start, end) => {
    if (source[start] === "#") {
      emit(start, end, "comment");
      return;
    }
    const physicalEnd = end;
    while (end > start && source[end - 1] === " ") end--;
    if (end < physicalEnd && escaped(source, end, start)) end++;
    if (start === end) return;

    let from = start;
    if (source[from] === "!") {
      emit(from, from + 1, "operator");
      from++;
    }
    if (from < end && source[from] === "/") {
      emit(from, from + 1, "punctuation");
      from++;
    }
    const directory = from < end && source[end - 1] === "/" && !escaped(source, end - 1, from);
    const patternEnd = end - Number(directory);
    if (from < patternEnd) emit(from, patternEnd, "string");
    if (directory) emit(patternEnd, end, "punctuation");
  });
}

function patternEnd(source: string, start: number, end: number): number {
  let cursor = start;
  if (source[cursor] !== '"') {
    while (cursor < end && !fieldSpace(source[cursor])) cursor++;
    return cursor;
  }
  // Only a quoted attribute pattern uses C-style escapes; read, never decode.
  cursor++;
  while (cursor < end) {
    const char = source[cursor++];
    if (char === '"') return cursor;
    if (char === "\\" && cursor < end) cursor++;
  }
  return end;
}

function scanAttributes({ source, emit }: ScanContext) {
  forEachLine(source, (start, end) => {
    while (start < end && fieldSpace(source[start])) start++;
    if (start >= end) return;
    if (source[start] === "#") {
      emit(start, end, "comment");
      return;
    }
    // Quoting the pattern does not escape its literal leading exclamation mark.
    if (source[start] === "!" || (source[start] === '"' && source[start + 1] === "!")) return;
    const pattern = patternEnd(source, start, end);
    const raw = source.slice(start, pattern);
    const name = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    // A bare [attr] is an ordinary bracket pattern, not a macro definition.
    const macro = /^\[attr\][ \t\r]*[A-Za-z0-9_.]/u.test(name);
    emit(start, pattern, macro ? "keyword" : "string");
    if (pattern < end && !fieldSpace(source[pattern])) return;

    let cursor = pattern;
    while (cursor < end) {
      if (fieldSpace(source[cursor])) {
        cursor++;
        continue;
      }
      const from = cursor;
      while (cursor < end && !fieldSpace(source[cursor])) cursor++;
      const part = source.slice(from, cursor);
      const prefix = part[0] === "-" || part[0] === "!" ? 1 : 0;
      const equals = part.indexOf("=");
      const nameEnd = equals < 0 ? part.length : equals;
      if (
        (prefix && equals >= 0) ||
        !/^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/u.test(part.slice(prefix, nameEnd))
      )
        continue;
      if (prefix) emit(from, from + 1, "operator");
      emit(from + prefix, from + nameEnd, "attribute");
      if (equals >= 0) {
        emit(from + equals, from + equals + 1, "operator");
        if (from + equals + 1 < cursor) emit(from + equals + 1, cursor, "string");
      }
    }
  });
}

export const gitignore: Language = {
  id: "gitignore",
  filenames: [".gitignore"],
  extensions: [],
  aliases: [],
  scan: scanIgnore,
};

export const gitattributes: Language = {
  id: "gitattributes",
  filenames: [".gitattributes"],
  extensions: [],
  aliases: [],
  scan: scanAttributes,
};
