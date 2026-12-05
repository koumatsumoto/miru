import type { Language, Registry } from "./types.ts";
const lower = (value: string) => value.replace(/[A-Z]/gu, (c) => c.toLowerCase());
const literalBasename = (value: string) =>
  value !== "" && !value.endsWith(".") && !value.includes("\0") && !/[/\\*?]/u.test(value);
export function createRegistry(languages: readonly Language[]): Registry {
  const names = new Map<string, Language>();
  const suffixes = new Map<string, Language>();
  const basenames = new Map<string, Language>();
  const prefixes = new Map<string, Language>();
  const ids = new Set<string>();
  function insert(map: Map<string, Language>, key: string, language: Language) {
    if (map.has(key) && map.get(key) !== language)
      throw new Error("Duplicate language registration: " + key);
    map.set(key, language);
  }
  for (const language of languages) {
    const id = lower(language.id);
    if (ids.has(id)) throw new Error("Duplicate language ID: " + id);
    ids.add(id);
    for (const alias of [id, ...language.aliases]) insert(names, lower(alias), language);
    for (const ext of language.extensions) insert(suffixes, lower(ext), language);
    for (const filename of language.filenames ?? []) {
      if (!literalBasename(filename)) throw new Error("Invalid literal filename: " + filename);
      insert(basenames, lower(filename), language);
    }
    for (const value of language.filenamePrefixes ?? []) {
      if (!value.endsWith(".") || !literalBasename(value.slice(0, -1)) || value.includes(".."))
        throw new Error("Invalid filename prefix: " + value);
      const prefix = lower(value);
      for (const [registered, owner] of prefixes) {
        if (owner !== language && (registered.startsWith(prefix) || prefix.startsWith(registered)))
          throw new Error("Overlapping filename prefixes: " + registered + ", " + prefix);
      }
      insert(prefixes, prefix, language);
    }
  }
  return {
    forFilename(name, input = "path") {
      const base = lower(
        input === "basename"
          ? name
          : name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1),
      );
      const exact = basenames.get(base);
      if (exact) return exact;
      for (const [prefix, language] of prefixes) {
        if (!base.startsWith(prefix)) continue;
        // A malformed member of a known family is not a different language by suffix.
        return base.endsWith(".") || base.includes("..", prefix.length - 1) ? undefined : language;
      }
      const at = base.lastIndexOf(".");
      return at < 0 ? undefined : suffixes.get(base.slice(at));
    },
    forFence(info) {
      const word = /\S+/u.exec(info);
      return word ? names.get(lower(word[0])) : undefined;
    },
  };
}
