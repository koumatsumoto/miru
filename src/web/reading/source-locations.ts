import { sourceLineBreaks } from "../../shared/source-line-breaks";
import type { LineLocation } from "../../shared/viewer-api";
export type { LineLocation } from "../../shared/viewer-api";

// A final line break starts a last empty line, even when there is no other content.
export function countSourceLines(source: string) {
  const breaks = sourceLineBreaks();
  let count = 1;
  while (breaks.test(source)) count++;
  return count;
}

export function locationReference(path: string, { from, to }: LineLocation) {
  // A bare a:42 would be a drive-relative path on Windows, not a line reference.
  const target = path.length === 1 && /[A-Za-z]/u.test(path) ? "./" + path : path;
  return target + ":" + from + (from === to ? "" : "-" + to);
}

export function sourceLineContent(source: string, { from, to }: LineLocation) {
  const breaks = sourceLineBreaks();
  let start = 0;
  for (let line = 1; line <= to; line++) {
    const nextBreak = breaks.exec(source);
    if (!nextBreak) return line < from ? "" : source.slice(start);
    if (line === to) return source.slice(start, nextBreak.index);
    if (line === from - 1) start = breaks.lastIndex;
  }
  return "";
}
