import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const output = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const data = "packages/markdown/src/data/";
const [sources, unicode] = await Promise.all(
  ["SOURCES.md", "UNICODE-LICENSE.txt"].map(async (name) => {
    const text = await readFile(data + name, "utf8");
    if (!text.trim()) throw new Error("Bundled data notice is empty: " + name);
    return text;
  }),
);
await mkdir(output, { recursive: true });
await writeFile(
  path.join(output, "THIRD_PARTY_LICENSES.txt"),
  "# Bundled third-party data notices\n\n" + sources + "\n" + unicode,
);
