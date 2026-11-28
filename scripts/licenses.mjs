import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const output = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const data = "packages/markdown/src/data/";
const [sources, unicode] = await Promise.all(
  ["SOURCES.md", "UNICODE-LICENSE.txt"].map((name) => readFile(data + name, "utf8")),
);
await mkdir(output, { recursive: true });
await writeFile(
  path.join(output, "THIRD_PARTY_LICENSES.txt"),
  "# Bundled third-party data notices\n\n" + sources + "\n" + unicode,
);
