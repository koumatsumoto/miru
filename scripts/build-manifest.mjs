import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const assets = "web/assets/";
const entries = {
  cli: "cli.mjs",
  index: "web/index.html",
  licenses: "THIRD_PARTY_LICENSES.txt",
  worker: "",
};
const webAssets = (await readdir(path.join(root, assets), { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) =>
    path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
  )
  .sort();
if (webAssets.includes(assets + "mermaid.tiny.js"))
  throw new Error("The build contains the obsolete Mermaid Tiny bundle.");
const workers = webAssets.filter((file) => /^web\/assets\/reading-worker-[\w-]+\.js$/u.test(file));
if (workers.length !== 1) throw new Error("Expected one bundled reading worker.");
entries.worker = workers[0];
await writeFile(
  path.join(root, "build-manifest.json"),
  JSON.stringify({ format: 3, entries, webAssets }) + "\n",
);
