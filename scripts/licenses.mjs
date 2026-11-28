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
notices +=
  "\n## Mermaid bundle\n\nUpstream notices for embedded dependencies, including Marked and DOMPurify, are retained in web/assets/mermaid.tiny.js.\n";
notices += "\n" + (await readFile("packages/markdown/src/data/SOURCES.md", "utf8"));
notices += "\n" + (await readFile("packages/markdown/src/data/UNICODE-LICENSE.txt", "utf8"));
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "THIRD_PARTY_LICENSES.txt"), notices);
