import {
  builtViewerEntries,
  builtViewerHtmlByteLimit,
  hasBuiltViewerSessionMarker,
  inspectBuiltViewerHtml,
  isReadingWorkerAsset,
  isWebAssetPath,
} from "../src/server/web-asset-path.ts";
import { isWindowsFileName } from "../src/server/windows-file-name.ts";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  process.env.MIRU_BUILD_DIR ?? fileURLToPath(new URL("../dist", import.meta.url)),
);
const assets = "web/assets/";

function checkHtmlSize(size) {
  if (size > builtViewerHtmlByteLimit)
    throw new Error(
      `Built HTML exceeds the ${builtViewerHtmlByteLimit}-byte limit: ${builtViewerEntries.index}`,
    );
}

// Publish only the ordinary files and directories a staged update will accept.
// npm omits symlinks from a tarball; silently filtering them would certify a different tree.
for (const dir of ["web", "web/assets"]) {
  if (!(await lstat(path.join(root, dir))).isDirectory())
    throw new Error("Bundled asset directory must be an ordinary directory: " + dir);
}
const webAssets = [];
for (const entry of await readdir(path.join(root, assets), {
  recursive: true,
  withFileTypes: true,
})) {
  if (entry.isDirectory()) continue;
  const file = path
    .relative(root, path.join(entry.parentPath, entry.name))
    .split(path.sep)
    .join("/");
  if (!entry.isFile()) throw new Error("Bundled asset is not a regular file: " + file);
  webAssets.push(file);
}
webAssets.sort();
const assetPaths = new Map();
for (const file of webAssets) {
  const relative = file.slice(assets.length);
  if (!isWebAssetPath(relative))
    throw new Error(
      "Bundled asset cannot be served; use ASCII letters, digits, dot, dash or underscore: " + file,
    );
  // Two differently cased directory names can collide even if their files differ.
  let prefix = assets.slice(0, -1);
  for (const part of relative.split("/")) {
    if (!isWindowsFileName(part))
      throw new Error("Bundled asset name is not portable to Windows: " + file);
    prefix += "/" + part;
    const key = prefix.toLowerCase();
    const previous = assetPaths.get(key);
    if (previous !== undefined && previous !== prefix)
      throw new Error(
        `Bundled assets would collide on case-insensitive filesystems: ${previous}, ${prefix}`,
      );
    assetPaths.set(key, prefix);
  }
}
if (webAssets.includes(assets + "mermaid.tiny.js"))
  throw new Error("The build contains the obsolete Mermaid Tiny bundle.");
const workers = webAssets.filter(isReadingWorkerAsset);
if (workers.length !== 1) throw new Error("Expected one bundled reading worker.");
for (const file of [...Object.values(builtViewerEntries), ...webAssets]) {
  const info = await lstat(path.join(root, file));
  if (!info.isFile() || info.size === 0)
    throw new Error("Build artifact is not a nonempty regular file: " + file);
  if (file === builtViewerEntries.index) checkHtmlSize(info.size);
}
const htmlBytes = await readFile(path.join(root, builtViewerEntries.index));
checkHtmlSize(htmlBytes.byteLength);
const html = htmlBytes.toString("utf8");
if (!hasBuiltViewerSessionMarker(html))
  throw new Error("Built HTML must contain exactly one session marker.");
const { assetReferences, hasJavaScriptEntry } = inspectBuiltViewerHtml(html);
const listed = new Set(webAssets);
for (const reference of assetReferences) {
  if (!listed.has("web" + reference))
    throw new Error("Built HTML refers to an asset not in the package: " + reference);
}
if (!hasJavaScriptEntry) throw new Error("Built HTML does not reference a JavaScript entry.");
await writeFile(
  path.join(root, "build-manifest.json"),
  JSON.stringify({ format: 3, entries: { ...builtViewerEntries, worker: workers[0] }, webAssets }) +
    "\n",
);
