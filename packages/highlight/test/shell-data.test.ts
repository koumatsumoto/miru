import { describe, expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens } from "@koumatsumoto/miru-highlight";
import type { Language, Token, TokenKind } from "@koumatsumoto/miru-highlight";
import { csv, shell, sql, tsv } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([shell, sql, csv, tsv]);
const options = { maxTokens: 512, maxEmbeddedDepth: 1 };
const routes = {
  shell: ["nested/launcher.BASH", "sH"],
  sql: ["nested/report.SQL", "SQL example"],
  csv: ["nested/table.CSV", "CSV"],
  tsv: ["nested/table.TSV", "tsv"],
} as const;
type Mark = readonly [kind: TokenKind, text: string];
type Piece = string | Mark;
const m = (kind: TokenKind, text: string): Mark => [kind, text];

function expectSpans(language: keyof typeof routes, pieces: readonly Piece[]) {
  const expected: Token[] = [];
  let source = "";
  for (const piece of pieces) {
    if (typeof piece === "string") source += piece;
    else {
      const [kind, text] = piece;
      const from = source.length;
      source += text;
      const previous = expected.at(-1);
      if (previous?.to === from && previous.kind === kind) previous.to = source.length;
      else expected.push({ kind, from, to: source.length });
    }
  }
  const [filename, label] = routes[language];
  for (const def of [registry.forFilename(filename), registry.forFence(label)]) {
    expect(def?.id).toBe(language);
    const result = tokenize(registry, def, source, options);
    expect(result).toEqual({ status: "ok", tokens: expected });
    if (result.status !== "ok") throw new Error(result.reason);
    expect(validTokens(source, result.tokens)).toBe(true);
    let start = 0;
    const spans = result.tokens.map(({ from, to }) => {
      const raw = source.slice(start, from) + source.slice(from, to);
      start = to;
      return raw;
    });
    expect(spans.join("") + source.slice(start)).toBe(source);
  }
}

function expectUnknownFormat(language: keyof typeof routes, source: string) {
  const [filename, label] = routes[language];
  const recognized = registry.forFilename(filename);
  expect(recognized?.id).toBe(language);
  expect(recognized).toBe(registry.forFence(label));
  for (const def of [registry.forFilename("sample.unknown"), registry.forFence("unknown")]) {
    expect(tokenize(registry, def, source, options)).toEqual({
      status: "plain",
      reason: "unknown-language",
    });
  }
}

function expectIntervalFallback(language: Language, source: string) {
  expect(tokenize(registry, language, source, { ...options, maxTokens: 1 })).toEqual({
    status: "plain",
    reason: "limit",
  });
  expect(tokenize(registry, language, "", options)).toEqual({ status: "ok", tokens: [] });
}

