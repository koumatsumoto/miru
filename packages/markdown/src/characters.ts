import entities from "./data/entities.json" with { type: "json" };
import folds from "./data/folds.json" with { type: "json" };

// Narrow each private generated table to its known own keys.
function hasEntity(name: string): name is keyof typeof entities {
  return Object.hasOwn(entities, name);
}
function hasCaseFold(codePoint: string): codePoint is keyof typeof folds {
  return Object.hasOwn(folds, codePoint);
}
const unicodePunctuation = /^\p{P}$/u;
const punctuationOrSymbol = /^[\p{P}\p{S}]$/u;
export const whitespace = /^[\p{Zs}\t\n\f\r]$/u;
export const escapeable = /^[!-/:-@[-\x60{-~]$/u;

/** GFM 0.29 counts ASCII punctuation and Unicode P, not every Unicode symbol. */
export function isPunctuation(character: string, gfm: boolean) {
  return gfm
    ? escapeable.test(character) || unicodePunctuation.test(character)
    : punctuationOrSymbol.test(character);
}

export function caseFold(s: string): string {
  return Array.from(s, (c) => (hasCaseFold(c) ? folds[c] : c)).join("");
}
export function decodeCharacterReferences(text: string): string {
  return text.replace(
    /&(#(?:[0-9]{1,7}|[xX][a-fA-F0-9]{1,6})|[A-Za-z][A-Za-z0-9]{1,31});/gu,
    (raw, name: string) => {
      if (!name.startsWith("#")) return hasEntity(name) ? entities[name] : raw;
      const hex = name.charAt(1).toLowerCase() === "x";
      const n = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : "\uFFFD";
    },
  );
}
export function unescape(text: string): string {
  return text.replace(
    /\\[!-/:-@[-\x60{-~]|&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]+);/gu,
    (raw) => (raw.startsWith("\\") ? raw.slice(1) : decodeCharacterReferences(raw)),
  );
}
