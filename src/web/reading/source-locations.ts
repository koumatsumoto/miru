import { sourceLineBreaks } from "../../shared/source-line-breaks";
import type { LineLocation } from "../../shared/viewer-api";
export type { LineLocation } from "../../shared/viewer-api";

interface SourceLines {
  start: number;
  contentEnd: number;
  copyEnd: number;
}

export function countSourceLines(source: string) {
  const breaks = sourceLineBreaks();
  let count = 1;
  while (breaks.test(source)) count++;
  return count;
}

// Locations are 1-based and inclusive. A final newline starts a last empty line.
export function sourceLines(source: string, { from, to }: LineLocation): SourceLines | undefined {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) return;
  const breaks = sourceLineBreaks();
  for (let line = 1; line < from; line++) {
    if (!breaks.test(source)) return;
  }
  const start = breaks.lastIndex;
  for (let line = from; line < to; line++) {
    if (!breaks.test(source)) return;
  }
  const ending = breaks.exec(source);
  return {
    start,
    contentEnd: ending?.index ?? source.length,
    copyEnd: ending ? breaks.lastIndex : source.length,
  };
}

export function locationReference(path: string, { from, to }: LineLocation) {
  // A bare a:42 would be a drive-relative path on Windows, not a line reference.
  const target = path.length === 1 && /[A-Za-z]/u.test(path) ? "./" + path : path;
  return target + ":" + from + (from === to ? "" : "-" + to);
}
