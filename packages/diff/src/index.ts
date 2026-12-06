import { annotateInlineChanges, type InlineChange } from "./intraline.ts";

export type { InlineChange } from "./intraline.ts";
export { diffPartRows } from "./rows.ts";

export interface DiffPart {
  value: string;
  added?: true;
  removed?: true;
  /** Corresponding entries in the neighboring replacement part are in the same order. */
  inline?: InlineChange[];
}

/** Compare lines, then annotate corresponding replacements within the remaining budget. */
export function diffLinesWithInlineChanges(
  before: string,
  after: string,
  shouldStop: () => boolean = () => false,
): DiffPart[] | undefined {
  const parts = diffLines(before, after, shouldStop);
  if (parts) annotateInlineChanges(parts, shouldStop);
  return parts;
}

type Kind = "equal" | "added" | "removed";
export const maxDiffLines = 30_000;
const maxEdits = 10_000;
const maxTraceCells = 2_000_000; // At most 8 MB for recorded frontier coordinates.
const maxWork = 8_000_000;

function lines(text: string) {
  // Include line endings in the comparison, without inventing a final empty line.
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

function countLines(text: string, limit: number) {
  let count = text.length && !text.endsWith("\n") ? 1 : 0;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    if (++count > limit) break;
  }
  return count;
}

export function countDiffLines(text: string) {
  return countLines(text, Infinity);
}

export function exceedsDiffLineLimit(before: string, after: string) {
  // Even a blank line occupies one code unit. Small comparisons need no scan.
  if (before.length + after.length <= maxDiffLines) return false;
  const remaining = maxDiffLines - countLines(before, maxDiffLines);
  return remaining < 0 || countLines(after, remaining) > remaining;
}

