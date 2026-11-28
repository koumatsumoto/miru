import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
  type Language,
  type TokenKind,
} from "@koumatsumoto/miru-highlight";
import {
  dotenv,
  gitignore,
  gitattributes,
  json,
  jsonc,
  toml,
  yaml,
} from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([json, jsonc, yaml, toml, gitignore, gitattributes, dotenv]);
const options = { maxTokens: 2_000, maxEmbeddedDepth: 0 };
const crlf = (...lines: string[]) => lines.join("\r\n");

it.each([
  ["C:\\view\\Board.WEBMANIFEST", "JSON row", json],
  ["settings/PIPE.JSON", "json", json],
  ["settings/options.JSONC", "JSONC metadata", jsonc],
  ["config/function.YmL", "YML linenos", yaml],
  ["config/function.yaml", "yaml", yaml],
  ["config/scripts.toml", "TOML", toml],
  ["folder/UV.LOCK", "toml", toml],
  ["folder/.GITIGNORE", "gitignore help", gitignore],
  ["folder/.GITATTRIBUTES", "gitattributes", gitattributes],
  [".env", "dotenv", dotenv],
  ["D:\\config\\.ENV.sample.TOML", "EnV private", dotenv],
  ["folder/.dev.vars.example", "env", dotenv],
] as const)("C01: %s and fence %s select the same language", (filename, info, expected) => {
  expect(registry.forFilename(filename)).toBe(expected);
  expect(registry.forFence(info)).toBe(expected);
});

it("C01: malformed or unrelated filenames and fence labels stay unknown", () => {
  for (const name of [".env..toml", ".env.", ".gitignore.sample", "env.sample", "data.json.save"])
    expect(registry.forFilename(name)).toBeUndefined();
  for (const info of ["", ".env", ".yaml", "unknown json"])
    expect(registry.forFence(info)).toBeUndefined();
});

it("C02: ranges use original UTF-16 units and retain BOM, CRLF, tabs and gaps", () => {
  const source = "\uFEFF" + crlf("{", '\t"🐋":"一\\n二"', "}", "");
  const r = tokenize(registry, json, source, options);
  if (r.status !== "ok") throw new Error(r.reason);
  expect(validTokens(source, r.tokens)).toBe(true);
  const key = '"🐋"';
  const from = source.indexOf(key);
  expect(r.tokens).toContainEqual({ from, to: from + key.length, kind: "property" });
  expect(source.slice(0, r.tokens[0].from)).toBe("\uFEFF");
  expect(source.slice(r.tokens.at(-1)?.to)).toBe("\r\n");
  let cursor = 0;
  const rebuilt = r.tokens.map(({ from, to }) => {
    const next = source.slice(cursor, from) + source.slice(from, to);
    cursor = to;
    return next;
  });
  expect(rebuilt.join("") + source.slice(cursor)).toBe(source);
});

type Case = {
  id: string;
  language: Language;
  source: string;
  expected: Partial<Record<TokenKind, string[]>>;
};

const comments = crlf(
  '{"report": "a // b", /* "fake": null */',
  '  "ready": true, // exported',
  '  "last": 4,}',
);

