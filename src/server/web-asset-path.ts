// Bundled resources use literal, portable URL paths; workspace filenames are unrelated.
export function isWebAssetPath(relative: string): boolean {
  return relative
    .split("/")
    .every((part) => part !== "." && part !== ".." && /^[\w.-]+$/u.test(part));
}

// Only the generated viewer template uses these literal packaged-asset references.
export function* builtHtmlAssetReferences(html: string): Generator<string> {
  for (const [, reference] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/gu)) {
    if (reference !== undefined) yield reference;
  }
}
