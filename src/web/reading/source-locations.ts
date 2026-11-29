import type { LineLocation } from "../../shared/viewer-api";
export type { LineLocation } from "../../shared/viewer-api";

export interface SourceLines {
  start: number;
  contentEnd: number;
  copyEnd: number;
}

// Locations are 1-based and inclusive. A final newline starts a last empty line.
export function sourceLines(source: string, { from, to }: LineLocation): SourceLines | undefined {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) return;
  let start = 0;
  for (let line = 1; line < from; line++) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) return;
    start = newline + 1;
  }
  let cursor = start;
  for (let line = from; line < to; line++) {
    const newline = source.indexOf("\n", cursor);
    if (newline < 0) return;
    cursor = newline + 1;
  }
  const newline = source.indexOf("\n", cursor);
  if (newline < 0) return { start, contentEnd: source.length, copyEnd: source.length };
  return {
    start,
    contentEnd: newline > cursor && source[newline - 1] === "\r" ? newline - 1 : newline,
    copyEnd: newline + 1,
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
  for (let offset = source.indexOf("\n"); offset >= 0 && offset < last;) {
    to++;
    if (offset < start) from++;
    offset = source.indexOf("\n", offset + 1);
  }
  if (start === last) from = to;
  return { from, to };
}

export function locationReference(path: string, { from, to }: LineLocation) {
  return path + ":" + from + (from === to ? "" : "-" + to);
}
