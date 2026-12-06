import { describe, expect, it } from "vite-plus/test";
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

function expectTokens(
  language: Language,
  source: string,
  expected: Partial<Record<TokenKind, string[]>>,
) {
  const r = tokenize(registry, language, source, options);
  if (r.status !== "ok") throw new Error(r.reason);
  expect(validTokens(source, r.tokens)).toBe(true);
  const spans = new Map<TokenKind, string[]>();
  for (const token of r.tokens) {
    const text = source.slice(token.from, token.to);
    const values = spans.get(token.kind) ?? [];
    values.push(text);
    spans.set(token.kind, values);
  }
  for (const [kind, values] of Object.entries(expected))
    expect(spans.get(kind as TokenKind) ?? [], kind).toEqual(values);
  return r.tokens;
}

describe("configuration language routing", () => {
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
  ] as const)("selects the expected language for %s and fence %s", (filename, info, expected) => {
    expect(registry.forFilename(filename)).toBe(expected);
    expect(registry.forFence(info)).toBe(expected);
  });

  it("leaves malformed or unrelated filenames and fence labels unknown", () => {
    for (const name of [".env..toml", ".env.", ".gitignore.sample", "env.sample", "data.json.save"])
      expect(registry.forFilename(name)).toBeUndefined();
    for (const info of ["", ".env", ".yaml", "unknown json"])
      expect(registry.forFence(info)).toBeUndefined();
  });
});

