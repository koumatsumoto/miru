import { builtHtmlAssetReferences, isWebAssetPath } from "../src/server/web-asset-path.ts";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const assets = "web/assets/";
const entries = {
  cli: "cli.mjs",
  index: "web/index.html",
  licenses: "THIRD_PARTY_LICENSES.txt",
};
const webAssets = (await readdir(path.join(root, assets), { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) =>
    path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
  )
  .sort();
for (const file of webAssets) {
  if (!isWebAssetPath(file.slice(assets.length)))
    throw new Error(
      "Bundled asset cannot be served; use ASCII letters, digits, dot, dash or underscore: " + file,
    );
}
if (webAssets.includes(assets + "mermaid.tiny.js"))
  throw new Error("The build contains the obsolete Mermaid Tiny bundle.");
const workers = webAssets.filter((file) => /^web\/assets\/reading-worker-[\w-]+\.js$/u.test(file));
if (workers.length !== 1) throw new Error("Expected one bundled reading worker.");
for (const file of [...Object.values(entries), ...webAssets]) {
  const info = await lstat(path.join(root, file));
  if (!info.isFile() || info.size === 0)
    throw new Error("Build artifact is not a nonempty regular file: " + file);
}
const html = await readFile(path.join(root, entries.index), "utf8");
if (html.split("__EV_SESSION__").length !== 2)
  throw new Error("Built HTML must contain exactly one session marker.");
const listed = new Set(webAssets);
let hasEntry = false;
for (const reference of builtHtmlAssetReferences(html)) {
  const file = "web" + reference;
  if (!listed.has(file)) throw new Error("Built HTML refers to a missing artifact: " + file);
  if (file.endsWith(".js")) hasEntry = true;
}
if (!hasEntry) throw new Error("Built HTML does not reference a JavaScript entry.");
await writeFile(
  path.join(root, "build-manifest.json"),
  JSON.stringify({ format: 3, entries: { ...entries, worker: workers[0] }, webAssets }) + "\n",
);