/** Compare original lines. A limit or a stop request never returns partial runs. */
export function diffLines(
  before: string,
  after: string,
  shouldStop: () => boolean = () => false,
): DiffPart[] | undefined {
  if (shouldStop() || exceedsDiffLineLimit(before, after)) return;
  if (before === after) return before ? [{ value: before }] : [];
  let work = 0;
  function spend() {
    work++;
    return work <= maxWork && ((work & 255) !== 0 || !shouldStop());
  }

  const left = lines(before);
  const right = lines(after);
  const shared = Math.min(left.length, right.length);
  let prefix = 0;
  let suffix = 0;
  while (prefix < shared && left[prefix] === right[prefix]) {
    if (!spend()) return;
    prefix++;
  }
  while (prefix + suffix < shared && left.at(-1 - suffix) === right.at(-1 - suffix)) {
    if (!spend()) return;
    suffix++;
  }
  const oldLength = left.length - prefix - suffix;
  const newLength = right.length - prefix - suffix;
  if (Math.abs(oldLength - newLength) > maxEdits || shouldStop()) return;

  // Each frontier slot is the furthest old-line coordinate on one diagonal.
  // Pick a legal edge inside the grid. A tie prefers an insertion as the
  // latest edge; duplicate lines still have a deterministic alignment.
  // A slot counts deletions. At depth d, insertions = d - slot cannot
  // exceed the new middle and deletions cannot exceed the old middle.
  const firstSlotAt = (depth: number) => Math.max(0, depth - newLength);
  function nextEdit(row: Int32Array, slot: number, diagonal: number) {
    const insertion = row[slot] ?? -1;
    const deletion = row[slot - 1] ?? -1;
    const added = insertion >= 0 && insertion - diagonal <= newLength ? insertion : -1;
    const removed = deletion >= 0 && deletion < oldLength ? deletion + 1 : -1;
    if (added >= removed) return added >= 0 ? "added" : undefined;
    return "removed";
  }

  function finish(trace: readonly Int32Array[]) {
    const parts: DiffPart[] = [];
    // Collect chunks backwards. Between equal ranges, group deletions before
    // insertions in display order regardless of how their edges interleaved.
    function append(kind: Kind, from: number, to: number) {
      if (from === to) return;
      const rows = kind === "added" ? right : left;
      const value = rows.slice(from, to).join("");
      parts.push(
        kind === "equal"
          ? { value }
          : kind === "added"
            ? { value, added: true }
            : { value, removed: true },
      );
    }
    let endX = oldLength;
    let endY = newLength;
    function changesFrom(x: number, y: number) {
      append("added", prefix + y, prefix + endY);
      append("removed", prefix + x, prefix + endX);
    }
    append("equal", left.length - suffix, left.length);
    let x = oldLength;
    let y = newLength;
    for (let edits = trace.length - 1; edits > 0; edits--) {
      if (!spend()) return;
      const diagonal = x - y;
      const slot = (diagonal + edits) / 2 - firstSlotAt(edits - 1);
      const previous = trace[edits - 1];
      if (!previous) return;
      const edit = nextEdit(previous, slot, diagonal);
      if (!edit) return;
      const previousX = previous[edit === "added" ? slot : slot - 1];
      if (previousX === undefined) return;
      const matchedFrom = previousX + Number(edit === "removed");
      const matchedY = matchedFrom - diagonal;
      if (matchedFrom < x) {
        changesFrom(x, y);
        append("equal", prefix + matchedFrom, prefix + x);
        endX = matchedFrom;
        endY = matchedY;
      }
      x = previousX;
      y = matchedY - Number(edit === "added");
    }
    changesFrom(0, 0);
    append("equal", 0, prefix);
    return shouldStop() ? undefined : parts.reverse();
  }

  // Deleting or adding the entire middle needs no frontier.
  if (!oldLength || !newLength) return finish([]);
  // Without a common line, there is no alignment to find. Use one edit block
  // instead of filling a trace for a large rewrite.
  function hasCommonLine() {
    const [short, long] = oldLength <= newLength ? [left, right] : [right, left];
    const shortEnd = prefix + Math.min(oldLength, newLength);
    const longEnd = prefix + Math.max(oldLength, newLength);
    const candidates = new Set<string>();
    for (let i = prefix; i < shortEnd; i++) {
      if (!spend()) return;
      const line = short[i];
      if (line === undefined) return;
      candidates.add(line);
    }
    for (let i = prefix; i < longEnd; i++) {
      if (!spend()) return;
      const line = long[i];
      if (line === undefined) return;
      if (candidates.has(line)) return true;
    }
    return false;
  }
  const common = hasCommonLine();
  if (common === undefined || shouldStop()) return;
  if (!common) return oldLength + newLength <= maxEdits ? finish([]) : undefined;

  const trace = [Int32Array.of(0)];
  let cells = 1;
  for (let edits = 1; edits <= maxEdits; edits++) {
    const firstSlot = firstSlotAt(edits);
    const width = Math.min(edits, oldLength) - firstSlot + 1;
    cells += width;
    if (cells > maxTraceCells || shouldStop()) return;
    const row = new Int32Array(width).fill(-1);
    const previous = trace.at(-1);
    if (!previous) return;
    trace.push(row);
    const previousFirst = firstSlotAt(edits - 1);
    for (let index = 0; index < width; index++) {
      if (!spend()) return;
      const slot = firstSlot + index;
      const diagonal = 2 * slot - edits;
      const previousSlot = slot - previousFirst;
      const edit = nextEdit(previous, previousSlot, diagonal);
      if (!edit) continue;
      const previousX = previous[edit === "added" ? previousSlot : previousSlot - 1];
      if (previousX === undefined) return;
      let x = previousX + Number(edit === "removed");
      let y = x - diagonal;
      while (x < oldLength && y < newLength) {
        if (!spend()) return;
        const oldLine = left[prefix + x];
        if (oldLine === undefined || oldLine !== right[prefix + y]) break;
        x++;
        y++;
      }
      row[index] = x;
      if (x === oldLength && y === newLength) return finish(trace);
    }
  }
  return undefined;
}