describe("configuration source intervals", () => {
  it("uses original UTF-16 offsets without losing the BOM, CRLF, tabs, or uncolored text", () => {
    const source = "\uFEFF" + crlf("{", '\t"🐋":"一\\n二"', "}", "");
    const r = tokenize(registry, json, source, options);
    if (r.status !== "ok") throw new Error(r.reason);
    expect(validTokens(source, r.tokens)).toBe(true);
    const key = '"🐋"';
    const from = source.indexOf(key);
    expect(r.tokens).toContainEqual({ from, to: from + key.length, kind: "property" });
    expect(r.tokens[0]).toMatchObject({ from: "\uFEFF".length });
    expect(source.slice(r.tokens.at(-1)?.to)).toBe("\r\n");
    let cursor = 0;
    const rebuilt = r.tokens.map(({ from, to }) => {
      const next = source.slice(cursor, from) + source.slice(from, to);
      cursor = to;
      return next;
    });
    expect(rebuilt.join("") + source.slice(cursor)).toBe(source);
  });

  it("returns plain source for an unknown language or an insufficient display-interval budget", () => {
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
});

describe("JSON and JSONC", () => {
  const blockComment = '/* "fake": null */';
  const lineComment = "// exported";
  const scalarComment = "/* before a value */";
  const arrayComment = "/* comment */";
  const comments = crlf(
    '{"report": "a // b", ' + blockComment,
    '  "ready": true, ' + lineComment,
    `  "last": ${scalarComment}4, "amounts": [${arrayComment}-3.1e+2],}`,
  );

  it("classifies repeated object keys, raw Unicode escapes, and numbers without conversion", () => {
    const source = String.raw`{"date":["date"],"date":["\uD83D\uDC2C",-0,7.4e+309,false,null]}`;
    const tokens = expectTokens(json, source, {
      property: ['"date"', '"date"'],
      string: ['"date"', String.raw`"\uD83D\uDC2C"`],
      number: ["-0", "7.4e+309"],
      literal: ["false", "null"],
      punctuation: ["{", ":[", "],", ":[", ",", ",", ",", ",", "]}"],
    });
    expect(tokens.filter(({ from, to }) => source.slice(from, to) === '"date"')).toEqual([
      { from: 1, to: 7, kind: "property" },
      { from: 9, to: 15, kind: "string" },
      { from: 17, to: 23, kind: "property" },
    ]);
  });

  it("leaves comments and their apparent keys and values uncolored in JSON", () => {
    const tokens = expectTokens(json, comments, {
      property: ['"report"', '"ready"', '"last"', '"amounts"'],
      number: ["4", "-3.1e+2"],
      string: ['"a // b"'],
      literal: ["true"],
      comment: [],
    });
    for (const comment of [blockComment, lineComment, scalarComment, arrayComment]) {
      const from = comments.indexOf(comment);
      const to = from + comment.length;
      expect(from, comment).toBeGreaterThanOrEqual(0);
      expect(
        tokens.find((token) => token.from < to && from < token.to),
        comment,
      ).toBeUndefined();
    }
  });

  it.each(["\u2028", "\u2029"])(
    "keeps a Unicode separator inside a JSON string or JSONC comment until its own boundary",
    (separator) => {
      const key = `"目${separator}次"`;
      const value = `"猫🐈${separator}// text"`;
      const member = `${key}: ${value}`;
      for (const language of [json, jsonc]) {
        expectTokens(language, `{ ${member} }`, { property: [key], string: [value], comment: [] });
      }

      const comment = `// note${separator}"not a key": false`;
      expectTokens(jsonc, crlf("{", comment, member, "}"), {
        property: [key],
        string: [value],
        comment: [comment],
        literal: [],
      });
    },
  );

  it("keeps JSONC comments separate from strings and object keys", () => {
    expectTokens(jsonc, comments, {
      property: ['"report"', '"ready"', '"last"', '"amounts"'],
      number: ["4", "-3.1e+2"],
      string: ['"a // b"'],
      literal: ["true"],
      comment: [blockComment, lineComment, scalarComment, arrayComment],
    });
  });
});

describe("YAML", () => {
  it("distinguishes core literals and numbers from tagged strings and plain text", () => {
    expectTokens(
      yaml,
      crlf(
        "data: [true, Null, 0x2f, .5, on, 1_000]",
        "tagged: !!str 42",
        "url: https://sample.test/catalog#part",
      ),
      {
        literal: ["true", "Null"],
        number: ["0x2f", ".5"],
        string: ["on", "1_000", "42", "https://sample.test/catalog#part"],
        tag: ["!!str"],
      },
    );
  });

  it("colors explicit and omitted-value mapping keys without taking array values as keys", () => {
    expectTokens(
      yaml,
      crlf("? 2", "  reviews", ": queued", "flow: {draft, done: false, list: [null, 4], 5}"),
      {
        property: ["2\r\n  reviews", "flow", "draft", "done", "list", "5"],
        string: ["queued"],
        number: ["4"],
        literal: ["false", "null"],
      },
    );
  });

  it("distinguishes block scalar content from directives, anchors, and trailing comments", () => {
    expectTokens(
      yaml,
      crlf(
        "%YAML 1.2 # marker",
        "---",
        "details: &note |- # actual",
        "  # literal 🐋",
        '  "not a node"',
        "view: *note",
        "raw: first#part # tail",
        'quoted: "# safe" # quote',
      ),
      {
        keyword: ["%YAML"],
        marker: ["---", "|-"],
        attribute: ["&note", "*note"],
        string: ["# literal 🐋", '"not a node"', "first#part", '"# safe"'],
        comment: ["# marker", "# actual", "# tail", "# quote"],
      },
    );
  });
});

it("TOML distinguishes table and assignment keys, time values, strings, and comments", () => {
  expectTokens(
    toml,
    crlf(
      '[[archive."名.plate"]]',
      "metadata = {",
      '  "開始" = 08:05,',
      "  keep = true, # schedule",
      "}",
      "offset = 2026-11-28 17:05:22.4-05:00",
      'run."depth.node" = 0o77',
      'raw = "\\e\\x41# value"',
    ),
    {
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
  );
});

describe("Git ignore and attributes", () => {
  it("recognizes ignore negation and separators without stripping escaped whitespace", () => {
    expectTokens(
      gitignore,
      crlf(
        "\uFEFF# note",
        "/build/**/",
        "!/build/reuse/",
        "\\#檔案  ",
        "\\!名",
        " # real name",
        "end\\  ",
      ),
      {
        comment: ["# note"],
        punctuation: ["/", "/", "/", "/"],
        operator: ["!"],
        string: ["build/**", "build/reuse", "\\#檔案", "\\!名", " # real name", "end\\ "],
      },
    );
  });

  it("distinguishes quoted attribute macros, bracket patterns, and attribute states", () => {
    expectTokens(
      gitattributes,
      crlf(
        '"[attr]artifact" text -diff !merge eol=lf',
        "[attr] eol=crlf",
        "\\!visible export-ignore",
        "!private text",
        '"working copy" -text',
      ),
      {
        keyword: ['"[attr]artifact"'],
        attribute: ["text", "diff", "merge", "eol", "eol", "export-ignore", "text"],
        operator: ["-", "!", "=", "=", "-"],
        string: ["lf", "[attr]", "crlf", "\\!visible", '"working copy"'],
      },
    );
  });
});

describe("dotenv", () => {
  it("distinguishes export, variable names, and literal values without expanding references", () => {
    expectTokens(
      dotenv,
      crlf(
        "  export ACTIVE = 01 # left",
        "_EMPTY=",
        "ENTRY=${OTHER}# no expansion",
        "9BAD=3",
        'ONLY="quoted#🦀"',
      ),
      {
        keyword: ["export"],
        property: ["ACTIVE", "_EMPTY", "ENTRY", "ONLY"],
        operator: ["=", "=", "=", "="],
        string: ["01", "${OTHER}", '"quoted#🦀"'],
        comment: ["# left", "# no expansion"],
      },
    );
  });

  it("keeps multiline quoted values intact, including an unfinished backtick value", () => {
    expectTokens(
      dotenv,
      crlf(
        "BEFORE='a # line",
        "DECOY_ONE=06'",
        'QUOTED="🪸 # one',
        'DECOY_TWO=9"',
        "CMD=`value # three",
        "DECOY_THREE=6` # end",
        "AFTER=`unfinished",
        "NOT_REAL=synthetic#still quoted",
      ),
      {
        property: ["BEFORE", "QUOTED", "CMD", "AFTER"],
        string: [
          "'a # line\r\nDECOY_ONE=06'",
          '"🪸 # one\r\nDECOY_TWO=9"',
          "`value # three\r\nDECOY_THREE=6`",
          "`unfinished\r\nNOT_REAL=synthetic#still quoted",
        ],
        comment: ["# end"],
      },
    );
  });
});
