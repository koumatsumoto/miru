import type { Entry } from "./viewer-api.js";

// Different filesystem names can collate equally. In that case, order the original
// UTF-16 strings so a delayed Git entry takes the same position as a full listing.
export function compareTreeNames(a: string, b: string): number {
  return a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function compareTreeEntries(
  a: Pick<Entry, "directory" | "name">,
  b: Pick<Entry, "directory" | "name">,
): number {
  return Number(b.directory) - Number(a.directory) || compareTreeNames(a.name, b.name);
}