describe("Bash source", () => {
  it("uses explicit shell file names and fence labels, not a shebang in unknown text", () => {
    for (const name of ["script.SH", "script.bash"]) expect(registry.forFilename(name)).toBe(shell);
    for (const label of ["sh", "bash", "shell"]) expect(registry.forFence(label)).toBe(shell);
    expectUnknownFormat("shell", "#!/usr/bin/env bash\nif ready; then :; fi");
  });

  it("colors reserved words and group punctuation only in command position", () => {
    expectSpans("shell", [
      m("keyword", "if"),
      " ",
      m("keyword", "!"),
      " ",
      m("keyword", "{"),
      " :",
      m("operator", ";"),
      " ",
      m("keyword", "}"),
      m("operator", ";"),
      " ",
      m("keyword", "then"),
      " printf IF if ! ",
      m("string", "'{'"),
      m("operator", ";"),
      " ",
      m("keyword", "fi"),
    ]);
  });

  it("colors each leading assignment but leaves an assignment-shaped argument plain", () => {
    expectSpans("shell", [
      m("property", "MODE"),
      m("operator", "="),
      "fast ",
      m("property", "WAVE"),
      m("operator", "="),
      m("string", '""'),
      " ",
      m("property", "LABEL"),
      m("operator", "+="),
      "with\\ space launcher WAVE=argument ",
      m("comment", "# memo"),
    ]);
  });

  it("colors the shebang and separated comments but not hashes in continued words", () => {
    expectSpans("shell", [
      "\ufeff",
      m("comment", "#!/usr/bin/env bash"),
      "\r\n",
      m("property", "KEY"),
      m("operator", "="),
      "#literal echo before\\\r\n#stillLiteral \\#escaped ",
      m("comment", "# outside"),
    ]);
  });

  it("colors variables in double quotes without parsing command substitutions or literal quotes", () => {
    expectSpans("shell", [
      "printf ",
      m("string", "'$literal'"),
      " ",
      m("string", "$'it\\'s'"),
      " ",
      m("string", '\x60printf "$quiet"\x60'),
      " ",
      m("string", '"🐈 \\" '),
      m("property", "$label"),
      m("string", " "),
      m("property", "${tag#prefix}"),
      m("string", ' $(printf "%s" "$opaque")"'),
    ]);
  });

  it("matches logical operators split by escaped newlines at their original offsets", () => {
    expectSpans("shell", [": ", m("operator", "&\\\r\n&"), " : ", m("operator", "|\\\n&"), " :"]);
  });

  it("reads queued here-documents in order with quoted or continued terminators", () => {
    expectSpans("shell", [
      "cat ",
      m("operator", "<<"),
      m("marker", "'STOP'"),
      " 2",
      m("operator", "<<-"),
      m("marker", "TAB"),
      "\r\n",
      m("string", "print $literal🐈\r\nST\\\r\nOP\r\n"),
      m("marker", "STOP"),
      "\r\n",
      m("string", "\t$stillBody\r\n"),
      m("marker", "\tTA\\\r\nB"),
      "\r\necho ",
      m("property", "$after"),
    ]);
  });

  it("keeps an unfinished single quote as a string through end of file", () => {
    expectSpans("shell", ["printf ", m("string", "'unfinished $name\r\n# stays quoted 🐈")]);
  });

  it("keeps an unfinished here-document opaque through end of file", () => {
    expectSpans("shell", [
      "cat ",
      m("operator", "<<"),
      m("marker", "STOP"),
      "\r\n",
      m("string", "# no closing delimiter\r\njust $raw 🐈"),
    ]);
  });

  it("returns no partial color spans when the interval budget is exhausted", () => {
    expectIntervalFallback(shell, 'echo "$a"');
  });
});

