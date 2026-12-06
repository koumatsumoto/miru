export interface DiffPart {
  value: string;
  added?: true;
  removed?: true;
  /** Corresponding entries in the neighboring replacement part are in the same order. */
  inline?: InlineChange[];
}

export interface ChangeRange {
  from: number;
  to: number;
}

export interface InlineChange {
  /** Zero-based line within the part. */
  line: number;
  /** UTF-16 half-open intervals within the line content, excluding its ending. */
  ranges: ChangeRange[];
}

/** Line contents at the zero-based coordinates used by DiffPart.inline. */
export function diffPartRows(value: string): string[] {
  const rows = value.split(/\r?\n/u);
  if (rows.at(-1) === "") rows.pop();
  return rows;
}
