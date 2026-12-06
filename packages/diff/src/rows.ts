/** Line contents at the zero-based coordinates used by DiffPart.inline. */
export function diffPartRows(value: string): string[] {
  const rows = value.split(/\r?\n/u);
  if (rows.at(-1) === "") rows.pop();
  return rows;
}
