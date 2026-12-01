import { sourceLineBreaks } from "../../shared/source-line-breaks";
import type { LineLocation } from "../../shared/viewer-api";
export type { LineLocation } from "../../shared/viewer-api";

export interface SourceLines {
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

export function selectedLines(
  source: string,
  start: number,
  end: number,
): LineLocation | undefined {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > source.length
  )
    return;
  // A selection ending just before the next line does not include that line.
  const last = end > start ? end - 1 : start;
  let from = 1;
  let to = 1;
  const breaks = sourceLineBreaks();
  while (breaks.test(source) && breaks.lastIndex <= last) {
    to++;
    if (breaks.lastIndex <= start) from++;
  }
  return { from, to };
}

export function locationReference(path: string, { from, to }: LineLocation) {
  // A bare a:42 would be a drive-relative path on Windows, not a line reference.
  const target = path.length === 1 && /[A-Za-z]/u.test(path) ? "./" + path : path;
  return target + ":" + from + (from === to ? "" : "-" + to);
}