const cases: Case[] = [
  {
    id: "C03: JSON property, raw escapes and numeric spelling",
    language: json,
    source: String.raw`{"date":"\uD83D\uDC2C","date":[-0,7.4e+309,false,null]}`,
    expected: {
      property: ['"date"', '"date"'],
      string: [String.raw`"\uD83D\uDC2C"`],
      number: ["-0", "7.4e+309"],
      literal: ["false", "null"],
      punctuation: ["{", ":", ",", ":[", ",", ",", ",", "]}"],
    },
  },
  {
    id: "C04: JSON does not color unsupported comments or their decoys",
    language: json,
    source: comments,
    expected: {
      property: ['"report"', '"ready"', '"last"'],
      string: ['"a // b"'],
      literal: ["true"],
      comment: [],
    },
  },
  {
    id: "C04: JSONC colors separated comments without changing string or key contexts",
    language: jsonc,
    source: comments,
    expected: {
      property: ['"report"', '"ready"', '"last"'],
      string: ['"a // b"'],
      literal: ["true"],
      comment: ['/* "fake": null */', "// exported"],
    },
  },
  {
    id: "C05: YAML core scalar boundaries, not conversion",
    language: yaml,
    source: crlf(
      "data: [true, Null, 0x2f, .5, on, 1_000]",
      "tagged: !!str 42",
      "url: https://sample.test/catalog#part",
    ),
    expected: {
      literal: ["true", "Null"],
      number: ["0x2f", ".5"],
      string: ["on", "1_000", "42", "https://sample.test/catalog#part"],
      tag: ["!!str"],
    },
  },
  {
    id: "C06: YAML explicit and flow omitted-value keys, beside arrays and plain values",
    language: yaml,
    source: crlf("? 2", "  reviews", ": queued", "flow: {draft, done: false, list: [null, 4], 5}"),
    expected: {
      property: ["2\r\n  reviews", "flow", "draft", "done", "list", "5"],
      string: ["queued"],
      number: ["4"],
      literal: ["false", "null"],
    },
  },
  {
    id: "C07: YAML raw block content, structural labels and only real comments",
    language: yaml,
    source: crlf(
      "%YAML 1.2 # marker",
      "---",
      "details: &note |- # actual",
      "  # literal 🐋",
      '  "not a node"',
      "view: *note",
      "raw: first#part # tail",
      'quoted: "# safe" # quote',
    ),
    expected: {
      keyword: ["%YAML"],
      marker: ["---", "|-"],
      attribute: ["&note", "*note"],
      string: ["# literal 🐋", '"not a node"', "first#part", '"# safe"'],
      comment: ["# marker", "# actual", "# tail", "# quote"],
    },
  },
  {
    id: "C08: TOML context of array-table, multiline inline table and time lexemes",
    language: toml,
    source: crlf(
      '[[archive."名.plate"]]',
      "metadata = {",
      '  "開始" = 08:05,',
      "  keep = true, # schedule",
      "}",
      "offset = 2026-11-28 17:05:22.4-05:00",
      'run."depth.node" = 0o77',
      'raw = "\\e\\x41# value"',
    ),
    expected: {
      property: [
        "archive",
        '"名.plate"',
        "metadata",
        '"開始"',
        "keep",
        "offset",
        "run",
        '"depth.node"',
        "raw",
      ],
      literal: ["08:05", "true", "2026-11-28 17:05:22.4-05:00"],
      number: ["0o77"],
      string: ['"\\e\\x41# value"'],
      comment: ["# schedule"],
    },
  },
  {
    id: "C09: Git ignore keeps escaped markers and separates literal whitespace",
    language: gitignore,
    source: crlf(
      "\uFEFF# note",
      "/build/**/",
      "!/build/reuse/",
      "\\#檔案  ",
      "\\!名",
      " # real name",
      "end\\  ",
    ),
    expected: {
      comment: ["# note"],
      punctuation: ["/", "/", "/", "/"],
      operator: ["!"],
      string: ["build/**", "build/reuse", "\\#檔案", "\\!名", " # real name", "end\\ "],
    },
  },
  {
    id: "C10: Git attributes quoted macros, bracket patterns and four attribute states",
    language: gitattributes,
    source: crlf(
      '"[attr]artifact" text -diff !merge eol=lf',
      "[attr] eol=crlf",
      "\\!visible export-ignore",
      "!private text",
      '"working copy" -text',
    ),
    expected: {
      keyword: ['"[attr]artifact"'],
      attribute: ["text", "diff", "merge", "eol", "eol", "export-ignore", "text"],
      operator: ["-", "!", "=", "=", "-"],
      string: ["lf", "[attr]", "crlf", "\\!visible", '"working copy"'],
    },
  },
  {
    id: "C11: dotenv names, values, export and literal expansion-like spelling",
    language: dotenv,
    source: crlf(
      "  export ACTIVE = 01 # left",
      "_EMPTY=",
      "ENTRY=${OTHER}# no expansion",
      "9BAD=3",
      'ONLY="quoted#🦀"',
    ),
    expected: {
      keyword: ["export"],
      property: ["ACTIVE", "_EMPTY", "ENTRY", "ONLY"],
      operator: ["=", "=", "=", "="],
      string: ["01", "${OTHER}", '"quoted#🦀"'],
      comment: ["# left", "# no expansion"],
    },
  },
  {
    id: "C12: dotenv raw quoted physical lines and conservative unfinished value",
    language: dotenv,
    source: crlf(
      "BEFORE='a # line",
      "DECOY_ONE=06'",
      'QUOTED="🪸 # one',
      'DECOY_TWO=9"',
      "CMD=`value # three",
      "DECOY_THREE=6` # end",
      "AFTER=`unfinished",
      "NOT_REAL=synthetic#still quoted",
    ),
    expected: {
      property: ["BEFORE", "QUOTED", "CMD", "AFTER"],
      string: [
        "'a # line\r\nDECOY_ONE=06'",
        '"🪸 # one\r\nDECOY_TWO=9"',
        "`value # three\r\nDECOY_THREE=6`",
        "`unfinished\r\nNOT_REAL=synthetic#still quoted",
      ],
      comment: ["# end"],
    },
  },
];

it.each(cases)("$id", ({ language, source, expected }) => {
  const r = tokenize(registry, language, source, options);
  if (r.status !== "ok") throw new Error(r.reason);
  expect(validTokens(source, r.tokens)).toBe(true);
  let from = 0;
  const parts: string[] = [];
  const spans = new Map<TokenKind, string[]>();
  for (const token of r.tokens) {
    const text = source.slice(token.from, token.to);
    parts.push(source.slice(from, token.from), text);
    from = token.to;
    const values = spans.get(token.kind) ?? [];
    values.push(text);
    spans.set(token.kind, values);
  }
  expect(parts.join("") + source.slice(from)).toBe(source);
  for (const [kind, values] of Object.entries(expected))
    expect(spans.get(kind as TokenKind) ?? [], kind).toEqual(values);
});

it("C13: unknown language and exact interval budget never expose a partial result", () => {
  const source = crlf("weekday: true", "# note", "blank: [3, 4]", "");
  const initial = tokenize(registry, yaml, source, options);
  if (initial.status !== "ok") throw new Error(initial.reason);
  const used = displayIntervals(source, initial.tokens);
  expect(used).toBeGreaterThan(initial.tokens.length);
  expect(tokenize(registry, yaml, source, { ...options, maxTokens: used })).toEqual(initial);
  expect(tokenize(registry, yaml, source, { ...options, maxTokens: used - 1 })).toEqual({
    status: "plain",
    reason: "limit",
  });
  expect(tokenize(registry, undefined, source, options)).toEqual({
    status: "plain",
    reason: "unknown-language",
  });
});
