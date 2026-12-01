import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

const buildManifest = fileURLToPath(new URL("../scripts/build-manifest.mjs", import.meta.url));
const outputs = [
  "cli.mjs",
  "web/index.html",
  "THIRD_PARTY_LICENSES.txt",
  "web/assets/z-reader.css",
  "web/assets/reading-worker-Test_9.js",
  "web/assets/chunks/reader.js",
];

interface Mutation {
  missing?: string;
  directory?: string;
  previous?: string;
}

function generate({ missing, directory, previous }: Mutation = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-build-manifest-"));
  try {
    for (const output of outputs) {
      if (output === missing) continue;
      const target = path.join(root, output);
      mkdirSync(path.dirname(target), { recursive: true });
      if (output === directory) mkdirSync(target);
      else writeFileSync(target, "fixture\n");
    }
    const manifestPath = path.join(root, "build-manifest.json");
    if (previous !== undefined) writeFileSync(manifestPath, previous);
    const processResult = spawnSync(process.execPath, [buildManifest], {
      encoding: "utf8",
      env: { ...process.env, MIRU_BUILD_DIR: root },
    });
    return {
      status: processResult.status,
      error: processResult.stderr,
      manifest: existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : undefined,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("records the local build entries and sorted assets only after they exist", () => {
  const result = generate();
  expect(result.status, result.error).toBe(0);
  expect(JSON.parse(result.manifest ?? "")).toEqual({
    format: 3,
    entries: {
      cli: "cli.mjs",
      index: "web/index.html",
      licenses: "THIRD_PARTY_LICENSES.txt",
      worker: "web/assets/reading-worker-Test_9.js",
    },
    webAssets: [
      "web/assets/chunks/reader.js",
      "web/assets/reading-worker-Test_9.js",
      "web/assets/z-reader.css",
    ],
  });
});

it.each(["cli.mjs", "web/index.html", "THIRD_PARTY_LICENSES.txt"])(
  "does not write a manifest when the build omits %s",
  (missing) => {
    const result = generate({ missing });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain(path.basename(missing));
    expect(result.manifest).toBeUndefined();
  },
);

it("does not record a directory in place of the built HTML file", () => {
  const result = generate({ directory: "web/index.html" });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain("web/index.html");
  expect(result.manifest).toBeUndefined();
});

it("does not overwrite the previous manifest when the next build is incomplete", () => {
  const previous = (generate().manifest ?? "").replaceAll(
    "reading-worker-Test_9.js",
    "reading-worker-Previous.js",
  );
  expect(previous).toContain("reading-worker-Previous.js");
  const result = generate({ missing: "cli.mjs", previous });
  expect(result.status).not.toBe(0);
  expect(result.manifest).toBe(previous);
});
