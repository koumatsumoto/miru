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
