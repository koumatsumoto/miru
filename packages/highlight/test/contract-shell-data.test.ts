import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens } from "@koumatsumoto/miru-highlight";
import type { Token, TokenKind } from "@koumatsumoto/miru-highlight";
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
interface Case {
  id: string;
  language: keyof typeof routes;
  pieces: readonly Piece[];
}
const m = (kind: TokenKind, text: string): Mark => [kind, text];

const cases: readonly Case[] = [
  {
    id: "S02",
    language: "shell",
    pieces: [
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
    ],
  },
  {
    id: "S03",
    language: "shell",
    pieces: [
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
    ],
  },
  {
    id: "S04",
    language: "shell",
    pieces: [
      "\ufeff",
      m("comment", "#!/usr/bin/env bash"),
      "\r\n",
      m("property", "KEY"),
      m("operator", "="),
      "#literal echo before\\\r\n#stillLiteral \\#escaped ",
      m("comment", "# outside"),
    ],
  },
  {
    id: "S05",
    language: "shell",
    pieces: [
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
    ],
  },
  {
    id: "S06",
    language: "shell",
    pieces: [": ", m("operator", "&\\\r\n&"), " : ", m("operator", "|\\\n&"), " :"],
  },
  {
    id: "S07",
    language: "shell",
    pieces: [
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
    ],
  },
  {
    id: "S08",
    language: "shell",
    pieces: ["printf ", m("string", "'unfinished $name\r\n# stays quoted 🐈")],
  },
  {
    id: "S08",
    language: "shell",
    pieces: [
      "cat ",
      m("operator", "<<"),
      m("marker", "STOP"),
      "\r\n",
      m("string", "# no closing delimiter\r\njust $raw 🐈"),
    ],
  },
  {
    id: "Q02",
    language: "sql",
    pieces: [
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
    ],
  },
  {
    id: "Q03",
    language: "sql",
    pieces: [
      m("comment", "-- memo\rnot a new line"),
      "\r\n",
      m("keyword", "SELECT"),
      " ",
      m("comment", "/* outer /* first close */"),
      " ",
      m("number", "7"),
      " ",
      m("comment", "/* unfinished"),
    ],
  },
  {
    id: "Q04",
    language: "sql",
    pieces: [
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
    ],
  },
  {
    id: "Q05",
    language: "sql",
    pieces: [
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
    ],
  },
  {
    id: "Q06",
    language: "sql",
    pieces: [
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
    ],
  },
  {
    id: "Q07",
    language: "sql",
    pieces: [
      m("keyword", "SELECT"),
      " payload",
      m("operator", "->>"),
      m("string", "'$.x'"),
      " ",
      m("operator", "||"),
      " label",
      m("operator", "::"),
      "text",
    ],
  },
  {
    id: "Q08",
    language: "sql",
    pieces: [
      "\ufeff",
      m("keyword", "SELECT"),
      " ",
      m("string", "'\ufeff'"),
      m("punctuation", ";"),
      "\r\n\ufeff",
      m("keyword", "SELECT"),
      " S\ufeffelect ",
      m("punctuation", ";"),
    ],
  },
  {
    id: "T02",
    language: "csv",
    pieces: [m("delimiter", ",,"), "α", m("delimiter", ","), "\n", m("delimiter", ",")],
  },
  {
    id: "T03",
    language: "csv",
    pieces: ['\ufeff"先🐈,行\r\n次""行"', m("delimiter", ","), '""'],
  },
  {
    id: "T04",
    language: "csv",
    pieces: [' x"not quoted', m("delimiter", ","), 'y" ', m("delimiter", ","), '"open,\r\nstill,'],
  },
  {
    id: "T05",
    language: "csv",
    pieces: [
      '"x,y"',
      m("delimiter", ","),
      '\r\n\n"y,z"',
      m("delimiter", ","),
      '\r"z,a"',
      m("delimiter", ","),
    ],
  },
  {
    id: "T06",
    language: "tsv",
    pieces: ['\ufeff"🐈', m("delimiter", "\t"), '引用"', m("delimiter", "\t\t"), "文字\\t\r\n"],
  },
  { id: "T07", language: "csv", pieces: ["one;two\tthree"] },
  { id: "T07", language: "tsv", pieces: ["one,two;three"] },
];

for (const { id, language, pieces } of cases) {
  it(id + " exact " + language + " source ranges via filename and fence routes", () => {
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
  });
}

const entryCases = [
  ["S01", "shell", "#!/usr/bin/env bash\nif ready; then :; fi"],
  ["Q01", "sql", "SELECT 7"],
  ["T01", "csv", "a,b"],
  ["T01", "tsv", "a\tb"],
] as const;
for (const [id, language, source] of entryCases) {
  it(id + " does not guess " + language + " from content", () => {
    const [filename, label] = routes[language];
    expect(registry.forFilename(filename)).toBe(registry.forFence(label));
    if (language === "shell") {
      for (const f of ["script.SH", "script.bash"]) expect(registry.forFilename(f)).toBe(shell);
      for (const f of ["sh", "bash", "shell"]) expect(registry.forFence(f)).toBe(shell);
    }
    for (const def of [registry.forFilename("sample.unknown"), registry.forFence("unknown")]) {
      expect(tokenize(registry, def, source, options)).toEqual({
        status: "plain",
        reason: "unknown-language",
      });
    }
  });
}
const budgets = [
  ["S09", shell, 'echo "$a"'],
  ["Q09", sql, "SELECT 7"],
  ["T08", csv, "x,y"],
  ["T08", tsv, "x\ty"],
] as const;
for (const [id, language, source] of budgets) {
  it(
    id + " returns no partial " + language.id + " result when the interval budget is exhausted",
    () => {
      expect(tokenize(registry, language, source, { ...options, maxTokens: 1 })).toEqual({
        status: "plain",
        reason: "limit",
      });
      expect(tokenize(registry, language, "", options)).toEqual({ status: "ok", tokens: [] });
    },
  );
}
