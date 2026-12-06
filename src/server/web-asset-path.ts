// The archive producer and installer use the same paths for the viewer's fixed entries.
export const builtViewerEntries = Object.freeze({
  cli: "cli.mjs",
  index: "web/index.html",
  licenses: "THIRD_PARTY_LICENSES.txt",
});

// Producers and staged updates agree on the maximum generated viewer page size.
export const builtViewerHtmlByteLimit = 512 * 1024;
export const builtViewerSessionMarker = "__EV_SESSION__";

export function hasBuiltViewerSessionMarker(html: string): boolean {
  return html.split(builtViewerSessionMarker).length === 2;
}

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
  let templateDepth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const [, end, name, attrs] = match;
    if (!name || attrs === undefined) continue;
    const tag = name.toLowerCase();
    const closing = end === "/";
    if (tag === "template") {
      templateDepth = closing ? Math.max(0, templateDepth - 1) : templateDepth + 1;
    } else if (templateDepth === 0) {
      yield { tag, closing, attrs };
    }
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

function viewerScriptSource(fields: ReadonlyMap<string, string>) {
  const type = fields.get("type")?.trim().toLowerCase() ?? "";
  return (type === "module" || !fields.has("nomodule")) &&
    ["", "module", "text/javascript", "application/javascript"].includes(type)
    ? fields.get("src")
    : undefined;
}

// Inspect Miru's generated shell once for its startup entry and required resources.
// Ordinary links, data attributes and uninstantiated templates are not dependencies.
export function inspectBuiltViewerHtml(html: string): {
  readonly assetReferences: readonly string[];
  readonly hasJavaScriptEntry: boolean;
} {
  const assetReferences: string[] = [];
  let candidate = false;
  let hasJavaScriptEntry = false;
  for (const { tag, closing, attrs } of viewerTags(html)) {
    if (closing) {
      if (tag === "script" && candidate) hasJavaScriptEntry = true;
      continue;
    }
    if (tag !== "img" && tag !== "script" && tag !== "link") continue;
    const fields = attributes(attrs);
    let source: string | undefined;
    if (tag === "img") source = fields.get("src");
    else if (tag === "script") {
      source = viewerScriptSource(fields);
      // A preload or an inert script can name a file without starting the viewer.
      candidate =
        source !== undefined &&
        source.startsWith("/assets/") &&
        source.endsWith(".js") &&
        isWebAssetPath(source.slice("/assets/".length));
    } else if (
      fields
        .get("rel")
        ?.toLowerCase()
        .split(/\s+/u)
        .some((rel) => ["stylesheet", "icon", "preload", "modulepreload"].includes(rel))
    )
      source = fields.get("href");
    if (source) assetReferences.push(source);
  }
  return { assetReferences, hasJavaScriptEntry };
}
