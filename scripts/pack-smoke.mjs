import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
const directory = await mkdtemp(path.join(os.tmpdir(), "ev-package-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
let child;
try {
  const info = JSON.parse(
    execFileSync(npm, ["pack", "--json", "--ignore-scripts"], { encoding: "utf8" }),
  )[0];
  const tarball = path.resolve(info.filename);
  try {
    const install = path.join(directory, "install");
    execFileSync(
      npm,
      [
        "install",
        "--prefix",
        install,
        "--omit=dev",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        tarball,
      ],
      { stdio: "pipe" },
    );
    const root = path.join(install, "node_modules", "@koumatsumoto", "miru");
    const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    if (manifest.bin.miru !== "dist/cli.mjs" || manifest.bin.ev !== "dist/cli.mjs")
      throw new Error("MIRU or compatibility CLI alias is missing.");
    if (
      !execFileSync(process.execPath, [path.join(root, "dist", "cli.mjs"), "--help"], {
        encoding: "utf8",
      }).includes("MIRU")
    )
      throw new Error("Packaged CLI help unavailable.");
    const licenses = await readFile(path.join(root, "dist", "THIRD_PARTY_LICENSES.txt"), "utf8");
    if (!licenses.includes("@mermaid-js/tiny")) throw new Error("Bundled Mermaid license missing.");
    for (const notice of ["WHATWG", "Unicode", "diff", "Mermaid"]) {
      if (!licenses.includes(notice)) throw new Error("Bundled attribution missing: " + notice);
    }
    for (const filename of [
      "marked-16.3.0.txt",
      "dompurify-3.4.17-apache-2.0.txt",
      "dompurify-3.4.17-mpl-2.0.txt",
      "lodash-4.18.1.txt",
      "babel-helpers-7.29.10.txt",
    ]) {
      const license = await readFile(
        new URL("../licenses/mermaid-tiny/" + filename, import.meta.url),
        "utf8",
      );
      if (!licenses.includes(license))
        throw new Error("Embedded Mermaid license missing: " + filename);
    }
    const removed = new Set([
      "@shikijs/engine-javascript",
      "@shikijs/langs",
      "@shikijs/primitive",
      "@shikijs/themes",
      "dompurify",
      "marked",
      "pdfjs-dist",
      "tm-grammars",
      "tm-themes",
    ]);
    if (
      Object.keys(manifest.dependencies ?? {}).length ||
      Object.keys(manifest.devDependencies ?? {}).some((name) => removed.has(name))
    )
      throw new Error("Packed manifest has unexpected dependencies.");
    if (
      info.files.some((file) =>
        /(?:^|\/)(?:packages|node_modules)\/|\/(?:pdf\.worker[^/]*|pdfjs\/|typescript-[^/]*\.js|json-[^/]*\.js)/u.test(
          file.path,
        ),
      )
    )
      throw new Error("Obsolete assets or workspace sources in tarball.");
    const layout = JSON.parse(await readFile(path.join(root, "dist/build-manifest.json"), "utf8"));
    if (layout.format !== 2 || !layout.webAssets.includes(layout.entries.worker))
      throw new Error("Invalid packed layout.");
    const viewRoot = path.join(directory, "view");
    await mkdir(viewRoot);
    child = spawn(
      process.execPath,
      [path.join(root, "dist", "cli.mjs"), "--foreground", viewRoot],
      {
        env: { ...process.env, EV_NO_OPEN: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const url = await Promise.race([
      new Promise((resolve, reject) => {
        let output = "";
        child.stdout.on("data", (data) => {
          output += data.toString();
          const match = output.match(/http:\/\/localhost:\d+/u);
          if (match) resolve(match[0]);
        });
        child.once("exit", () => reject(new Error("Packaged CLI exited before startup.")));
      }),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Packaged CLI startup timed out.")), 10000);
        timer.unref();
      }),
    ]);
    const response = await fetch(url);
    if (!response.ok) throw new Error("Packaged HTML unavailable.");
    const html = await response.text();
    const renderer = await fetch(url + "/renderer/mermaid");
    if (!renderer.ok || !(await renderer.text()).includes('globalThis["mermaid"]'))
      throw new Error("Bundled offline Mermaid renderer missing.");
    for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/gu)) {
      if (!(await fetch(url + match[1])).ok) throw new Error("Packaged asset missing.");
    }
    for (const asset of layout.webAssets) {
      if (!(await fetch(url + "/" + asset.replace(/^web\//u, ""))).ok)
        throw new Error("Packaged asset missing: " + asset);
    }
    console.log(
      "PASS: packed CLI installed without runtime dependencies; HTML, assets, worker and licenses present.",
    );
  } finally {
    await rm(tarball, { force: true });
  }
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGINT");
    await exited;
  }
  await rm(directory, { recursive: true, force: true });
}
