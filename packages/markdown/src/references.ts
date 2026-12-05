import { caseFold, unescape } from "./characters.ts";

const angleDestination = /<(?:\\[<>\\]|[^<>\n\\]|\\(?![<>\\]))*>/y;
const blankLine = /\n[ \t]*\n/y;

export interface Destination {
  destination: string;
  title: string | null;
  end: number;
}
export function labelKey(value: string, gfm: boolean) {
  // GFM 0.29 uses ASCII whitespace; CommonMark 0.31.2 names only spaces, tabs and line endings.
  const whitespace = gfm ? /[ \t\r\n\v\f]+/gu : /[ \t\r\n]+/gu;
  return caseFold(value).replace(whitespace, " ").replace(/^ | $/gu, "");
}

const unfinishedLabel = Symbol("unfinished label");
function scanLabel(text: string, at: number) {
  if (text[at] !== "[") return;
  let count = 0;
  for (let i = at + 1; i < text.length; count++) {
    if (count > 999 || text[i] === "[") return;
    if (text[i] === "\\" && /[[\]\\]/u.test(text[i + 1] ?? "")) {
      i += 2;
      count++;
      continue;
    }
    if (text[i] === "]") return { value: text.slice(at + 1, i), end: i + 1 };
    i += text.codePointAt(i)! > 0xffff ? 2 : 1;
  }
  return count <= 999 ? unfinishedLabel : undefined;
}

export function labelAt(text: string, at: number) {
  const found = scanLabel(text, at);
  return found === unfinishedLabel ? undefined : found;
}

export function destinationAt(text: string, at: number, empty: boolean) {
  if (text[at] === "<") {
    angleDestination.lastIndex = at;
    const match = angleDestination.exec(text);
    if (!match) return;
    const raw = match[0];
    return { value: unescape(raw.slice(1, -1)), end: at + raw.length };
  }
  let depth = 0;
  let i = at;
  for (; i < text.length; i++) {
    const char = text.charAt(i);
    const code = char.charCodeAt(0);
    if (code <= 32 || code === 127) break;
    if (char === "\\" && /[()\\]/u.test(text[i + 1] ?? "")) {
      i++;
      continue;
    }
    if (char === "(") depth++;
    if (char === ")" && depth-- === 0) break;
  }
  if (depth > 0 || (i === at && !empty)) return;
  return { value: unescape(text.slice(at, i)), end: i };
}
function lineSpace(char: string | undefined, gfm: boolean) {
  return char === " " || char === "\t" || (gfm && (char === "\v" || char === "\f"));
}
function space(text: string, at: number, gfm: boolean) {
  while (text[at] === "\n" || lineSpace(text[at], gfm)) at++;
  return at;
}
function titleAt(text: string, at: number) {
  const open = text[at];
  if (open !== '"' && open !== "'" && open !== "(") return;
  const close = open === "(" ? ")" : open;
  for (let i = at + 1; i < text.length; i++) {
    const char = text[i];
    if (char === "\\" && [open, close, "\\"].includes(text.charAt(i + 1))) {
      i++;
      continue;
    }
    if (char === close) {
      // Trim physical paragraph indentation before interpreting escapes and entities.
      const title = text.slice(at + 1, i).replace(/\n[ \t]+/gu, "\n");
      return { value: unescape(title), end: i + 1 };
    }
    if (char === "(" && open === "(") return;
    if (char === "\n") {
      blankLine.lastIndex = i;
      if (blankLine.test(text)) return;
    }
  }
  return undefined;
}
export function inlineDestination(text: string, at: number, gfm: boolean): Destination | undefined {
  if (text[at] !== "(") return;
  const start = space(text, at + 1, gfm);
  if (text[start] === ")") return { destination: "", title: null, end: start + 1 };
  const destination = destinationAt(text, start, true);
  if (!destination) return;
  let end = space(text, destination.end, gfm);
  let title: string | null = null;
  if (end > destination.end) {
    const found = titleAt(text, end);
    if (found) {
      title = found.value;
      end = space(text, found.end, gfm);
    }
  }
  if (text[end] === ")") return { destination: destination.value, title, end: end + 1 };
  return undefined;
}
export function definitionAt(text: string, from: number, gfm: boolean) {
  let start = from;
  while (text[start] === " " || text[start] === "\t") start++;
  const label = labelAt(text, start);
  if (!label || text[label.end] !== ":") return;
  const key = labelKey(label.value, gfm);
  if (!key) return;
  const at = space(text, label.end + 1, gfm);
  if (text.slice(label.end + 1, at).split("\n").length > 2) return;
  const target = destinationAt(text, at, false);
  if (!target) return;
  const labelFrom = start + 1;
  const labelTo = label.end - 1;
  function endOfLine(index: number) {
    while (lineSpace(text[index], gfm)) index++;
    return text[index] === "\n" ? index + 1 : index === text.length ? index : undefined;
  }
  const targetEnd = endOfLine(target.end);
  const firstTitle = space(text, target.end, gfm);
  if (firstTitle > target.end && text.slice(target.end, firstTitle).split("\n").length <= 2) {
    const title = titleAt(text, firstTitle);
    if (title) {
      const end = endOfLine(title.end);
      if (end !== undefined)
        return {
          label: key,
          labelFrom,
          labelTo,
          destination: target.value,
          title: title.value,
          end,
        };
    }
  }
  if (targetEnd !== undefined)
    return {
      label: key,
      labelFrom,
      labelTo,
      destination: target.value,
      title: null,
      end: targetEnd,
    };
  return undefined;
}

// Test a possible block boundary without reading beyond a valid label and its
// destination. The ordinary paragraph parser still owns the definition node.
export function startsDefinition(line: string, following: Iterator<string, void>, gfm: boolean) {
  let start = 0;
  while (line[start] === " " || line[start] === "\t") start++;
  let label = scanLabel(line, start);
  while (label === unfinishedLabel) {
    const next = following.next();
    if (next.done) return false;
    line += "\n" + next.value;
    label = scanLabel(line, start);
  }
  if (!label || line[label.end] !== ":") return false;
  if (definitionAt(line, 0, gfm)) return true;
  if (space(line, label.end + 1, gfm) !== line.length) return false;
  const next = following.next();
  return !next.done && definitionAt(line + "\n" + next.value, 0, gfm) !== undefined;
}
