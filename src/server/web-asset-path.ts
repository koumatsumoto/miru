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

// Inspect the generated viewer template, not the documents that Miru displays.
// Comments, raw text and quoted attribute values can contain examples of tags.
function* viewerTags(html: string) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([\w:-]+)(?=[\s/>])((?:[^'"<>]|"[^"]*"|'[^']*')*)>/gu;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const [, end, name, attrs] = match;
    if (!name || attrs === undefined) continue;
    const tag = name.toLowerCase();
    const closing = end === "/";
    yield { tag, closing, attrs };
    if (!closing && /^(?:script|style|noscript|textarea|title)$/u.test(tag)) {
      // An HTML-looking comment in a script string is text, not the start of a comment.
      const terminator = new RegExp(`</${tag}(?=[\\s/>])`, "giu");
      terminator.lastIndex = tags.lastIndex;
      const next = terminator.exec(html);
      if (!next) return;
      tags.lastIndex = next.index;
    }
  }
}

function attributes(raw: string) {
  const values = new Map<string, string>();
  for (const field of raw.matchAll(
    /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu,
  )) {
    const key = field[1]?.toLowerCase();
    // Browsers use the first attribute when the same name occurs twice.
    if (key && !values.has(key)) values.set(key, field[2] ?? field[3] ?? field[4] ?? "");
  }
  return values;
}

export function* builtHtmlAssetReferences(html: string): Generator<string> {
  for (const { closing, attrs } of viewerTags(html)) {
    if (closing) continue;
    for (const [key, value] of attributes(attrs))
      if ((key === "src" || key === "href") && value.startsWith("/assets/")) yield value;
  }
}

// A preload or an inert script can name the same file without starting the viewer.
export function hasBuiltJavaScriptEntry(html: string): boolean {
  let templateDepth = 0;
  let candidate = false;
  for (const { tag, closing, attrs } of viewerTags(html)) {
    if (tag === "template") {
      templateDepth = closing ? Math.max(0, templateDepth - 1) : templateDepth + 1;
      continue;
    }
    if (tag !== "script") continue;
    if (closing) {
      if (candidate) return true;
      continue;
    }
    if (templateDepth > 0) continue;
    const fields = attributes(attrs);
    const type = fields.get("type")?.trim().toLowerCase() ?? "";
    const source = fields.get("src");
    candidate =
      (type === "module" || !fields.has("nomodule")) &&
      ["", "module", "text/javascript", "application/javascript"].includes(type) &&
      source !== undefined &&
      source.startsWith("/assets/") &&
      source.endsWith(".js") &&
      isWebAssetPath(source.slice("/assets/".length));
  }
  return false;
}