describe("SQLite-oriented SQL source", () => {
  it("uses the SQL file or fence label without guessing from a query", () => {
    expectUnknownFormat("sql", "SELECT 7");
  });

  it("colors case-insensitive keywords and literals without matching inside identifiers", () => {
    expectSpans("sql", [
      m("keyword", "SeLeCT"),
      " ",
      m("literal", "NULL"),
      m("punctuation", ","),
      " x$select",
      m("punctuation", ","),
      " nüll",
      m("punctuation", ","),
      " ",
      m("literal", "trUe"),
      " ",
      m("keyword", "FROM"),
      " item",
      m("punctuation", ";"),
    ]);
  });

  it("ends line comments at LF, and block comments at the first close or end of file", () => {
    expectSpans("sql", [
      m("comment", "-- memo\rnot a new line"),
      "\r\n",
      m("keyword", "SELECT"),
      " ",
      m("comment", "/* outer /* first close */"),
      " ",
      m("number", "7"),
      " ",
      m("comment", "/* unfinished"),
    ]);
  });

  it("distinguishes quoted strings, blob literals and all three forms of quoted identifiers", () => {
    expectSpans("sql", [
      m("keyword", "SELECT"),
      " ",
      m("string", "'it''s'"),
      m("punctuation", ","),
      " ",
      m("property", '"A""B"'),
      m("punctuation", ","),
      " ",
      m("property", "[日本🐈]"),
      m("punctuation", ","),
      " ",
      m("property", "\x60a\x60\x60b\x60"),
      m("punctuation", ","),
      " ",
      m("string", "x'41ff'"),
    ]);
  });

  it("colors whole decimal and hexadecimal numbers without splitting malformed suffixes", () => {
    expectSpans("sql", [
      m("keyword", "SELECT"),
      " ",
      m("number", "0xAB_CD"),
      m("punctuation", ","),
      " ",
      m("number", "10_002.5e-2"),
      m("punctuation", ","),
      " ",
      m("number", ".7"),
      m("punctuation", ","),
      " 10bad",
      m("punctuation", ","),
      " 1_",
      m("punctuation", ";"),
    ]);
  });

  it("colors qualified and indexed bind parameters without mistaking an index for a comment", () => {
    expectSpans("sql", [
      m("keyword", "SELECT"),
      " ",
      m("property", "@::値(index--note)"),
      m("punctuation", ","),
      " ",
      m("property", ":plan::key()"),
      m("punctuation", ","),
      " ",
      m("property", "$🐈"),
      m("punctuation", ","),
      " ",
      m("property", "?09"),
      m("punctuation", ","),
      " ",
      m("property", "?"),
      " ",
      m("keyword", "FROM"),
      " records",
      m("punctuation", ";"),
    ]);
  });

  it("keeps compound operators intact, including JSON extraction and cast-like text", () => {
    expectSpans("sql", [
      m("keyword", "SELECT"),
      " payload",
      m("operator", "->>"),
      m("string", "'$.x'"),
      " ",
      m("operator", "||"),
      " label",
      m("operator", "::"),
      "text",
    ]);
  });

  it("preserves BOMs while skipping those at a token boundary", () => {
    expectSpans("sql", [
      "\ufeff",
      m("keyword", "SELECT"),
      " ",
      m("string", "'\ufeff'"),
      m("punctuation", ";"),
      "\r\n\ufeff",
      m("keyword", "SELECT"),
      " S\ufeffelect ",
      m("punctuation", ";"),
    ]);
  });

  it("returns no partial color spans when the interval budget is exhausted", () => {
    expectIntervalFallback(sql, "SELECT 7");
  });
});

describe("CSV source", () => {
  it("uses the CSV file or fence label without guessing from a comma", () => {
    expectUnknownFormat("csv", "a,b");
  });

  it("marks consecutive delimiters including leading, trailing and empty fields", () => {
    expectSpans("csv", [m("delimiter", ",,"), "α", m("delimiter", ","), "\n", m("delimiter", ",")]);
  });

  it("ignores commas in a BOM-prefixed quoted field across CRLF and doubled quotes", () => {
    expectSpans("csv", ['\ufeff"先🐈,行\r\n次""行"', m("delimiter", ","), '""']);
  });

  it("treats a quote inside plain text as literal and does not split an unfinished quoted field", () => {
    expectSpans("csv", [
      ' x"not quoted',
      m("delimiter", ","),
      'y" ',
      m("delimiter", ","),
      '"open,\r\nstill,',
    ]);
  });

  it("finds the next field after CRLF, LF and CR without normalizing the source", () => {
    expectSpans("csv", [
      '"x,y"',
      m("delimiter", ","),
      '\r\n\n"y,z"',
      m("delimiter", ","),
      '\r"z,a"',
      m("delimiter", ","),
    ]);
  });

  it("does not infer tab or semicolon delimiters", () => {
    expectSpans("csv", ["one;two\tthree"]);
  });

  it("returns no partial color spans when the interval budget is exhausted", () => {
    expectIntervalFallback(csv, "x,y");
  });
});

describe("TSV source", () => {
  it("uses the TSV file or fence label without guessing from a tab", () => {
    expectUnknownFormat("tsv", "a\tb");
  });

  it("marks every actual tab, even within quotes, but not a backslash followed by t", () => {
    expectSpans("tsv", [
      '\ufeff"🐈',
      m("delimiter", "\t"),
      '引用"',
      m("delimiter", "\t\t"),
      "文字\\t\r\n",
    ]);
  });

  it("does not infer comma or semicolon delimiters", () => {
    expectSpans("tsv", ["one,two;three"]);
  });

  it("returns no partial color spans when the interval budget is exhausted", () => {
    expectIntervalFallback(tsv, "x\ty");
  });
});
