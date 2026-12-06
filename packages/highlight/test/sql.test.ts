import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens } from "@koumatsumoto/miru-highlight";
import { sql } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([sql]);
const scan = (source: string, maxTokens = 3_000) =>
  tokenize(registry, sql, source, { maxTokens, maxEmbeddedDepth: 1 });

function ranges(source: string) {
  const result = scan(source);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens.map(({ from, to, kind }) => [kind, source.slice(from, to)]);
}

it("uses SQL filenames and fences rather than guessing from a query", () => {
  expect(registry.forFilename("migration/001.create.SQL")).toBe(sql);
  expect(registry.forFence("SQL linenums")).toBe(sql);
  expect(
    tokenize(registry, registry.forFilename("query.unknown"), "SELECT 7;", {
      maxTokens: 3000,
      maxEmbeddedDepth: 1,
    }),
  ).toEqual({ status: "plain", reason: "unknown-language" });
});

it("marks whole SQLite-oriented words, numeric literals and binds without coloring adjacent identifiers", () => {
  const source =
    "SeLeCt select_1, table$select, ſelect, 選択🐈, -12.5e+2, .25, 0xAB_CD, 1_000, 1SELECT, 10bad, 1_, " +
    "?10, ?, :binding, @naïve, $name, $1, value::text, NuLl, FalSE FROM t WHERE id<>?1;";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SeLeCt"],
    ["keyword", "FROM"],
    ["keyword", "WHERE"],
  ]);
  expect(marks.filter(([kind]) => kind === "number")).toEqual([
    ["number", "12.5e+2"],
    ["number", ".25"],
    ["number", "0xAB_CD"],
    ["number", "1_000"],
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "?10"],
    ["property", "?"],
    ["property", ":binding"],
    ["property", "@naïve"],
    ["property", "$name"],
    ["property", "$1"],
    ["property", "?1"],
  ]);
  expect(marks.filter(([kind]) => kind === "literal")).toEqual([
    ["literal", "NuLl"],
    ["literal", "FalSE"],
  ]);
  expect(marks).toContainEqual(["operator", "::"]);
  expect(marks).toContainEqual(["operator", "<>"]);
  expect(
    ranges("SELECT payload->>'$.x' || label::text;").filter(([kind]) => kind === "operator"),
  ).toEqual([
    ["operator", "->>"],
    ["operator", "||"],
    ["operator", "::"],
  ]);
});

it("handles the SQLite quoting rules without reading keywords, attributes or comments inside", () => {
  const source =
    "SELECT 'FROM'' --🐈' AS \"wh\"\"ere\", [group/*], `or``der`, X'40' FROM \"テーブル\";";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "string" || kind === "property")).toEqual([
    ["string", "'FROM'' --🐈'"],
    ["property", '"wh""ere"'],
    ["property", "[group/*]"],
    ["property", "`or``der`"],
    ["string", "X'40'"],
    ["property", '"テーブル"'],
  ]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "AS"],
    ["keyword", "FROM"],
  ]);
  expect(marks.some(([kind]) => kind === "comment")).toBe(false);
});

it("recovers at CRLF and at the first block-comment close, not from unclosed multiline quotes", () => {
  const source =
    "\ufeff-- fake /* 🐈\r\nSELECT /* not nested /* first */ 5;\r\nSeLeCt 'unfinished\nFROM";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([
    ["comment", "-- fake /* 🐈"],
    ["comment", "/* not nested /* first */"],
  ]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "SeLeCt"],
  ]);
  expect(marks).toContainEqual(["number", "5"]);
  expect(marks).toContainEqual(["string", "'unfinished\nFROM"]);
  expect(ranges("/* missing close\nSELECT '🐈'")).toEqual([
    ["comment", "/* missing close\nSELECT '🐈'"],
  ]);
  expect(ranges('[missing\nSELECT "\u0301🐈"')).toEqual([
    ["property", '[missing\nSELECT "\u0301🐈"'],
  ]);
});

it("ends SQLite line comments at LF, not a lone carriage return", () => {
  const marks = ranges("SELECT 1 -- note\r, 2;\r\nSELECT 3;");
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([["comment", "-- note\r, 2;"]]);
  expect(marks.filter(([kind]) => kind === "number")).toEqual([
    ["number", "1"],
    ["number", "3"],
  ]);
  expect(ranges("-- unfinished\rSELECT 9;")).toEqual([["comment", "-- unfinished\rSELECT 9;"]]);
});

it("obeys shared display bounds and returns monotone offsets for ordinary large input", () => {
  const row = "SELECT '🐈', :jp FROM t -- 読み取り\r\n";
  const source = row.repeat(Math.floor(31_900 / row.length));
  expect(source.length).toBeGreaterThan(31_000);
  expect(scan(source, 7)).toEqual({ status: "plain", reason: "limit" });
  const result = scan(source, 20_000);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  expect(result.tokens[0]).toEqual({ from: 0, to: 6, kind: "keyword" });
});

