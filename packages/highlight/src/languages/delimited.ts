import type { Language, ScanContext } from "../types.ts";

function scanCsv({ source, emit }: ScanContext) {
  let fieldStart = true;
  let quoted = false;
  for (let at = Number(source[0] === "\uFEFF"); at < source.length; at++) {
    const char = source[at];
    if (quoted) {
      if (char === '"') {
        if (source[at + 1] === '"') at++;
        else quoted = false;
      }
    } else if (char === ",") {
      emit(at, at + 1, "delimiter");
      fieldStart = true;
    } else if (char === "\r" || char === "\n") {
      fieldStart = true;
    } else {
      // A stray quote in an unquoted field is text, not a new field.
      quoted = fieldStart && char === '"';
      fieldStart = false;
    }
  }
}

function scanTsv({ source, emit }: ScanContext) {
  // TSV has literal horizontal tab delimiters, with no quoting convention.
  for (let tab = source.indexOf("\t"); tab >= 0; tab = source.indexOf("\t", tab + 1)) {
    emit(tab, tab + 1, "delimiter");
  }
}

export const csv: Language = { id: "csv", extensions: [".csv"], aliases: [], scan: scanCsv };
export const tsv: Language = { id: "tsv", extensions: [".tsv"], aliases: [], scan: scanTsv };
