// Producers and staged updates agree on the maximum generated viewer page size.
export const builtViewerHtmlByteLimit = 512 * 1024;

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

// The build emits literal, double-quoted asset paths. A preload or an inert
// script can name the same file without ever starting the viewer.
export function hasBuiltJavaScriptEntry(html: string): boolean {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([\w:-]+)(?=[\s/>])((?:[^'"<>]|"[^"]*"|'[^']*')*)>/gu;
  let inert: string | undefined;
  let templateDepth = 0;
  let candidate = false;
  for (const [, closing, name, attrs] of html.matchAll(tags)) {
    if (!name || attrs === undefined) continue;
    const tag = name.toLowerCase();
    if (inert) {
      if (closing && tag === inert) {
        if (candidate) return true;
        inert = undefined;
      }
      continue;
    }
    if (tag === "template") {
      templateDepth = closing ? Math.max(0, templateDepth - 1) : templateDepth + 1;
      continue;
    }
    if (closing) continue;
    if (/^(?:script|style|noscript|textarea|title)$/u.test(tag)) inert = tag;
    if (tag !== "script" || templateDepth > 0) continue;
    let source: string | undefined;
    let type: string | undefined;
    let legacyOnly = false;
    for (const field of attrs.matchAll(
      /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu,
    )) {
      const key = field[1]?.toLowerCase();
      // Like the browser, only the first attribute of a given name is effective.
      if (key === "src" && source === undefined)
        source = field[0].trimStart().startsWith('src="') ? (field[2] ?? "") : "";
      if (key === "type" && type === undefined)
        type = (field[2] ?? field[3] ?? field[4] ?? "").trim().toLowerCase();
      if (key === "nomodule") legacyOnly = true;
    }
    candidate =
      !legacyOnly &&
      ["", "module", "text/javascript", "application/javascript"].includes(type ?? "") &&
      source !== undefined &&
      source.startsWith("/assets/") &&
      source.endsWith(".js") &&
      isWebAssetPath(source.slice("/assets/".length));
  }
  return false;
}
