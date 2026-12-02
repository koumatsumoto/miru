// Lowercasing chooses the Greek final form by context. Search folds both forms
// to the same letter without changing the UTF-16 offsets of the lowered text.
export const unifySearchSigma = (lowercase: string): string => lowercase.replaceAll("ς", "σ");
