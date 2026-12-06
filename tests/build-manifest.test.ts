import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

const buildManifest = fileURLToPath(new URL("../scripts/build-manifest.mjs", import.meta.url));
const packSmoke = fileURLToPath(new URL("acceptance/pack-smoke.mjs", import.meta.url));
const outputs = [
  "cli.mjs",
  "web/index.html",
  "THIRD_PARTY_LICENSES.txt",
  "web/assets/z-reader.css",
  "web/assets/reading-worker-Test_9.js",
  "web/assets/chunks/reader.js",
];

const sessionMarker = '<meta name="ev-session" content="__EV_SESSION__">';
const builtHtml =
  sessionMarker +
  '<script type="module" src="/assets/chunks/reader.js"></script><link rel="stylesheet" href="/assets/z-reader.css">';

it.each([
  ["missing metadata", [{ files: [] }], "npm pack did not report a local tarball filename."],
  [
    "malformed metadata",
    [{ files: [], filename: 123 }],
    "npm pack did not report a local tarball filename.",
  ],
  [
    "a valid filename but missing files",
    [{ files: [], filename: "miru-test.tgz" }],
    "Tarball is missing",
  ],
  [
    "a filename with version build metadata but missing files",
    [{ files: [], filename: "miru-test-1.0.0+local.42.tgz" }],
    "Tarball is missing",
  ],
] as const)("cleans the smoke-test staging directory after %s", (_name, report, diagnostic) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-pack-stage-"));
  try {
    const temp = path.join(root, "temp");
    mkdirSync(temp);
    const untouched = path.join(temp, "existing-file.txt");
    writeFileSync(untouched, "not part of the package test\n");
    const npm = path.join(root, "npm.cjs");
    writeFileSync(
      npm,
      `const { join } = require("node:path");
const { writeFileSync } = require("node:fs");
const destination = process.argv[process.argv.indexOf("--pack-destination") + 1];
writeFileSync(join(destination, "miru-test.tgz"), "uninstalled fixture");
console.log(${JSON.stringify(JSON.stringify(report))});`,
    );
    const result = spawnSync(process.execPath, [packSmoke], {
      cwd: root,
      encoding: "utf8",
      timeout: 4000,
      env: {
        ...process.env,
        TMPDIR: temp,
        TMP: temp,
        TEMP: temp,
        npm_execpath: npm,
      },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(diagnostic);
    expect(readdirSync(temp)).toEqual(["existing-file.txt"]);
    expect(readFileSync(untouched, "utf8")).toBe("not part of the package test\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Mutation {
  extraAssets?: string[];
  missing?: string;
  directory?: string;
  empty?: string;
  html?: string;
  previous?: string;
  assetLink?: "file" | "dir" | "assets";
}

function generate({
  extraAssets = [],
  missing,
  directory,
  empty,
  html = builtHtml,
  previous,
  assetLink,
}: Mutation = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-build-manifest-"));
  try {
    for (const output of [...outputs, ...extraAssets]) {
      if (output === missing) continue;
      const target = path.join(root, output);
      mkdirSync(path.dirname(target), { recursive: true });
      if (output === directory) mkdirSync(target);
      else
        writeFileSync(
          target,
          output === empty ? "" : output === "web/index.html" ? html : "fixture\n",
        );
    }
    if (assetLink) {
      const assets = path.join(root, "web/assets");
      if (assetLink === "assets") {
        renameSync(assets, path.join(root, "web/built-assets"));
        symlinkSync("built-assets", assets, "dir");
      } else {
        symlinkSync(
          assetLink === "file" ? "chunks/reader.js" : "chunks",
          path.join(assets, "alias"),
          assetLink,
        );
      }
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

it.skipIf(process.platform === "win32").each(["file", "dir", "assets"] as const)(
  "keeps the previous manifest rather than certifying a linked %s in the build output",
  (assetLink) => {
    const result = generate({ assetLink, previous: "previous manifest" });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain(
      assetLink === "assets"
        ? "ordinary directory: web/assets"
        : "not a regular file: web/assets/alias",
    );
    expect(result.manifest).toBe("previous manifest");
  },
);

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

it("certifies its own checkout by default and a caller-selected staging directory explicitly", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-manifest-checkout-"));
  const checkout = path.join(root, "Miru 日本語");
  const caller = path.join(root, "another checkout");
  try {
    for (const source of [
      "scripts/build-manifest.mjs",
      "src/server/web-asset-path.ts",
      "src/server/windows-file-name.ts",
    ]) {
      const target = path.join(checkout, source);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(new URL("../" + source, import.meta.url)));
    }
    for (const project of [checkout, caller]) {
      for (const file of outputs) {
        const target = path.join(project, "dist", file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, file === "web/index.html" ? builtHtml : "fixture");
      }
    }
    const manifest = (project: string) => path.join(project, "dist", "build-manifest.json");
    writeFileSync(manifest(caller), "unrelated manifest");
    const env = { ...process.env };
    delete env["MIRU_BUILD_DIR"];
    const run = (environment: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, [path.join(checkout, "scripts/build-manifest.mjs")], {
        cwd: caller,
        env: environment,
        encoding: "utf8",
      });
    const result = run(env);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(manifest(caller), "utf8")).toBe("unrelated manifest");
    const expected = readFileSync(manifest(checkout), "utf8");
    expect(expected).toContain("reading-worker-Test_9.js");

    const staged = run({ ...env, MIRU_BUILD_DIR: "dist" });
    expect(staged.status, staged.stderr).toBe(0);
    expect(readFileSync(manifest(caller), "utf8")).toBe(expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

it.each(["web/assets/chunks/reader.js", "web/assets/z-reader.css"])(
  "retains the last manifest if the built HTML refers to missing %s",
  (missing) => {
    const result = generate({ missing, previous: "last build" });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain(missing.slice("web".length));
    expect(result.manifest).toBe("last build");
  },
);

it.each(outputs)("does not certify an empty build artifact: %s", (empty) => {
  const result = generate({ empty, previous: "last build" });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain(empty);
  expect(result.manifest).toBe("last build");
});

it("certifies 512 KiB of built HTML but keeps the previous manifest when it grows by one byte", () => {
  const prefix = builtHtml + "<!--";
  const suffix = "-->";
  const bytes = 512 * 1024 - Buffer.byteLength(prefix + suffix);
  const html = prefix + "界".repeat(Math.floor(bytes / 3)) + " ".repeat(bytes % 3) + suffix;
  expect(Buffer.byteLength(html)).toBe(512 * 1024);
  const valid = generate({ html });
  expect(valid.status, valid.error).toBe(0);
  const previous = valid.manifest ?? "";
  expect(previous).toContain("web/index.html");

  const oversized = generate({ html: html + " ", previous });
  expect(oversized.status).not.toBe(0);
  expect(oversized.error).toContain("Built HTML exceeds the 524288-byte limit: web/index.html");
  expect(oversized.manifest).toBe(previous);
});

it.each([
  ["missing", builtHtml.replace(sessionMarker, "")],
  ["duplicate", builtHtml + sessionMarker],
] as const)(
  "retains the last manifest when the built HTML has a %s session marker",
  (_kind, html) => {
    const previous = "previous manifest";
    const result = generate({ html, previous });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain("session marker");
    expect(result.manifest).toBe(previous);
  },
);

it("requires a JavaScript entry in the HTML, not just an unreferenced JavaScript asset", () => {
  const result = generate({
    html: sessionMarker + '<link rel="stylesheet" href="/assets/z-reader.css">',
  });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain("JavaScript");
  expect(result.manifest).toBeUndefined();
});

it.each([
  '<link rel="modulepreload" href="/assets/chunks/reader.js">',
  '<a href="/assets/chunks/reader.js">Reader</a>',
  '<script type="application/json" src="/assets/chunks/reader.js"></script>',
  '<!-- <script type="module" src="/assets/chunks/reader.js"></script> -->',
  '<script type="module" data-src="/assets/chunks/reader.js"></script>',
])("does not give a manifest to a viewer without a runnable JavaScript entry: %s", (markup) => {
  const previous = "previous manifest";
  const result = generate({ html: sessionMarker + markup, previous });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain("JavaScript entry");
  expect(result.manifest).toBe(previous);
});

it.each([
  '<script type="module" crossorigin src="/assets/chunks/reader.js"></script>',
  '<script src="/assets/chunks/reader.js"></script>',
  `<SCRIPT TYPE=module SRC = '/assets/chunks/reader.js'></SCRIPT>`,
  '<script type="module" nomodule src="/assets/chunks/reader.js"></script>',
])(
  "records a real script entry alongside preloaded code and other asset references: %s",
  (entry) => {
    const html =
      sessionMarker +
      '<link rel="modulepreload" href="/assets/chunks/preloaded.js">' +
      '<link rel="stylesheet" href="/assets/z-reader.css">' +
      entry;
    const result = generate({ html, extraAssets: ["web/assets/chunks/preloaded.js"] });
    expect(result.status, result.error).toBe(0);
    expect(result.manifest).toContain("web/assets/chunks/reader.js");
    expect(result.manifest).toContain("web/assets/chunks/preloaded.js");
  },
);

it("keeps inert examples out of the packaged viewer's required asset list", () => {
  const notes = [
    '<!-- <script src="/assets/previous.js"></script> -->',
    `<div data-src="/assets/example.png" title='src="/assets/quoted.js"'></div>`,
    '<textarea><img src="/assets/example.svg"></textarea>',
    '<template><template></template><img src="/assets/uninstantiated.svg"></template>',
    '<a href="/assets/manual.html">Manual</a><div src="/assets/example.js"></div>',
    '<script type="application/json" src="/assets/example.json"></script>',
    '<script nomodule src="/assets/old-browser.js"></script>',
  ];
  const result = generate({ html: notes.join("") + builtHtml });
  expect(result.status, result.error).toBe(0);
  expect(JSON.parse(result.manifest ?? "").webAssets).toContain("web/assets/chunks/reader.js");
});

it.each([
  ['<img src="/assets/missing.svg">', "/assets/missing.svg"],
  ['<link rel="icon" href="/assets/missing.svg">', "/assets/missing.svg"],
  ['<link rel="preload" as="image" href="/assets/missing.svg">', "/assets/missing.svg"],
  [
    '<link rel="stylesheet" href="https://example.invalid/theme.css">',
    "https://example.invalid/theme.css",
  ],
])("requires each resource named by the viewer to be in the package: %s", (tag, reference) => {
  const result = generate({ html: builtHtml + tag, previous: "previous manifest" });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain(reference);
  expect(result.manifest).toBe("previous manifest");
});

it("checks the actual first href of a generated link regardless of quoting or case", () => {
  const missing = "/assets/missing.css";
  const result = generate({
    html:
      builtHtml +
      '<script>const note = "<!--";</script>' +
      `<link rel="stylesheet" HREF = '/assets/missing.css' href="/assets/z-reader.css">`,
    previous: "previous manifest",
  });
  expect(result.status).not.toBe(0);
  expect(result.error).toContain(missing);
  expect(result.manifest).toBe("previous manifest");
});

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

it.each(["missing", "directory"] as const)(
  "keeps the previous build and reports the dependency repair command when the Vite+ entry is %s",
  (entry) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "miru-build-dependency-"));
    try {
      const scripts = path.join(root, "scripts");
      const dist = path.join(root, "dist");
      mkdirSync(scripts, { recursive: true });
      mkdirSync(dist, { recursive: true });
      writeFileSync(
        path.join(scripts, "build.mjs"),
        readFileSync(new URL("../scripts/build.mjs", import.meta.url)),
      );
      const previous = "previous valid build\n";
      const manifest = path.join(dist, "build-manifest.json");
      writeFileSync(manifest, previous);
      if (entry === "directory")
        mkdirSync(path.join(root, "node_modules/vite-plus/bin/vp"), { recursive: true });
      const result = spawnSync(process.execPath, ["scripts/build.mjs", "--package"], {
        cwd: root,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("npm ci --include=dev --include=optional --ignore-scripts");
      expect(result.stderr).not.toContain("Miru build step failed");
      expect(readFileSync(manifest, "utf8")).toBe(previous);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("builds the tarball separately from staged updates and certifies only completed output", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-package-build-"));
  const staged = path.join(root, "staged 日本語");
  const dist = path.join(root, "dist");
  function write(filename: string, contents: string) {
    const target = path.join(root, filename);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }

  try {
    for (const file of [
      "scripts/build.mjs",
      "scripts/build-manifest.mjs",
      "scripts/licenses.mjs",
      "src/server/web-asset-path.ts",
      "src/server/windows-file-name.ts",
    ]) {
      write(file, readFileSync(new URL("../" + file, import.meta.url), "utf8"));
    }
    for (const notice of ["SOURCES.md", "WHATWG-LICENSE.txt", "UNICODE-LICENSE.txt"]) {
      write("packages/markdown/src/data/" + notice, "fixture notice\n");
    }
    write("scripts/VITE-LICENSE.txt", "Vite terms\n");
    const activeMarker = ".cache/miru-builds/active.json";
    const publishedManifest = ".cache/miru-builds/build-active/build-manifest.json";
    const published = [
      [activeMarker, '{"build":"build-active"}\n'],
      [publishedManifest, "previously published manifest\n"],
    ] as const;
    for (const [file, contents] of published) write(file, contents);
    write("node_modules/vite-plus/package.json", '{"type":"module"}');
    const webFiles = outputs.filter((name) => name.startsWith("web/"));
    write(
      "node_modules/vite-plus/bin/vp",
      `import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const output = process.env.MIRU_BUILD_DIR ?? "dist";
const files = process.argv[2] === "pack" ? ["cli.mjs"] : ${JSON.stringify(webFiles)};
const generation = process.env.MIRU_TEST_BUILD_GENERATION;
if (process.argv[2] === "pack" && generation === "incomplete") {
  console.error("Reported compiler error");
  process.exit(1);
}
for (const file of files) {
  const target = path.join(output, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, file === "web/index.html" ? ${JSON.stringify(builtHtml)} : generation);
}`,
    );
    function build(args: string[], generation: string) {
      return spawnSync(process.execPath, ["scripts/build.mjs", ...args], {
        cwd: root,
        env: { ...process.env, MIRU_BUILD_DIR: staged, MIRU_TEST_BUILD_GENERATION: generation },
        encoding: "utf8",
      });
    }

    const update = build([], "staged");
    expect(update.status, update.stderr).toBe(0);
    expect(readFileSync(path.join(staged, "cli.mjs"), "utf8")).toBe("staged");
    expect(existsSync(path.join(dist, "build-manifest.json"))).toBe(false);

    const release = build(["--package"], "release");
    expect(release.status, release.stderr).toBe(0);
    expect(readFileSync(path.join(dist, "cli.mjs"), "utf8")).toBe("release");
    const packed = path.join(dist, "build-manifest.json");
    const stagedManifest = path.join(staged, "build-manifest.json");
    const manifest = readFileSync(packed, "utf8");
    expect(readFileSync(path.join(staged, "cli.mjs"), "utf8")).toBe("staged");

    const failedUpdate = build([], "incomplete");
    expect(failedUpdate.status).toBe(1);
    expect(failedUpdate.stderr).toContain("Miru build step failed: vp pack");
    expect(readFileSync(path.join(staged, "web/assets/chunks/reader.js"), "utf8")).toBe(
      "incomplete",
    );
    expect(readFileSync(path.join(staged, "cli.mjs"), "utf8")).toBe("staged");
    expect(existsSync(stagedManifest)).toBe(false);
    expect(readFileSync(packed, "utf8")).toBe(manifest);

    const recoveredUpdate = build([], "updated");
    expect(recoveredUpdate.status, recoveredUpdate.stderr).toBe(0);
    expect(readFileSync(stagedManifest, "utf8")).toBe(manifest);

    const failedPackage = build(["--package"], "incomplete");
    expect(failedPackage.status).toBe(1);
    expect(failedPackage.stderr).toContain("Reported compiler error");
    expect(failedPackage.stderr).toContain("Miru build step failed: vp pack");
    expect(failedPackage.stderr).toContain(
      "If Vite+ cannot load its native dependencies, keep package-lock.json and run npm ci --include=dev --include=optional --ignore-scripts.",
    );
    expect(readFileSync(path.join(dist, "web/assets/chunks/reader.js"), "utf8")).toBe("incomplete");
    expect(readFileSync(path.join(dist, "cli.mjs"), "utf8")).toBe("release");
    expect(existsSync(packed)).toBe(false);
    expect(readFileSync(stagedManifest, "utf8")).toBe(manifest);
    expect(readFileSync(path.join(staged, "cli.mjs"), "utf8")).toBe("updated");

    const recoveredPackage = build(["--package"], "repacked");
    expect(recoveredPackage.status, recoveredPackage.stderr).toBe(0);
    expect(readFileSync(packed, "utf8")).toBe(manifest);
    expect(readFileSync(path.join(dist, "cli.mjs"), "utf8")).toBe("repacked");
    for (const [file, contents] of published)
      expect(readFileSync(path.join(root, file), "utf8")).toBe(contents);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["web/assets/画面 icon-CNTElF79.svg", "web/assets/font family/regular.woff2"])(
  "rejects a bundled filename the viewer cannot serve: %s",
  (extraAsset) => {
    const result = generate({ extraAssets: [extraAsset], previous: "previous manifest" });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain(extraAsset);
    expect(result.manifest).toBe("previous manifest");
  },
);

it.skipIf(process.platform === "win32")(
  "does not certify bundled asset names that ordinary Windows installs cannot represent",
  () => {
    for (const extraAsset of [
      "web/assets/AuX.svg",
      "web/assets/icons./regular.svg",
      "web/assets/COM1/icons.svg",
    ]) {
      const result = generate({ extraAssets: [extraAsset], previous: "previous manifest" });
      expect(result.status).not.toBe(0);
      expect(result.error).toContain("not portable to Windows: " + extraAsset);
      expect(result.manifest).toBe("previous manifest");
    }
    const ordinary = generate({
      extraAssets: ["web/assets/auxiliary.svg", "web/assets/com10/icons.svg"],
    });
    expect(ordinary.status, ordinary.error).toBe(0);
  },
);

it("does not certify asset names that would collide when installed on Windows", (test) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-asset-casing-"));
  try {
    writeFileSync(path.join(root, "Reader"), "");
    test.skip(existsSync(path.join(root, "reader")), "requires a case-sensitive fixture directory");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const previous = "previous manifest";
  for (const extraAssets of [
    ["web/assets/Reader.js", "web/assets/reader.js"],
    ["web/assets/Reader/first.js", "web/assets/reader/second.js"],
    ["web/assets/Reader/first.js", "web/assets/reader"],
  ]) {
    const result = generate({ extraAssets, previous });
    expect(result.status).not.toBe(0);
    expect(result.error).toContain("would collide on case-insensitive filesystems");
    expect(result.error).toContain("web/assets/Reader");
    expect(result.error).toContain("web/assets/reader");
    expect(result.manifest).toBe(previous);
  }
  const distinct = generate({
    extraAssets: ["web/assets/Reader/first.js", "web/assets/Reader/second.js"],
  });
  expect(distinct.status, distinct.error).toBe(0);
});

function copyNoticeProducer(checkout: string) {
  const producer = path.join(checkout, "scripts", "licenses.mjs");
  mkdirSync(path.dirname(producer), { recursive: true });
  writeFileSync(producer, readFileSync(new URL("../scripts/licenses.mjs", import.meta.url)));
  writeFileSync(path.join(path.dirname(producer), "VITE-LICENSE.txt"), "Vite terms\n");
  return producer;
}

it("uses its own checkout notices even when verifying from a different directory", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-license-checkout-"));
  try {
    const checkout = path.join(root, "Miru 日本語");
    const elsewhere = path.join(root, "Another checkout");
    const producer = copyNoticeProducer(checkout);
    for (const [project, source] of [
      [checkout, "Original notices"],
      [elsewhere, "Unrelated notices"],
    ] as const) {
      const data = path.join(project, "packages", "markdown", "src", "data");
      mkdirSync(data, { recursive: true });
      writeFileSync(path.join(data, "SOURCES.md"), source + "\n");
      writeFileSync(path.join(data, "WHATWG-LICENSE.txt"), "WHATWG terms\n");
      writeFileSync(path.join(data, "UNICODE-LICENSE.txt"), "Unicode terms\n");
    }
    const env = { ...process.env };
    delete env["MIRU_BUILD_DIR"];
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [producer, ...args], {
        cwd: elsewhere,
        env,
        encoding: "utf8",
      });

    const generated = run();
    expect(generated.status, generated.stderr).toBe(0);
    const target = path.join(checkout, "dist", "THIRD_PARTY_LICENSES.txt");
    expect(existsSync(path.join(elsewhere, "dist"))).toBe(false);
    expect(readFileSync(target, "utf8")).toBe(
      "# Bundled third-party notices\n\nOriginal notices\n\nWHATWG terms\n\nUnicode terms\n\nVite terms\n",
    );
    const verified = run("--check");
    expect(verified.status, verified.stderr).toBe(0);
    writeFileSync(target, readFileSync(target, "utf8").replace("Original", "Unrelated"));
    const unrelated = run("--check");
    expect(unrelated.status).not.toBe(0);
    expect(unrelated.stderr).toContain("do not match their sources");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the previous bundled notices when any source notice is blank", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-license-notices-"));
  const source = path.join(root, "packages/markdown/src/data");
  const output = path.join(root, "dist");
  const bundled = path.join(output, "THIRD_PARTY_LICENSES.txt");
  const producer = copyNoticeProducer(root);
  const sources = {
    [path.join(source, "SOURCES.md")]: "Attribution\n",
    [path.join(source, "WHATWG-LICENSE.txt")]: "WHATWG terms\n",
    [path.join(source, "UNICODE-LICENSE.txt")]: "Unicode terms\n",
    [path.join(root, "scripts/VITE-LICENSE.txt")]: "Vite terms\n",
  };
  const generate = () =>
    spawnSync(process.execPath, [producer], {
      cwd: root,
      env: { ...process.env, MIRU_BUILD_DIR: output },
      encoding: "utf8",
    });
  try {
    mkdirSync(source, { recursive: true });
    for (const filename of Object.keys(sources)) {
      for (const [name, contents] of Object.entries(sources)) writeFileSync(name, contents);
      const valid = generate();
      expect(valid.status, valid.stderr).toBe(0);
      const previous = readFileSync(bundled, "utf8");
      expect(previous).toBe(
        "# Bundled third-party notices\n\n" + Object.values(sources).join("\n"),
      );
      for (const blank of ["", " \n\t"]) {
        writeFileSync(filename, blank);
        const invalid = generate();
        expect(invalid.status).not.toBe(0);
        expect(invalid.stderr).toContain(path.basename(filename));
        expect(readFileSync(bundled, "utf8")).toBe(previous);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("verifies the exact installed notices without repairing a missing or stale package", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-installed-notices-"));
  const source = path.join(root, "packages/markdown/src/data");
  const output = path.join(root, "installed/dist");
  const target = path.join(output, "THIRD_PARTY_LICENSES.txt");
  const producer = copyNoticeProducer(root);
  const check = () =>
    spawnSync(process.execPath, [producer, "--check"], {
      cwd: root,
      env: { ...process.env, MIRU_BUILD_DIR: output },
      encoding: "utf8",
    });
  try {
    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, "SOURCES.md"), "出典\n");
    writeFileSync(path.join(source, "WHATWG-LICENSE.txt"), "BSD terms\n");
    writeFileSync(path.join(source, "UNICODE-LICENSE.txt"), "Terms\n");
    expect(check().status).not.toBe(0);
    expect(existsSync(output)).toBe(false);

    mkdirSync(output, { recursive: true });
    const expected = "# Bundled third-party notices\n\n出典\n\nBSD terms\n\nTerms\n\nVite terms\n";
    writeFileSync(target, expected);
    const valid = check();
    expect(valid.status, valid.stderr).toBe(0);
    for (const stale of [
      expected + "Obsolete notice\n",
      expected.replace("BSD terms\n\nTerms", "Terms\n\nBSD terms"),
      expected.replace("出典", ""),
    ]) {
      writeFileSync(target, stale);
      const invalid = check();
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("do not match their sources");
      expect(readFileSync(target, "utf8")).toBe(stale);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("bundles the referenced viewer logo without copying an unused public design asset", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-web-build-"));
  try {
    const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle r="3"/></svg>';
    writeFileSync(path.join(root, "index.html"), '<img src="./reading.svg" alt="Reading">');
    writeFileSync(path.join(root, "reading.svg"), logo);
    mkdirSync(path.join(root, "public", "assets"), { recursive: true });
    writeFileSync(path.join(root, "public", "assets", "retired.svg"), logo);
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../node_modules/vite-plus/bin/vp", import.meta.url)),
        "build",
        root,
        "--config",
        fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
        "--outDir",
        path.join(root, "dist"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const dist = path.join(root, "dist");
    const html = readFileSync(path.join(dist, "index.html"), "utf8");
    const referenced = /src="(\/assets\/reading-[\w-]+\.svg)"/u.exec(html)?.[1];
    if (!referenced) throw new Error("The viewer logo was not emitted as a bundled asset");
    expect(readFileSync(path.join(dist, referenced), "utf8")).toBe(logo);
    expect(existsSync(path.join(dist, "assets", "retired.svg"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
