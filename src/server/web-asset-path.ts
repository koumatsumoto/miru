// Bundled resources use literal, portable URL paths; workspace filenames are unrelated.
export function isWebAssetPath(relative: string): boolean {
  return relative
    .split("/")
    .every((part) => part !== "." && part !== ".." && /^[\w.-]+$/u.test(part));
}

// The release manifest names this worker independently of other lazy assets.
export function isReadingWorkerAsset(file: string): boolean {
  return /^web\/assets\/reading-worker-[\w-]+\.js$/u.test(file);
}

// Only the generated viewer template uses these literal packaged-asset references.
export function* builtHtmlAssetReferences(html: string): Generator<string> {
  for (const [, reference] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/gu)) {
    if (reference !== undefined) yield reference;
  }
}
