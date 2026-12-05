import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize } from "@koumatsumoto/miru-highlight";
import { css, sql, typescript, yaml } from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "../src/index.ts";
it("maps tokens in a quoted code fence back across CRLF to the original source", () => {
  const source = "# Hello **world**\r\n\r\n> \x60\x60\x60ts\r\n> const g = '🐈'\r\n> \x60\x60\x60";
  const registry = createRegistry([typescript, markdownLanguage]);
  const result = tokenize(registry, registry.forFilename("demo.md"), source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  const values = result.tokens.map((t) => [source.slice(t.from, t.to), t.kind]);
  expect(values).toContainEqual(["world", "strong"]);
  expect(values).toContainEqual(["const", "keyword"]);
  expect(values).toContainEqual(["'🐈'", "string"]);
  expect(values.filter(([t]) => t === ">")).toHaveLength(3);
});

it("maps plain YAML folding inside a quoted fence without coloring the quote markers as data", () => {
  const fence = String.fromCharCode(96).repeat(3);
  const source = [
    "> " + fence + "yaml",
    "> label: false",
    ">",
    ">   published 🐈",
    "> ready: true",
    "> " + fence,
  ].join("\r\n");
  const registry = createRegistry([yaml, markdownLanguage]);
  const result = tokenize(registry, markdownLanguage, source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  const spans = (kind: string) =>
    result.tokens
      .filter((token) => token.kind === kind)
      .map(({ from, to }) => source.slice(from, to));
  expect(spans("literal")).toEqual(["true"]);
  expect(spans("string").join("")).toBe("false\r\n\r\n  published 🐈");
  expect(spans("marker").filter((text) => text === ">")).toHaveLength(6);
});

it("uses SQLite's original newline semantics when mapping fenced SQL onto Markdown", () => {
  const source = "> ~~~sql\r\n> -- note 🐈\r> SELECT 4;\n> SELECT 7;\r\n> ~~~";
  const registry = createRegistry([sql, markdownLanguage]);
  const result = tokenize(registry, markdownLanguage, source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  const spans = (kind: string) =>
    result.tokens
      .filter((token) => token.kind === kind)
      .map(({ from, to }) => source.slice(from, to));
  expect(spans("comment")).toEqual(["-- note 🐈\r", "SELECT 4;"]);
  expect(spans("keyword")).toEqual(["SELECT"]);
  expect(spans("number")).toEqual(["7"]);
  expect(spans("marker").filter((text) => text === ">")).toHaveLength(5);
});

it("colors a fence after a UTF-8 signature at its original source positions", () => {
  const source = "\uFEFF~~~CSS\r\n.x { color: #acf }\r\n~~~";
  const registry = createRegistry([css, markdownLanguage]);
  const result = tokenize(registry, markdownLanguage, source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  expect(result.tokens[0]).toMatchObject({ from: 1 });
  const property = result.tokens.find((t) => t.kind === "property");
  expect(property).toEqual({
    kind: "property",
    from: source.indexOf("color"),
    to: source.indexOf(":"),
  });
  expect(
    result.tokens.filter((t) => t.kind === "literal").map((t) => source.slice(t.from, t.to)),
  ).toEqual(["#acf"]);
});

it.each([
  ["block", ["  <div>", "  本文🐈", "  </div>"], "<div>\r\n本文🐈\r\n</div>"],
  ["inline", ["  注記 <span", '  title="🐈"> 終'], '<span\r\ntitle="🐈">'],
] as const)(
  "colors only the original HTML fragments of a list item's %s, not its indentation",
  (_name, lines, expected) => {
    const source = "- 本文\r\n\r\n" + lines.join("\r\n");
    const result = tokenize(createRegistry([markdownLanguage]), markdownLanguage, source, {
      maxTokens: 100,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    const tags = result.tokens.filter((token) => token.kind === "tag");
    expect(tags.map(({ from, to }) => source.slice(from, to)).join("")).toBe(expected);
  },
);
