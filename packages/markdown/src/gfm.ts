import type { Alignment, RawHtml, SourceSegment } from "./ast.ts";
import { mapped, sliceLine, sourceOffset, trimIndent, trimLineEnd, type Line } from "./lines.ts";

export function tableRow(line: Line) {
  const text = line.text;
  const cuts: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && text[i - 1] !== "\\") cuts.push(i);
  }
  let start = 0;
  let previous = line;
  let previousStart = 0;
  const out: Line[] = [];
  for (const end of [...cuts, text.length]) {
    const value = text.slice(start, end);
    const content = trimIndent(value);
    const target = start + value.length - content.length;
    // Reuse the previous cell's column instead of recounting tabs from the row start.
    const part = sliceLine(previous, target - previousStart);
    previous = part;
    previousStart = target;
    const boundary = sourceOffset(line, end);
    out.push({ ...part, text: trimLineEnd(content), end: boundary, after: boundary });
    start = end + 1;
  }
  if (cuts.length && !out[0].text) out.shift();
  if (cuts.length && !out.at(-1)?.text) out.pop();
  return { cells: out, pipes: cuts };
}

// Strip one layer of table escaping before any inline syntax is interpreted.
// Each decoded pipe still maps to its full two-character source span.
export function tableCellInline(line: Line) {
  const { text } = line;
  if (!text.includes("\\|")) return mapped([line]);
  const parts: string[] = [];
  const sourceMap: SourceSegment[] = [];
  let cursor = 0;
  let offset = 0;
  function add(start: number, end: number, value: string) {
    if (!value) return;
    sourceMap.push({
      from: sourceOffset(line, start),
      to: sourceOffset(line, end),
      valueFrom: cursor,
      valueTo: cursor + value.length,
    });
    parts.push(value);
    cursor += value.length;
  }
  for (const { index } of text.matchAll(/\\\|/gu)) {
    add(offset, index, text.slice(offset, index));
    offset = index + 2;
    add(index, offset, "|");
  }
  add(offset, text.length, text.slice(offset));
  return { value: parts.join(""), sourceMap };
}
export function tableAlignment(line: Line): Alignment[] | undefined {
  if (!/^[ \t:|-]+$/u.test(line.text)) return;
  const values = tableRow(line).cells.map((cell) => cell.text);
  if (!values.length || values.some((v) => !/^:?-+:?$/u.test(v))) return;
  return values.map((v) =>
    v.endsWith(":") ? (v.startsWith(":") ? "center" : "right") : v.startsWith(":") ? "left" : null,
  );
}

// Web autolinks require an opening boundary; email addresses can appear anywhere in text.
export const webLinkBoundary = (character: string) => /[ \t\n\v\f\r*_~([]/u.test(character);

const web = /(https?:\/\/|www\.)([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)([^ \t\n\v\f\r<]*)/y;
const webInLabel = /(https?:\/\/|www\.)([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)([^ \t\n\v\f\r<[\]]*)/y;
const email = /(mailto:|xmpp:)?([a-zA-Z0-9._+-]+@[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)/y;
const resource = /\/[a-zA-Z0-9_@.-]+/y;

// Index only the actual starts of mailbox candidates, not every word following punctuation.
export function extendedEmailStarts(source: string) {
  // No web or email spelling is possible: scan this paragraph as ordinary inline text.
  if (!/@|:\/\/|www\./iu.test(source)) return;
  const starts = new Set<number>();
  for (let at = source.indexOf("@"); at >= 0; at = source.indexOf("@", at + 1)) {
    let start = at;
    while (start > 0 && /[a-zA-Z0-9._+-]/u.test(source[start - 1])) start--;
    if (start === at) continue;
    for (const prefix of ["mailto:", "xmpp:"]) {
      const from = start - prefix.length;
      if (
        from >= 0 &&
        source.startsWith(prefix, from) &&
        (!from || !/[a-zA-Z0-9]/u.test(source[from - 1]))
      ) {
        start = from;
        break;
      }
    }
    starts.add(start);
  }
  return starts;
}

export function extendedLink(source: string, at: number, inLabel: boolean, emailStart: boolean) {
  const webStart = !at || webLinkBoundary(source[at - 1]);
  if (!webStart && !emailStart) return;
  const first = source[at];
  if (!/[a-zA-Z0-9._+-]/u.test(first)) return;
  const urlPattern = inLabel ? webInLabel : web;
  urlPattern.lastIndex = at;
  const url = webStart && urlPattern.exec(source);
  if (
    url &&
    url[2].split(".").length >= 2 &&
    url[2]
      .split(".")
      .slice(-2)
      .every((s) => !s.includes("_"))
  ) {
    let value = url[0];
    const following = source[at + value.length];
    if (inLabel && (following === "[" || following === "]")) {
      // A provisional link must leave the escape with its Markdown bracket.
      let end = value.length;
      while (value[end - 1] === "\\") end--;
      if ((value.length - end) % 2 === 1) value = value.slice(0, -1);
    }
    const parens = Array.from(value).reduce(
      (count, c) => count + Number(c === "(") - Number(c === ")"),
      0,
    );
    let surplus = Math.max(-parens, 0);
    for (;;) {
      const trimmed = value.replace(/[?!.,:*_~]+$/u, "").replace(/&[a-zA-Z0-9]+;$/u, "");
      if (trimmed !== value) value = trimmed;
      else if (value.endsWith(")") && surplus > 0) {
        value = value.slice(0, -1);
        surplus--;
      } else break;
    }
    return { text: value, destination: url[1] === "www." ? "http://" + value : value };
  }
  if (!emailStart) return;
  email.lastIndex = at;
  const mail = email.exec(source);
  if (mail && /[a-zA-Z0-9]$/u.test(mail[2])) {
    resource.lastIndex = at + mail[0].length;
    const path = mail[1] === "xmpp:" ? (resource.exec(source)?.[0] ?? "") : "";
    return { text: mail[0] + path, destination: mail[1] ? mail[0] + path : "mailto:" + mail[2] };
  }
  return undefined;
}

// Only classify against this view: offsets and raw HTML keep the authored characters.
export const gfmTagSyntax = (text: string) => text.replace(/[\v\f]/gu, " ");

export function tagFilterMetadata(value: string): Pick<RawHtml, "filteredValue"> {
  const result = value.replace(
    /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?=[ />\t\n\v\f]))/giu,
    "&lt;",
  );
  return result === value ? {} : { filteredValue: result };
}
