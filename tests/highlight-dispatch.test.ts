import { expect, it } from "vite-plus/test";
import { tokenize, type Language } from "@koumatsumoto/miru-highlight";
import * as sourceLanguages from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import { languages } from "../src/web/reading/languages";

const publicLanguages: readonly Language[] = [...Object.values(sourceLanguages), markdownLanguage];

it.each(publicLanguages)(
  "registers every advertised source form and fence alias for $id in the browser reader",
  (language) => {
    const files = [
      ...language.extensions.map((extension) => "資料🐈" + extension.toUpperCase()),
      ...(language.filenames ?? []),
      ...(language.filenamePrefixes ?? []).map((prefix) => prefix + "資料🐈.json"),
    ];
    expect(files.length).toBeGreaterThan(0);
    for (const basename of files) {
      expect(languages.forFilename(basename, "basename"), basename).toBe(language);
      expect(languages.forFilename("dir/" + basename), basename).toBe(language);
      expect(languages.forFilename("C:\\dir\\" + basename), basename).toBe(language);
    }
    for (const alias of [language.id, ...language.aliases]) {
      expect(languages.forFence(" \t " + alias.toUpperCase() + " title"), alias).toBe(language);
    }
  },
);

it.each([
  ["task.PY", "pY attributes", "python"],
  ["window.pyw", "python", "python"],
  ["module.pyi", "PYTHON", "python"],
  [".github/workflows/check.YAML", "yMl title", "yaml"],
  ["config.yml", "YAML", "yaml"],
])("recognizes %s and fence %s as %s", (filename, fence, language) => {
  const fromFile = languages.forFilename(filename);
  expect(fromFile?.id).toBe(language);
  expect(languages.forFence(fence)).toBe(fromFile);
});

it("leaves unsupported filenames and similar fence labels plain", () => {
  expect(languages.forFilename("notes.txt")).toBeUndefined();
  expect(languages.forFilename("bad.yaml.bak")).toBeUndefined();
  expect(languages.forFence("pythonish")).toBeUndefined();
  expect(languages.forFence("yaml-like")).toBeUndefined();
});

it("uses the Explorer-provided basename without interpreting a literal backslash as a separator", () => {
  const source = '{"name": "🐈" /* notes */}';
  const filename = "notes\\TSCONFIG.JSON";
  const asBasename = languages.forFilename(filename, "basename");
  const asPath = languages.forFilename(filename);
  expect(asBasename).toBe(sourceLanguages.json);
  expect(asPath).toBe(sourceLanguages.jsonc);
  const budget = { maxTokens: 100, maxEmbeddedDepth: 0 };
  const plainJson = tokenize(languages, asBasename, source, budget);
  const projectJson = tokenize(languages, asPath, source, budget);
  expect(plainJson.status).toBe("ok");
  expect(projectJson.status).toBe("ok");
  if (plainJson.status !== "ok" || projectJson.status !== "ok") throw new Error(filename);
  expect(plainJson.tokens.map(({ kind }) => kind)).not.toContain("comment");
  expect(
    projectJson.tokens
      .filter(({ kind }) => kind === "comment")
      .map(({ from, to }) => source.slice(from, to)),
  ).toEqual(["/* notes */"]);
});
