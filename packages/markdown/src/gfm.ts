import type { Alignment } from "./ast.ts";
import { sliceLine, type Line } from "./lines.ts";

export function cells(line: Line): Line[] {
  const text = line.text;
  const cuts: number[] = [];
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && !escaped) cuts.push(i);
    escaped = text[i] === "\\" && !escaped;
  }
  let start = 0;
  const out: Line[] = [];
  for (const end of [...cuts, text.length]) {
    const value = text.slice(start, end);
    const offset = /^[ \t]*/u.exec(value)![0].length;
    const part = sliceLine(line, start + offset);
    out.push({ ...part, text: value.trim(), end: line.start + end, after: line.start + end });
    start = end + 1;
  }
  if (cuts.length && !out[0].text) out.shift();
  if (cuts.length && !out.at(-1)?.text) out.pop();
  return out;
}
export function tableAlignment(line: Line): Alignment[] | undefined {
  if (!/^[ \t:|-]+$/u.test(line.text)) return;
  const values = cells(line).map((cell) => cell.text);
  if (!values.length || values.some((v) => !/^:?-+:?$/u.test(v))) return;
  return values.map((v) =>
    v.endsWith(":") ? (v.startsWith(":") ? "center" : "right") : v.startsWith(":") ? "left" : null,
  );
}

export function extendedLink(source: string, at: number) {
  if (at && !/[\s*_~([]/u.test(source[at - 1])) return;
  const first = source[at];
  if (!/[a-zA-Z0-9._+-]/u.test(first)) return;
  const text = source.slice(at);
  const web = /^(https?:\/\/|www\.)([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)([^\s<]*)/u.exec(text);
  if (
    web &&
    web[2].split(".").length >= 2 &&
    web[2]
      .split(".")
      .slice(-2)
      .every((s) => !s.includes("_"))
  ) {
    let value = web[0];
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
    return { text: value, destination: web[1] === "www." ? "http://" + value : value };
  }
  const mail = /^(mailto:|xmpp:)?([a-zA-Z0-9._+-]+@[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)/u.exec(
    text,
  );
  if (mail && /[a-zA-Z0-9]$/u.test(mail[2])) {
    const path =
      mail[1] === "xmpp:"
        ? (/^\/[a-zA-Z0-9_@.-]+/u.exec(text.slice(mail[0].length))?.[0] ?? "")
        : "";
    return { text: mail[0] + path, destination: mail[1] ? mail[0] + path : "mailto:" + mail[2] };
  }
}

export function filterTags(value: string): string | undefined {
  const result = value.replace(
    /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?=[ />\t\n]))/giu,
    "&lt;",
  );
  return result === value ? undefined : result;
}
