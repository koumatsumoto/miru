import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, type Language } from "@koumatsumoto/miru-highlight";
import { json, jsonc } from "@koumatsumoto/miru-highlight/languages";

function language(id: string, metadata: Partial<Language>): Language {
  return { id, aliases: [], extensions: [], scan() {}, ...metadata };
}

const dotenv = language("dotenv", {
  aliases: ["env"],
  filenames: [".env", ".dev.vars.example"],
  filenamePrefixes: [".env."],
});
const toml = language("toml", { filenames: ["uv.lock"], extensions: [".toml"] });
const ignore = language("gitignore", { filenames: [".gitignore"] });
const attributes = language("gitattributes", { filenames: [".gitattributes"] });

it("uses exact basenames before literal families and families before the final suffix", () => {
  const exact = language("exact", { filenames: [".env.special.json"] });
  const definitions = [json, jsonc, dotenv, toml, ignore, attributes, exact];
  for (const order of [definitions, [...definitions].reverse()]) {
    const registry = createRegistry(order);
    for (const [filename, definition, fence] of [
      ["a/.GiTiGnOrE", ignore, "gitignore"],
      ["C:\\project\\.GITATTRIBUTES", attributes, "gitattributes"],
      ["C:\\project\\.env", dotenv, "  ENV suffix"],
      ["./web/edge/.dev.vars.example", dotenv, "dotenv"],
      ["C:\\project\\.EnV.SaMpLe", dotenv, "env linenums"],
      [".env.production.local", dotenv, "dotenv"],
      [".env.toml", dotenv, "dotenv"],
      [".env.SPECIAL.JSON", exact, "exact"],
      ["a/UV.LOCK", toml, "TOML title"],
      [".env-config/file.JSONC", jsonc, "jsonc"],
    ] as const) {
      expect(registry.forFilename(filename), filename).toBe(definition);
      expect(registry.forFence(fence)).toBe(definition);
    }
    expect(registry.forFence(".env.toml")).toBeUndefined();
    expect(registry.forFence("dotenvish")).toBeUndefined();
  }
});

it("does not guess malformed family members, unsupported basenames or other lock files", () => {
  const registry = createRegistry([dotenv, toml, json, ignore]);
  for (const filename of [
    "",
    ".env.",
    ".env..sample",
    ".env.sample.",
    ".env..toml",
    ".env.dev..json",
    "foo.env.sample",
    ".env_local",
    ".env.sample/notes.txt",
    ".env.sample/",
    "C:\\project\\uv.lock\\",
    ".worktreeinclude",
    "other.lock",
    "uv.lock.backup",
  ]) {
    expect(registry.forFilename(filename), filename).toBeUndefined();
  }
  expect(registry.forFilename("some.env.json")).toBe(json);
});

it("keeps a literal backslash in a known basename instead of treating it as a directory", () => {
  const registry = createRegistry([json, dotenv, ignore]);
  expect(registry.forFilename("prefix\\.env.test.json", "basename")).toBe(json);
  expect(registry.forFilename(".env.test\\suffix.json", "basename")).toBe(dotenv);
  expect(registry.forFilename("prefix\\.gitignore", "basename")).toBeUndefined();
  // An input supplied as a path still selects the final component.
  expect(registry.forFilename("prefix\\.env.test.json")).toBe(dotenv);
  expect(registry.forFilename("prefix\\.gitignore")).toBe(ignore);
});

it("folds ASCII case without turning Unicode lookalikes into registered names", () => {
  const exact = language("lockfile", { aliases: ["lock"], filenames: ["uv.lock"] });
  const family = language("settings", { filenamePrefixes: ["settings."] });
  const fallback = language("fallback", { extensions: [".cfg"] });
  const registry = createRegistry([exact, family, fallback]);

  expect(registry.forFilename("path/UV.LOCK")).toBe(exact);
  expect(registry.forFilename("path/uv.loc\u212A")).toBeUndefined();
  expect(registry.forFence("LOCK title")).toBe(exact);
  expect(registry.forFence("loc\u212A title")).toBeUndefined();

  expect(registry.forFilename("path/SETTINGS.\u212A.CFG")).toBe(family);
  expect(registry.forFilename("path/\u017Fettings.\u212A.CFG")).toBe(fallback);
});

