import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens, type Language } from "@koumatsumoto/miru-highlight";
import { dotenv } from "../src/languages/dotenv.ts";
import { gitattributes, gitignore } from "../src/languages/git-patterns.ts";
import { toml } from "../src/languages/toml.ts";

const registry = createRegistry([dotenv, gitattributes, gitignore, toml]);
const options = { maxTokens: 12_000, maxEmbeddedDepth: 1 };

function ranges(language: Language, source: string) {
  const definition = registry.forFence(language.id + " linenums");
  expect(definition).toBe(language);
  const result = tokenize(registry, definition, source, options);
  if (result.status !== "ok") throw new Error(language.id + ": " + result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens.map(({ kind, from, to }) => [kind, source.slice(from, to)]);
}

it("reads Git ignore markers only in their pattern positions and preserves escaped whitespace", () => {
  const source = [
    "\uFEFF# メモ 🐈",
    "!/logs/",
    "\\#literal😀",
    "\\!literal",
    "  #not-a-comment",
    "file  ",
    "file\\  ",
    String.raw`static\\ `,
    "path/inline#literal",
    "   ",
    "!/last",
  ].join("\r\n");
  expect(ranges(gitignore, source)).toEqual([
    ["comment", "# メモ 🐈"],
    ["operator", "!"],
    ["punctuation", "/"],
    ["string", "logs"],
    ["punctuation", "/"],
    ["string", "\\#literal😀"],
    ["string", "\\!literal"],
    ["string", "  #not-a-comment"],
    ["string", "file"],
    ["string", "file\\ "],
    ["string", String.raw`static\\`],
    ["string", "path/inline#literal"],
    ["operator", "!"],
    ["punctuation", "/"],
    ["string", "last"],
  ]);
});

it("separates attribute patterns, macros, set/unset/reset/value, and an invalid negative pattern", () => {
  const quoted = String.raw`"path \"猫🐈.txt"`;
  const source = [
    "  # heading",
    quoted + " text -diff !merge eol=lf",
    "!unused.txt text",
    '"!also unused.txt" text',
    String.raw`"\\!valid path.txt" text`,
    "\\!literal.txt binary",
    "[attr]portable eol=lf",
    "sample/** review= #outside",
    '  "unfinished pattern',
  ].join("\r\n");
  expect(ranges(gitattributes, source)).toEqual([
    ["comment", "# heading"],
    ["string", quoted],
    ["attribute", "text"],
    ["operator", "-"],
    ["attribute", "diff"],
    ["operator", "!"],
    ["attribute", "merge"],
    ["attribute", "eol"],
    ["operator", "="],
    ["string", "lf"],
    ["string", String.raw`"\\!valid path.txt"`],
    ["attribute", "text"],
    ["string", "\\!literal.txt"],
    ["attribute", "binary"],
    ["keyword", "[attr]portable"],
    ["attribute", "eol"],
    ["operator", "="],
    ["string", "lf"],
    ["string", "sample/**"],
    ["attribute", "review"],
    ["operator", "="],
    ["string", '"unfinished pattern'],
  ]);
});

it("colors dotenv assignments as raw text, even when a quoted value spans lines", () => {
  const source = [
    '\uFEFF \texport DEMO = "猫🐈#=a" # memo',
    "TEXT = ${OTHER}=true",
    "FLAG=12",
    "VAR = '' # empty",
    "MULTI='start",
    "fake=not # a comment",
    "end'",
    "_NEXT= key#note",
    "export = literal",
  ].join("\r\n");
  const tokens = ranges(dotenv, source);
  expect(tokens.filter(([kind]) => kind === "property").map(([, raw]) => raw)).toEqual([
    "DEMO",
    "TEXT",
    "FLAG",
    "VAR",
    "MULTI",
    "_NEXT",
    "export",
  ]);
  expect(tokens.filter(([kind]) => kind === "string").map(([, raw]) => raw)).toEqual([
    '"猫🐈#=a"',
    "${OTHER}=true",
    "12",
    "''",
    "'start\r\nfake=not # a comment\r\nend'",
    "key",
    "literal",
  ]);
  expect(tokens.filter(([kind]) => kind === "comment").map(([, raw]) => raw)).toEqual([
    "# memo",
    "# empty",
    "#note",
  ]);
  expect(tokens.filter(([kind]) => kind === "keyword")).toEqual([["keyword", "export"]]);
});

it("does not promote incomplete multiline dotenv content into later assignments", () => {
  const source = '9INVALID=value\r\nGOOD="unclosed🐈\r\nNOT_A_KEY=fixture#inside';
  expect(ranges(dotenv, source)).toEqual([
    ["property", "GOOD"],
    ["operator", "="],
    ["string", '"unclosed🐈\r\nNOT_A_KEY=fixture#inside'],
  ]);
});

it("highlights representative pyproject and uv shapes, not dates or types inside strings", () => {
  const source = [
    '\uFEFF[project."tool.name"] # section',
    '2026 = "🐈 # string"',
    "date = 1979-05-27",
    "when = 1979-05-27 07:32:00.125Z",
    "local = 12:32:00.1",
    "timestamp = 1979-05-27T07:32:00-08:00",
    "enabled = true",
    "[[package]]",
    'version = "1.0.0"',
    "items = [",
    '  { url = "https://example.test/#demo", size = 1_024, flag = false },',
    '  { key."nested" = [0x2A, 0o42, 0b1001, 1e-6, +inf, -nan] },',
    "]",
  ].join("\r\n");
  const tokens = ranges(toml, source);
  const texts = (selected: string) =>
    tokens.filter(([kind]) => kind === selected).map(([, raw]) => raw);
  expect(texts("property")).toEqual([
    "project",
    '"tool.name"',
    "2026",
    "date",
    "when",
    "local",
    "timestamp",
    "enabled",
    "package",
    "version",
    "items",
    "url",
    "size",
    "flag",
    "key",
    '"nested"',
  ]);
  expect(texts("number")).toEqual(["1_024", "0x2A", "0o42", "0b1001", "1e-6", "+inf", "-nan"]);
  expect(texts("literal")).toEqual([
    "1979-05-27",
    "1979-05-27 07:32:00.125Z",
    "12:32:00.1",
    "1979-05-27T07:32:00-08:00",
    "true",
    "false",
  ]);
  expect(texts("comment")).toEqual(["# section"]);
  expect(texts("string")).toEqual(['"🐈 # string"', '"1.0.0"', '"https://example.test/#demo"']);
});

it("keeps TOML multiline and single-line strings separate with their original spelling", () => {
  const basic = '"""the first 🐈\r\n[[not_a_table]]\r\n# literal\r\nlast"""""';
  const literal = "'''file\\name\r\n# literal'''";
  const short = '"truncated\\';
  const source = ["basic = " + basic, "path = " + literal, "short = " + short, "next = 42"].join(
    "\r\n",
  );
  const tokens = ranges(toml, source);
  expect(tokens.filter(([kind]) => kind === "string")).toEqual([
    ["string", basic],
    ["string", literal],
    ["string", short],
  ]);
  expect(tokens.filter(([kind]) => kind === "property").map(([, raw]) => raw)).toEqual([
    "basic",
    "path",
    "short",
    "next",
  ]);
  expect(tokens).toContainEqual(["number", "42"]);
  expect(tokens.filter(([kind]) => kind === "comment")).toEqual([]);
});

it.each([gitignore, gitattributes, dotenv, toml])(
  "preserves $id raw Unicode and respects interval budget on larger input",
  (language) => {
    const prefix =
      language === gitattributes
        ? "*.txt -diff eol=lf"
        : language === gitignore
          ? "!/🐈/"
          : language === dotenv
            ? 'DEMO="🐈#"'
            : 'demo = "🐈#"';
    const source = (prefix + "\r\n# " + "読む🐈".repeat(45) + "\r\n").repeat(120);
    expect(ranges(language, source).length).toBeGreaterThan(200);
    expect(tokenize(registry, language, source, { ...options, maxTokens: 5 })).toEqual({
      status: "plain",
      reason: "limit",
    });
  },
);

it("keeps backtick-quoted dotenv text opaque across CRLF, including apparent assignments", () => {
  const value = "`batch # journal\r\nALSO_TEXT=🐈\r\n`";
  const source = "export NOTE=" + value + " # end\r\nACTUAL=2";
  expect(ranges(dotenv, source)).toEqual([
    ["keyword", "export"],
    ["property", "NOTE"],
    ["operator", "="],
    ["string", value],
    ["comment", "# end"],
    ["property", "ACTUAL"],
    ["operator", "="],
    ["string", "2"],
  ]);
});

it("recognizes TOML minute-precision local times and date-times but not fractional minutes", () => {
  const source = [
    "local = 09:25",
    "start = 2026-11-28T09:25",
    "close = 2026-11-28 16:05-05:00",
    "utc = 2026-11-28t15:20z",
    "partial = 09:25.5",
    "zone_only = 09:25Z",
  ].join("\r\n");
  expect(ranges(toml, source).filter(([kind]) => kind === "literal")).toEqual([
    ["literal", "09:25"],
    ["literal", "2026-11-28T09:25"],
    ["literal", "2026-11-28 16:05-05:00"],
    ["literal", "2026-11-28t15:20z"],
  ]);
});

it("colors a quoted attribute macro but leaves a bare [attr] wildcard pattern a string", () => {
  const tokens = ranges(
    gitattributes,
    ['"[attr]draft" text', "*.note draft", "[attr] eol=lf", '"[attr]" -diff'].join("\r\n"),
  );
  expect(tokens.filter(([kind]) => kind === "keyword")).toEqual([["keyword", '"[attr]draft"']]);
  expect(tokens.filter(([kind]) => kind === "string")).toEqual([
    ["string", "*.note"],
    ["string", "[attr]"],
    ["string", "lf"],
    ["string", '"[attr]"'],
  ]);
});

it("keeps an embedded carriage return in the same Git ignore pattern or comment", () => {
  const source = "\ufeff# note\r!not-a-rule\r\npart\rname\nlast/\r";
  expect(ranges(gitignore, source)).toEqual([
    ["comment", "# note\r!not-a-rule"],
    ["string", "part\rname"],
    ["string", "last"],
    ["punctuation", "/"],
  ]);
});

it("treats a carriage return inside an attributes rule as field whitespace, not a new pattern", () => {
  const source = "# note\rnot-a-rule text\r\n*.txt\rtext\reol=lf\n*.md -diff\r";
  expect(ranges(gitattributes, source)).toEqual([
    ["comment", "# note\rnot-a-rule text"],
    ["string", "*.txt"],
    ["attribute", "text"],
    ["attribute", "eol"],
    ["operator", "="],
    ["string", "lf"],
    ["string", "*.md"],
    ["operator", "-"],
    ["attribute", "diff"],
  ]);
});

it("resumes TOML inline-table keys after a nested table and array of dates and times", () => {
  const date = "1979-05-27 07:32:00.125-08:00";
  const clock = "07:32:00.00001";
  const slope = "+1_2.3_4e-5_6";
  const label = "'1979-05-27 # 表示🐈'";
  const source = [
    "thresholds = [",
    `  { target."評価🐈" = { at = ${date}, slope = ${slope} }, clocks = [${clock}], label = ${label} },`,
    "]",
    '[seen."機能𐐨"]',
    "value = 1979-05-27",
  ].join("\r\n");
  const tokens = ranges(toml, source);
  const of = (selected: string) =>
    tokens.filter(([kind]) => kind === selected).map(([, raw]) => raw);
  expect(of("property")).toEqual([
    "thresholds",
    "target",
    '"評価🐈"',
    "at",
    "slope",
    "clocks",
    "label",
    "seen",
    '"機能𐐨"',
    "value",
  ]);
  expect(of("literal")).toEqual([date, clock, "1979-05-27"]);
  expect(of("number")).toEqual([slope]);
  expect(of("string")).toEqual([label]);
  expect(of("comment")).toEqual([]);
});

it("rejects leading zeroes in decimal values, not in keys, fractions, exponents or base-prefixed integers", () => {
  const source =
    "001 = [01, -00, +0_1, 01.25, 0_1e3, -0, +0.05, 1e-03, 1_000, 0x00_FF, 0o007, 0b001]";
  const marks = ranges(toml, source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([["property", "001"]]);
  expect(marks.filter(([kind]) => kind === "number").map(([, text]) => text)).toEqual([
    "-0",
    "+0.05",
    "1e-03",
    "1_000",
    "0x00_FF",
    "0o007",
    "0b001",
  ]);
});
