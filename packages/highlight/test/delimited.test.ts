import { expect, it } from "vite-plus/test";
import { csv, tsv } from "../src/languages/delimited.ts";
import { createRegistry } from "../src/registry.ts";
import { tokenize, validTokens } from "../src/tokens.ts";
import type { Language } from "../src/types.ts";

const registry = createRegistry([csv, tsv]);
const options = { maxTokens: 1024, maxEmbeddedDepth: 0 };

function assertDelimiters(language: Language, segments: readonly (string | true)[]) {
  const separator = language === csv ? "," : "\t";
  const source = segments.map((s) => (s === true ? separator : s)).join("");
  const expected: number[] = [];
  let offset = 0;
  for (const segment of segments) {
    if (segment === true) expected.push(offset++);
    else offset += segment.length;
  }
  const result = tokenize(registry, language, source, options);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  const actual: number[] = [];
  for (const { from, to, kind } of result.tokens) {
    expect(kind).toBe("delimiter");
    for (let at = from; at < to; at++) actual.push(at);
  }
  expect(actual).toEqual(expected);
}

it("CSV colors only commas between fields, including consecutive and empty fields", () => {
  assertDelimiters(csv, [true, true, "見出し😀", true, "値", true, "\r\n", true, "次", true]);
  assertDelimiters(csv, ["plain\tfield"]);
  assertDelimiters(csv, []);
});

it("CSV quote syntax begins at field boundaries, including after a BOM and line changes", () => {
  assertDelimiters(csv, [
    '\uFEFF"A,😀""B\r\nC,\nD,\rE"',
    true,
    '""',
    true,
    '\r"one,two"',
    true,
    '\n"three,four"',
    true,
  ]);
});

it("CSV leaves ordinary and unfinished quotes conservative", () => {
  assertDelimiters(csv, ['a"b', true, ' "not a field quote', true, ' text"', true]);
  assertDelimiters(csv, ['"closed"', true, '"unfinished,\r\nmore,']);
});

it("TSV tabs are literal, regardless of quotes; text and line breaks are untouched", () => {
  assertDelimiters(tsv, [
    "\uFEFF",
    true,
    true,
    '"a,😀',
    true,
    'b"',
    true,
    "\r\n",
    true,
    "literal \\t, spaces",
    true,
  ]);
  assertDelimiters(tsv, ['"unclosed,\r\nnext,😀', true, "last"]);
  assertDelimiters(tsv, []);
});

it("delimited data uses the same sparse display interval budget", () => {
  for (const [language, unit] of [
    [csv, "a,b\r\n"],
    [tsv, "a\tb\n"],
  ] as const) {
    expect(tokenize(registry, language, unit.repeat(20_000), options)).toEqual({
      status: "plain",
      reason: "limit",
    });
  }
});
