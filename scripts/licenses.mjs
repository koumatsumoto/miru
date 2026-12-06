import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const mode = process.argv[2];
if (mode !== undefined && mode !== "--check") throw new Error("Usage: licenses.mjs [--check]");
const output = path.resolve(
  process.env.MIRU_BUILD_DIR ?? fileURLToPath(new URL("../dist", import.meta.url)),
);
const inputs = [
  "../packages/markdown/src/data/SOURCES.md",
  "../packages/markdown/src/data/WHATWG-LICENSE.txt",
  "../packages/markdown/src/data/UNICODE-LICENSE.txt",
  "./VITE-LICENSE.txt",
];
const sections = await Promise.all(
  inputs.map(async (name) => {
    const text = await readFile(new URL(name, import.meta.url), "utf8");
    if (!text.trim()) throw new Error("Bundled notice is empty: " + name);
    return text;
  }),
);
const notice = Buffer.from("# Bundled third-party notices\n\n" + sections.join("\n"));
const target = path.join(output, "THIRD_PARTY_LICENSES.txt");
if (mode === "--check") {
  if (!(await readFile(target)).equals(notice))
    throw new Error("Bundled third-party notices do not match their sources.");
} else {
  await mkdir(output, { recursive: true });
  await writeFile(target, notice);
}
