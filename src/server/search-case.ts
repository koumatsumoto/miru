// Use the same locale-neutral case matching for names, trees, and file contents.
// Greek sigma folding does not change the UTF-16 offsets of the lowered text.
export const foldSearchText = (value: string): string => value.toLowerCase().replaceAll("ς", "σ");
