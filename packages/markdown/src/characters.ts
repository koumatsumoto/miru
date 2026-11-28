import entities from "./data/entities.json" with { type: "json" };
import folds from "./data/folds.json" with { type: "json" };

const named = entities as Record<string, string>;
const folded = folds as Record<string, string>;
export const punctuation = /^[\p{P}\p{S}]$/u;
export const whitespace = /^[\p{Zs}\t\n\f\r]$/u;
export const escapeable = /^[!-/:-@\[-\x60{-~]$/u;

export function caseFold(s: string): string {
  return Array.from(s, (c) => (Object.hasOwn(folded, c) ? folded[c] : c)).join("");
}
export function decodeCharacterReferences(text: string): string {
  return text.replace(
    /&(#(?:[0-9]{1,7}|[xX][a-fA-F0-9]{1,6})|[A-Za-z][A-Za-z0-9]{1,31});/gu,
    (raw, name: string) => {
      if (name[0] !== "#") return Object.hasOwn(named, name) ? named[name] : raw;
      const hex = name[1].toLowerCase() === "x";
      const n = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : "\uFFFD";
    },
  );
}
export function unescape(text: string): string {
  return text.replace(
    /\\[!-/:-@\[-\x60{-~]|&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]+);/gu,
    (raw) => (raw.startsWith("\\") ? raw[1] : decodeCharacterReferences(raw)),
  );
}
