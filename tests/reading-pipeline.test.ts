import { describe, expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
} from "@koumatsumoto/miru-highlight";
import { csharp, dotenv, json, jsonc, sql, yaml } from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import { parseMarkdown, originalCodeWithMap } from "@koumatsumoto/miru-markdown";
import { languages as appLanguages } from "../src/web/reading/languages";

const registry = createRegistry([csharp, dotenv, json, jsonc, sql, yaml, markdownLanguage]);
const budget = { maxTokens: 300, maxEmbeddedDepth: 1 };

// Start at language selection, then follow the public pipeline through the original source.
describe("the reading pipeline", () => {
  it("selects the same language for a file and fence without guessing unknown hints", () => {
    expect(registry.forFilename("C:\\data\\.ENV.Staging.json")).toBe(
      registry.forFence(" ENV extra"),
    );
    expect(registry.forFilename("/data/site.WEBMANIFEST")).toBe(registry.forFence("JSON"));
    expect(registry.forFilename("sample.jsonc")).toBe(jsonc);
    expect(registry.forFilename(".env..sample.json")).toBeUndefined();
    expect(registry.forFence("unknown")).toBeUndefined();
  });

  it("colors project config comments as JSONC without changing ordinary JSON", () => {
    const source = '{ /* options */ "compilerOptions": { "strict": true } } // project notes';
    const accepted = appLanguages.forFence("JSONC example");
    expect(accepted).toBe(jsonc);
    for (const filename of ["work/tsconfig.json", "C:\\work\\JSCONFIG.JSON", "other.JSONC"]) {
      const language = appLanguages.forFilename(filename);
      expect(language).toBe(accepted);
      const result = tokenize(appLanguages, language, source, budget);
      if (result.status !== "ok") throw new Error(result.reason);
      expect(
        result.tokens
          .filter(({ kind }) => kind === "comment")
          .map(({ from, to }) => source.slice(from, to)),
      ).toEqual(["/* options */", "// project notes"]);
    }
    for (const language of [
      appLanguages.forFilename("data/tsconfig.test.json"),
      appLanguages.forFilename("public/site.webmanifest"),
      appLanguages.forFence("JSON example"),
    ]) {
      expect(language).toBe(json);
      const result = tokenize(appLanguages, language, source, budget);
      if (result.status !== "ok") throw new Error(result.reason);
      expect(result.tokens.some(({ kind }) => kind === "comment")).toBe(false);
    }
    expect(appLanguages.forFilename(".env.tsconfig.json")).toBe(dotenv);
  });

  it("selects C# files and fence labels without claiming related project or template formats", () => {
    for (const path of ["src/Report.g.cs", "C:\\work\\Script.CSX"]) {
      expect(appLanguages.forFilename(path)).toBe(csharp);
    }
    for (const label of ["csharp", "CS options", " C# example"]) {
      expect(appLanguages.forFence(label)).toBe(csharp);
    }
    for (const path of ["Report.cs.bak", "Build.csproj", "Page.cshtml", "Page.razor"]) {
      expect(appLanguages.forFilename(path)).not.toBe(csharp);
    }
    expect(appLanguages.forFence("c#-other")).toBeUndefined();
  });

  it("projects a C# fence onto the unmodified quoted Markdown source", () => {
    const source = '\uFEFF> ~~~C# notes\r\n> // 🐈\r\n> return "東京";\r\n> ~~~\r\n';
    const result = tokenize(registry, markdownLanguage, source, budget);
    if (result.status !== "ok") throw new Error(result.reason);
    const from = source.indexOf("return");
    expect(result.tokens).toContainEqual({ from, to: from + 6, kind: "keyword" });
    expect(validTokens(source, result.tokens)).toBe(true);
  });

  it("reports original UTF-16 intervals in YAML with an astral string and CRLF", () => {
    const source = 'begin: "🐳"\r\nprogress: false\r\n kind';
    const result = tokenize(registry, yaml, source, budget);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error(result.reason);
    expect(validTokens(source, result.tokens)).toBe(true);
    const quoted = result.tokens.find((token) => source.slice(token.from, token.to) === '"🐳"');
    expect(quoted?.to).toBe((quoted?.from ?? 0) + 4);
    let cursor = 0;
    let recovered = "";
    for (const { from, to } of result.tokens) {
      recovered += source.slice(cursor, from) + source.slice(from, to);
      cursor = to;
    }
    expect(recovered + source.slice(cursor)).toBe(source);
  });

  it("colors only YAML keys, separators, and values, leaving CRLF and spaces untouched", () => {
    const source = 'fish: "🐟"\r\nready: false\r\n';
    expect(tokenize(registry, yaml, source, budget)).toEqual({
      status: "ok",
      tokens: [
        { kind: "property", from: 0, to: 4 },
        { kind: "punctuation", from: 4, to: 5 },
        { kind: "string", from: 6, to: 10 },
        { kind: "property", from: 12, to: 17 },
        { kind: "punctuation", from: 17, to: 18 },
        { kind: "literal", from: 19, to: 24 },
      ],
    });
  });

  it("returns the whole source plain instead of partly coloring an over-budget file", () => {
    const source = "SELECT  123  FROM records";
    const result = tokenize(registry, sql, source, budget);
    if (result.status !== "ok") throw new Error(result.reason);
    const count = displayIntervals(source, result.tokens);
    expect(count).toBeGreaterThan(result.tokens.length);
    expect(tokenize(registry, sql, source, { ...budget, maxTokens: count })).toEqual(result);
    expect(tokenize(registry, sql, source, { ...budget, maxTokens: count - 1 })).toEqual({
      status: "plain",
      reason: "limit",
    });
    expect(tokenize(registry, undefined, source, budget)).toEqual({
      status: "plain",
      reason: "unknown-language",
    });
  });

  it("maps quoted fence tokens back to original CRLF and BOM", () => {
    const source =
      "\uFEFF> ~~~SQL\r\n> SELECT '鯉🐟';\r\n> ~~~\r\n\r\n~~~unknown\r\nSELECT 8\r\n~~~";
    const [quote] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
      throw new Error("missing quoted code block");
    expect(originalCodeWithMap(quote.children[0], source).value).toBe("SELECT '鯉🐟';\r\n");
    const result = tokenize(registry, markdownLanguage, source, budget);
    if (result.status !== "ok") throw new Error(result.reason);
    const keywords = result.tokens.filter(({ kind }) => kind === "keyword");
    expect(keywords).toEqual([
      { kind: "keyword", from: source.indexOf("SELECT"), to: source.indexOf("SELECT") + 6 },
    ]);
    expect(validTokens(source, result.tokens)).toBe(true);

    const recursive = tokenize(
      registry,
      markdownLanguage,
      "~~~md\n# not a nested heading\n~~~",
      budget,
    );
    if (recursive.status !== "ok") throw new Error(recursive.reason);
    expect(recursive.tokens.some(({ kind }) => kind === "heading")).toBe(false);
  });
});