it("marks SQLite transaction, foreign-key, and window words, not lookalike identifiers", () => {
  const source =
    "BEGIN IMMEDIATE; CREATE TABLE child(k REFERENCES parent ON DELETE CASCADE " +
    "DEFERRABLE INITIALLY DEFERRED); SELECT k ISNULL, k NOTNULL, 'MATCH' FROM child; " +
    "SELECT rank() OVER (ORDER BY k GROUPS CURRENT ROW EXCLUDE TIES) FROM child; " +
    "SELECT immediate_count, cascaded, notnullify FROM child;";
  expect(
    ranges(source)
      .filter(([kind]) => kind === "keyword")
      .map(([, text]) => text),
  ).toEqual([
    "BEGIN",
    "IMMEDIATE",
    "CREATE",
    "TABLE",
    "REFERENCES",
    "ON",
    "DELETE",
    "CASCADE",
    "DEFERRABLE",
    "INITIALLY",
    "DEFERRED",
    "SELECT",
    "ISNULL",
    "NOTNULL",
    "FROM",
    "SELECT",
    "OVER",
    "ORDER",
    "BY",
    "GROUPS",
    "CURRENT",
    "ROW",
    "EXCLUDE",
    "TIES",
    "FROM",
    "SELECT",
    "FROM",
  ]);
});

it("reads SQLite dollar parameters as one name, including namespaces and optional suffixes", () => {
  const source = "SELECT $::note, $ledger::select(as-of), $jp::銘柄(), $n(--text), :ref, @peer;";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property").map(([, text]) => text)).toEqual([
    "$::note",
    "$ledger::select(as-of)",
    "$jp::銘柄()",
    "$n(--text)",
    ":ref",
    "@peer",
  ]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([["keyword", "SELECT"]]);
  expect(marks.some(([kind]) => kind === "comment")).toBe(false);
  expect(ranges("SELECT $broken(foo SELECT 1;").filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "SELECT"],
  ]);
});

it("uses SQLite's single named-bind token for each documented prefix, without losing cast syntax", () => {
  const source =
    'SELECT :::root, :jp::銘柄(asof), @key(--label), $plan::line(), ?11, value::text, "a::b";';
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", ":::root"],
    ["property", ":jp::銘柄(asof)"],
    ["property", "@key(--label)"],
    ["property", "$plan::line()"],
    ["property", "?11"],
    ["property", '"a::b"'],
  ]);
  expect(marks.filter(([kind]) => kind === "operator")).toEqual([["operator", "::"]]);
  expect(marks.some(([kind]) => kind === "comment")).toBe(false);
  expect(ranges("SELECT @incomplete(label FROM t").filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "FROM"],
  ]);
});

it("treats a byte-order marker at a token boundary as space, but preserves one in quoted text", () => {
  const marks = ranges("\ufeffSELECT '\ufeff';\r\n\ufeffSELECT 2;");
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "SELECT"],
  ]);
  expect(marks).toContainEqual(["string", "'\ufeff'"]);
  expect(ranges("S\ufeffelect")).toEqual([]);
});

it("keeps hash-prefixed SQLite binds opaque and leaves numeric registers unbound", () => {
  const source =
    "SELECT #memo(--note), #select, #jp::銘柄(asof), #::root, 42,\r\n" +
    "'#inside(--text)', :deadline, @category, $budget /* #metadata */;";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "#memo(--note)"],
    ["property", "#select"],
    ["property", "#jp::銘柄(asof)"],
    ["property", "#::root"],
    ["property", ":deadline"],
    ["property", "@category"],
    ["property", "$budget"],
  ]);
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([["comment", "/* #metadata */"]]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([["keyword", "SELECT"]]);
  expect(marks).toContainEqual(["string", "'#inside(--text)'"]);
  expect(marks).toContainEqual(["number", "42"]);
  expect(ranges("SELECT #2;").some(([kind]) => kind === "property")).toBe(false);
});

it("keeps the adjacent arithmetic separate from hex digits and exponent notation", () => {
  const source =
    "SELECT 0xC_A_FE+2, 0x1e-4_3, 1_2.3_4e+1_0, .5_0e-2, 1. " + "AS \"計算𐐨\", x'00ff' AS `値🐈`;";
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "number").map(([, text]) => text)).toEqual([
    "0xC_A_FE",
    "2",
    "0x1e",
    "4_3",
    "1_2.3_4e+1_0",
    ".5_0e-2",
    "1.",
  ]);
  expect(marks.filter(([kind]) => kind === "operator")).toEqual([
    ["operator", "+"],
    ["operator", "-"],
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", '"計算𐐨"'],
    ["property", "`値🐈`"],
  ]);
  expect(marks.filter(([kind]) => kind === "string")).toEqual([["string", "x'00ff'"]]);
});
