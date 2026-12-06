import type { DiffPart } from "./index.ts";
import { diffPartRows } from "./rows.ts";

interface ChangeRange {
  from: number;
  to: number;
}

export interface InlineChange {
  /** Zero-based line within the part. */
  line: number;
  /** UTF-16 half-open intervals within the line content, excluding its ending. */
  ranges: ChangeRange[];
}

interface Line {
  source: string;
  graphemes: Intl.SegmentData[];
}

const maxLineLength = 2_048;
const maxBlockLength = 32_768;
const maxLinePairs = 8_192;
const maxCharacterCells = 32_768;
const maxWork = 1_000_000;
const maxOutput = 2_000;
const exactSimilarity = 1_000;

function segmentLines(rows: string[], segmenter: Intl.Segmenter) {
  return rows.map((row): Line | undefined =>
    row.length > maxLineLength
      ? undefined
      : { source: row, graphemes: Array.from(segmenter.segment(row)) },
  );
}

// A suffix LCS table finds disjoint edits while keeping grapheme clusters intact.
// Strip the common ends first so that a small edit in a long line is still cheap.
function compareCharacters(left: Line, right: Line, spend: (work: number) => boolean) {
  const old = left.graphemes;
  const next = right.graphemes;
  const sharedLength = Math.min(old.length, next.length);
  if (sharedLength * 2 < Math.max(old.length, next.length)) return;
  if (!spend(old.length + next.length)) return;
  const sameAt = (x: number, y: number) => old[x]?.segment === next[y]?.segment;
  let start = 0;
  while (start < sharedLength && sameAt(start, start)) start++;
  let suffix = 0;
  while (start + suffix < sharedLength && sameAt(old.length - 1 - suffix, next.length - 1 - suffix))
    suffix++;
  const oldEnd = old.length - suffix;
  const newEnd = next.length - suffix;
  const width = newEnd - start + 1;
  const cells = (oldEnd - start + 1) * width;
  if (cells > maxCharacterCells || !spend(cells)) return;
  const lcs = new Uint16Array(cells);
  const get = (x: number, y: number) => lcs[(x - start) * width + y - start] ?? 0;
  for (let x = oldEnd - 1; x >= start; x--) {
    for (let y = newEnd - 1; y >= start; y--) {
      lcs[(x - start) * width + y - start] = sameAt(x, y)
        ? 1 + get(x + 1, y + 1)
        : Math.max(get(x + 1, y), get(x, y + 1));
    }
  }
  return { start, oldEnd, newEnd, sameAt, get, shared: start + suffix + get(start, start) };
}

function changedRanges(
  left: Line,
  right: Line,
  comparison: NonNullable<ReturnType<typeof compareCharacters>>,
) {
  const { start, oldEnd, newEnd, sameAt, get } = comparison;
  const removed: ChangeRange[] = [];
  const added: ChangeRange[] = [];
  function append(line: Line, ranges: ChangeRange[], start: number, end: number) {
    if (start < end)
      ranges.push({
        from: line.graphemes[start]?.index ?? line.source.length,
        to: line.graphemes[end]?.index ?? line.source.length,
      });
  }
  let x = start;
  let y = start;
  let oldStart = x;
  let newStart = y;
  while (x < oldEnd && y < newEnd) {
    if (sameAt(x, y)) {
      append(left, removed, oldStart, x);
      append(right, added, newStart, y);
      x++;
      y++;
      oldStart = x;
      newStart = y;
    } else if (get(x + 1, y) >= get(x, y + 1)) x++;
    else y++;
  }
  append(left, removed, oldStart, oldEnd);
  append(right, added, newStart, newEnd);
  return { removed, added };
}

export function annotateInlineChanges(parts: DiffPart[], shouldStop: () => boolean) {
  if (typeof Intl.Segmenter !== "function") return;
  let remainingWork = maxWork;
  let remainingOutput = maxOutput;
  const spend = (work: number) => {
    remainingWork -= work;
    return remainingWork >= 0 && !shouldStop();
  };
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (let index = 1; index < parts.length; index++) {
    if (remainingOutput < 3 || remainingWork <= 0 || shouldStop()) return;
    const removed = parts[index - 1];
    const added = parts[index];
    if (!removed?.removed || !added?.added) continue;
    const length = removed.value.length + added.value.length;
    if (length > maxBlockLength) continue;
    if (!spend(length)) return;
    const oldRows = diffPartRows(removed.value);
    const newRows = diffPartRows(added.value);
    if (oldRows.length * newRows.length > maxLinePairs) continue;
    // A pure line-ending change has no inline ranges. Save the budget for actual edits.
    if (oldRows.length === newRows.length && oldRows.every((row, i) => row === newRows[i]))
      continue;
    const before = segmentLines(oldRows, segmenter);
    const after = segmentLines(newRows, segmenter);
    const width = after.length + 1;
    const cells = (before.length + 1) * width;
    if (!spend(cells)) return;
    const totals = new Uint32Array(cells);
    const matches = new Uint16Array(cells);
    // Rows can differ only in their endings; pair their identical content first
    // so a neighboring deletion or insertion does not become a false edit.
    // One exact match outweighs all possible non-exact matches in this block.
    const exactWeight = Math.min(before.length, after.length) * exactSimilarity;
    const weight = (similarity: number) =>
      similarity === exactSimilarity ? exactWeight : similarity;
    // Among alignments with the same number of exact matches, prefer greater similarity.
    // Either side may skip a row, so an insertion does not shift subsequent pairs.
    for (let x = before.length - 1; x >= 0; x--) {
      for (let y = after.length - 1; y >= 0; y--) {
        const cell = x * width + y;
        const left = before[x];
        const right = after[y];
        if (oldRows[x] === newRows[y]) {
          matches[cell] = exactSimilarity;
        } else if (left && right) {
          const comparison = compareCharacters(left, right, spend);
          const longest = Math.max(left.graphemes.length, right.graphemes.length);
          if (comparison && comparison.shared * 2 >= longest) {
            matches[cell] = Math.floor((exactSimilarity * comparison.shared) / longest);
          }
        }
        if (remainingWork <= 0 || shouldStop()) return;
        const score = matches[cell] ?? 0;
        totals[cell] = Math.max(
          totals[cell + 1] ?? 0,
          totals[cell + width] ?? 0,
          score ? weight(score) + (totals[cell + width + 1] ?? 0) : 0,
        );
      }
    }
    const oldChanges: InlineChange[] = [];
    const newChanges: InlineChange[] = [];
    let x = 0;
    let y = 0;
    while (x < before.length && y < after.length) {
      const cell = x * width + y;
      const score = matches[cell] ?? 0;
      const left = before[x];
      const right = after[y];
      if (score && totals[cell] === weight(score) + (totals[cell + width + 1] ?? 0)) {
        if (score === exactSimilarity) {
          x++;
          y++;
          continue;
        }
        if (!left || !right) break;
        const comparison = compareCharacters(left, right, spend);
        if (!comparison) break;
        const ranges = changedRanges(left, right, comparison);
        remainingOutput -= ranges.removed.length + ranges.added.length + 2;
        if (remainingOutput < 0) break;
        oldChanges.push({ line: x++, ranges: ranges.removed });
        newChanges.push({ line: y++, ranges: ranges.added });
      } else if ((totals[cell + width] ?? 0) >= (totals[cell + 1] ?? 0)) x++;
      else y++;
    }
    if (oldChanges.length) {
      removed.inline = oldChanges;
      added.inline = newChanges;
    }
  }
}