it.each([
  [{ aliases: ["Env"] }, { aliases: ["env"] }, "Duplicate language registration"],
  [{ extensions: [".Case"] }, { extensions: [".case"] }, "Duplicate language registration"],
  [{ filenames: [".FILE"] }, { filenames: [".file"] }, "Duplicate language registration"],
  [
    { filenamePrefixes: [".ENV."] },
    { filenamePrefixes: [".env."] },
    "Overlapping filename prefixes",
  ],
  [
    { filenamePrefixes: [".env."] },
    { filenamePrefixes: [".ENV.Local."] },
    "Overlapping filename prefixes",
  ],
] satisfies [Partial<Language>, Partial<Language>, string][])(
  "rejects ambiguous registries independently of declaration order (%j, %j)",
  (first, second, message) => {
    const defs = [language("first", first), language("second", second)];
    expect(() => createRegistry(defs)).toThrow(message);
    expect(() => createRegistry(defs.reverse())).toThrow(message);
  },
);

it.each(["", "C:\\x\\.env", "x/.env", ".env.", ".env.*", "?.cfg"])(
  "requires literal basename metadata: %s",
  (filename) =>
    expect(() => createRegistry([language("one", { filenames: [filename] })])).toThrow(
      "Invalid literal filename",
    ),
);
it.each(["", ".env", ".", ".env.*", "dir/.env.", ".env..local."])(
  "requires a literal dot-terminated family: %s",
  (prefix) =>
    expect(() => createRegistry([language("one", { filenamePrefixes: [prefix] })])).toThrow(
      "Invalid filename prefix",
    ),
);

it("uses ordinary JSON tokens for .webmanifest without adding a language or JSONC comments", () => {
  const registry = createRegistry([json, jsonc]);
  const language = registry.forFilename("C:\\project\\Application.WEBMANIFEST");
  expect(language).toBe(registry.forFence("JSON"));
  expect(language).not.toBe(registry.forFence("jsonc"));

  const source = '{"name":"🐈","enabled":true,"count":12 /* comment */}';
  const options = { maxTokens: 100, maxEmbeddedDepth: 1 };
  const result = tokenize(registry, language, source, options);
  expect(result).toEqual(
    tokenize(registry, registry.forFilename("application.json"), source, options),
  );
  expect(result.status).toBe("ok");
  if (result.status === "ok") {
    expect(result.tokens.some(({ kind }) => kind === "comment")).toBe(false);
    expect(
      result.tokens.some(
        ({ kind, from, to }) => kind === "number" && source.slice(from, to) === "12",
      ),
    ).toBe(true);
  }
  const comments = tokenize(registry, registry.forFilename("application.jsonc"), source, options);
  expect(comments.status === "ok" && comments.tokens.some(({ kind }) => kind === "comment")).toBe(
    true,
  );
});

it("falls back before scanning with a NaN budget, without rejecting zero or infinity", () => {
  let scans = 0;
  const definition = language("numeric", {
    scan({ source, emit }) {
      scans++;
      if (source) emit(0, source.length, "number");
    },
  });
  const registry = createRegistry([definition]);
  const scan = (source: string, maxTokens: number, maxEmbeddedDepth: number) =>
    tokenize(registry, definition, source, { maxTokens, maxEmbeddedDepth });
  expect(scan("42", NaN, 0)).toEqual({ status: "plain", reason: "limit" });
  expect(scan("42", 1, NaN)).toEqual({ status: "plain", reason: "limit" });
  expect(scans).toBe(0);
  expect(scan("", 0, 0)).toEqual({ status: "ok", tokens: [] });
  expect(scan("42", 0, 0)).toEqual({ status: "plain", reason: "limit" });
  const expected = { status: "ok", tokens: [{ from: 0, to: 2, kind: "number" }] };
  expect(scan("42", 1, 0)).toEqual(expected);
  expect(scan("42", Infinity, Infinity)).toEqual(expected);
});
