import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const fixturePackage = {
  name: "@koumatsumoto/miru",
  version: "0.0.0",
  private: true,
  bin: { miru: "dist/cli.mjs" },
};

type Format = 1 | 2 | 3;

function buildFiles(format: Format, ...extraWebAssets: string[]): Record<string, string> {
  const files: Record<string, string> = {
    "cli.mjs": "// fixture launcher",
    "THIRD_PARTY_LICENSES.txt": "fixture",
    "web/index.html": '<html><script src="/assets/view.js"></script>__EV_SESSION__</html>',
    "web/assets/view.js": "0;",
  };
  for (const asset of extraWebAssets) files[`web/assets/${asset}`] = "fixture";
  const mermaid = "web/assets/mermaid.tiny.js";
  if (format < 3) files[mermaid] = "fixture";
  if (format === 1) {
    files["web/assets/pdf.worker.mjs"] = "fixture";
    for (const directory of ["cmaps", "standard_fonts", "wasm"])
      files[`web/assets/pdfjs/${directory}/data`] = "fixture";
  } else {
    const worker = "web/assets/reading-worker-fixture.js";
    files[worker] = "fixture";
    files["build-manifest.json"] = JSON.stringify({
      format,
      entries: {
        cli: "cli.mjs",
        index: "web/index.html",
        licenses: "THIRD_PARTY_LICENSES.txt",
        worker,
        ...(format === 2 ? { mermaid } : {}),
      },
      webAssets: Object.keys(files)
        .filter((filename) => filename.startsWith("web/assets/"))
        .sort(),
    });
  }
  return files;
}

// Small valid asset set; no build tools, network or OS daemon required.
export async function writeUpdateSources(
  root: string,
  format: Format = 1,
  ...extraWebAssets: string[]
) {
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src/cli.ts"), "// fixture\n");
  await writeFile(path.join(root, "vite.config.ts"), "export default {};\n");
  await writeFile(path.join(root, "package.json"), JSON.stringify(fixturePackage));
  await writeFile(
    path.join(root, "scripts/build.mjs"),
    `import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
const root = process.env.MIRU_BUILD_DIR;
for (const [name, content] of Object.entries(${JSON.stringify(buildFiles(format, ...extraWebAssets))})) {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}`,
  );
}

export async function linkedLauncher(root: string, format: Format = 1) {
  const distribution = path.join(root, "dist");
  for (const [name, data] of Object.entries(buildFiles(format))) {
    const file = path.join(distribution, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  return path.join(distribution, "cli.mjs");
}
