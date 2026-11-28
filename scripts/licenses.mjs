import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const output = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const packages = ["diff", "@mermaid-js/tiny"];
let notices = "# Bundled third-party licenses\n\nThese dependencies are bundled for offline use.\n";
for (const name of packages) {
  const root = `node_modules/${name}`;
  const pkg = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
  let license = "";
  for (const candidate of ["LICENSE", "LICENSE.md", "LICENSE.txt"]) {
    try {
      license = await readFile(`${root}/${candidate}`, "utf8");
      break;
    } catch {}
  }
  if (!license) throw new Error(`Missing license: ${name}`);
  notices += `\n## ${name} ${pkg.version} (${pkg.license})\n\n${license}\n`;
}
const mermaidLicenses = "licenses/mermaid-tiny";
const mermaid = JSON.parse(await readFile("node_modules/@mermaid-js/tiny/package.json", "utf8"));
// The Tiny npm package does not declare the libraries already in its bundle.
// Match these notices to the lockfile for the Mermaid release being distributed.
if (mermaid.version !== "12.3.0")
  throw new Error("Refresh the embedded dependency notices for this Mermaid release.");
notices += "\n## Marked 16.3.0 (embedded in Mermaid Tiny, MIT)\n\n";
notices += await readFile(mermaidLicenses + "/marked-16.3.0.txt", "utf8");
notices += "\n## DOMPurify 3.4.17 (embedded in Mermaid Tiny, Apache-2.0 or MPL-2.0)\n\n";
for (const license of ["apache-2.0", "mpl-2.0"])
  notices +=
    "\n" + (await readFile(mermaidLicenses + "/dompurify-3.4.17-" + license + ".txt", "utf8"));
notices += "\n## lodash-es 4.18.1 (embedded in Mermaid Tiny, MIT)\n\n";
notices += await readFile(mermaidLicenses + "/lodash-4.18.1.txt", "utf8");
notices += "\n## Babel regenerator-runtime helper (embedded via DOMPurify, MIT)\n\n";
notices += await readFile(mermaidLicenses + "/babel-helpers-7.29.10.txt", "utf8");
notices += "\n" + (await readFile("packages/markdown/src/data/SOURCES.md", "utf8"));
notices += "\n" + (await readFile("packages/markdown/src/data/UNICODE-LICENSE.txt", "utf8"));
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "THIRD_PARTY_LICENSES.txt"), notices);
