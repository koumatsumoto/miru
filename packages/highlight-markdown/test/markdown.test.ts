import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize } from "@koumatsumoto/miru-highlight";
import { typescript } from "@koumatsumoto/miru-highlight/languages";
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
