import type { Language, Registry } from "./types.ts";
const lower = (value: string) => value.replace(/[A-Z]/gu, (c) => c.toLowerCase());
export function createRegistry(languages: readonly Language[]): Registry {
  const names = new Map<string, Language>();
  const suffixes = new Map<string, Language>();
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
  }
  return {
    forFilename(name) {
      const base = name.split(/[/\\]/u).at(-1)!;
      const at = base.lastIndexOf(".");
      return at < 0 ? undefined : suffixes.get(lower(base.slice(at)));
    },
    forFence(info) {
      return names.get(lower(info.trim().split(/\s/u, 1)[0]));
    },
  };
}
