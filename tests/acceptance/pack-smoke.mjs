import { execFileSync, spawn, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { checkDependencyFields } from "../../scripts/dependency-fields.mjs";
import { foregroundOrigin } from "./foreground-smoke.mjs";
import {
  builtViewerEntries,
  inspectBuiltViewerHtml,
  isReadingWorkerAsset,
} from "../../src/server/web-asset-path.ts";
const checkout = fileURLToPath(new URL("../../", import.meta.url));
const windows = process.platform === "win32";
// npm run supplies its own JS entry on both platforms, including a switched Node version in CI.
const npmCli = process.env.npm_execpath ?? "";
function runNpm(args, options) {
  if (path.isAbsolute(npmCli)) return execFileSync(process.execPath, [npmCli, ...args], options);
  if (windows)
    throw new Error("Run npm run test:pack to use npm's JavaScript entry point on Windows.");
  return execFileSync("npm", args, options); // Standalone POSIX invocation.
}

function expectRefused(command, args, diagnostic, message, env = {}) {
  const result = spawnSync(command, args, {
    env: { ...process.env, MIRU_NO_OPEN: "1", ...env },
    encoding: "utf8",
    timeout: 5000,
  });
  if (result.error) throw new Error(message + " CLI did not complete: " + result.error.code);
  if (result.status !== 1 || result.stdout !== "" || !diagnostic(result.stderr))
    throw new Error(message);
}

const requiredFiles = [
  "LICENSE",
  "README.md",
  "package.json",
  "dist/build-manifest.json",
  ...Object.values(builtViewerEntries).map((file) => "dist/" + file),
];

function archivePaths(archive) {
  const files = archive.files.map((file) => file.path);
  const missing = requiredFiles.filter((file) => !files.includes(file));
  if (missing.length > 0) {
    const messages = [`Tarball is missing ${missing.join(", ")}.`];
    if (missing.some((file) => !file.startsWith("dist/")))
      messages.push("Restore the missing project files before packing.");
    if (missing.some((file) => file.startsWith("dist/")))
      messages.push("Run npm run prepack before running the package smoke test.");
    throw new Error(messages.join(" "));
  }
  return files;
}

const directory = await mkdtemp(path.join(os.tmpdir(), "miru-package-"));
const npmCache = path.join(directory, "npm-cache");
let child;
try {
  const pack = [
    "pack",
    "--json",
    "--offline",
    "--no-update-notifier",
    "--ignore-scripts",
    "--cache",
    npmCache,
  ];
  const result = JSON.parse(
    runNpm([...pack, "--pack-destination", directory], { cwd: checkout, encoding: "utf8" }),
  );
  const info = Array.isArray(result) ? result[0] : undefined;
  const filename = info?.filename;
  if (typeof filename !== "string" || !/^\w[\w.+-]*\.tgz$/u.test(filename))
    throw new Error("npm pack did not report a local tarball filename.");
  const tarball = path.join(directory, filename);
  const packedFiles = archivePaths(info);
  // Match the documented global install, but never touch the machine's npm prefix.
  const prefix = path.join(directory, "installation 日本語");
  const globalArgs = [
    "--global",
    "--prefix",
    prefix,
    "--offline",
    "--no-update-notifier",
    "--cache",
    npmCache,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ];
  // npm normally treats engines as advisory. CI must fail if the manifest excludes its runtime.
  runNpm(["install", ...globalArgs, "--engine-strict", "--omit=dev", tarball], {
    cwd: directory,
    stdio: "pipe",
  });
  const root = path.join(prefix, windows ? "" : "lib", "node_modules", "@koumatsumoto", "miru");
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  checkDependencyFields(manifest);
  // Smoke installs with scripts disabled; the documented tarball install must also be inert.
  for (const hook of ["preinstall", "install", "postinstall"]) {
    if (Object.hasOwn(manifest.scripts ?? {}, hook))
      throw new Error("The installed package must not declare a " + hook + " script.");
  }
  if (
    !manifest.bin ||
    Object.keys(manifest.bin).length !== 1 ||
    manifest.bin.miru !== "dist/" + builtViewerEntries.cli
  )
    throw new Error("The installed package must declare only miru for its CLI.");
  const projectLicense = await readFile(new URL("../../LICENSE", import.meta.url), "utf8");
  if (
    manifest.license !== "0BSD" ||
    !projectLicense.trim() ||
    (await readFile(path.join(root, "LICENSE"), "utf8")) !== projectLicense
  )
    throw new Error("Packed 0BSD license is missing or does not match the project license.");
  const bin = windows ? prefix : path.join(prefix, "bin");
  const extensions = windows ? ["", ".cmd", ".ps1"] : [""];
  for (const ext of extensions) {
    if (lstatSync(path.join(bin, "ev" + ext), { throwIfNoEntry: false }))
      throw new Error("The isolated installation must not provide the retired ev command.");
  }
  const help = windows
    ? spawnSync("cmd.exe", ["/d", "/c", ".\\miru.cmd", "--help"], {
        cwd: bin,
        encoding: "utf8",
        timeout: 5000,
      })
    : spawnSync(path.join(bin, "miru"), ["--help"], { encoding: "utf8", timeout: 5000 });
  if (help.status !== 0 || !help.stdout.startsWith("Miru (browser viewer)"))
    throw new Error("Installed miru command did not show the Miru help banner.");
  // Keep direct ownership of the long-running foreground Node process on Windows.
  const installedEntry = path.join(root, "dist", builtViewerEntries.cli);
  const launcher = windows ? process.execPath : path.join(bin, "miru");
  const launcherArgs = windows ? [installedEntry] : [];
  if (windows)
    expectRefused(
      launcher,
      [...launcherArgs, "server"],
      (stderr) => stderr.includes("miru --foreground <path>"),
      "Native Windows must point to the foreground command instead.",
    );
  const missingHome = path.join(directory, "missing-home");
  expectRefused(
    process.execPath,
    [installedEntry, "--foreground"],
    (stderr) => stderr.includes("ホームフォルダを開けません。"),
    "Missing HOME must report an error before printing a viewer URL.",
    { HOME: missingHome, USERPROFILE: missingHome },
  );
  // A valid numeric suffix still means a source line. Do not silently open the literal file.
  const datedFile = path.join(directory, "report:2026");
  if (!windows) await writeFile(datedFile, "literal filename\n");
  expectRefused(
    launcher,
    [...launcherArgs, "--foreground", datedFile],
    (stderr) =>
      stderr.includes("見つかりません") &&
      stderr.includes("miru --foreground -- <path>") === !windows,
    "A missing line target must explain literal POSIX names without opening them.",
  );
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../../scripts/licenses.mjs", import.meta.url)), "--check"],
    {
      cwd: checkout,
      env: { ...process.env, MIRU_BUILD_DIR: path.join(root, "dist") },
      stdio: "inherit",
    },
  );
  const removed = new Set([
    "@mermaid-js/tiny",
    "@shikijs/engine-javascript",
    "@shikijs/langs",
    "@shikijs/primitive",
    "@shikijs/themes",
    "diff",
    "dompurify",
    "marked",
    "pdfjs-dist",
    "tm-grammars",
    "tm-themes",
  ]);
  if (Object.keys(manifest.devDependencies ?? {}).some((name) => removed.has(name)))
    throw new Error("Packed manifest has obsolete development dependencies.");
  if (
    info.files.some((file) =>
      /(?:^|\/)(?:packages|node_modules)\/|\/(?:mermaid\.tiny\.js$|pdf\.worker[^/]*|pdfjs\/|typescript-[^/]*\.js|json-[^/]*\.js)/u.test(
        file.path,
      ),
    )
  )
    throw new Error("Obsolete assets or workspace sources in tarball.");
  const layout = JSON.parse(await readFile(path.join(root, "dist/build-manifest.json"), "utf8"));
  function verifyContents(files) {
    const assets = files.filter((file) => file.startsWith("dist/web/assets/")).sort();
    if (
      files.length !== requiredFiles.length + assets.length ||
      JSON.stringify(assets) !== JSON.stringify(layout.webAssets.map((file) => "dist/" + file))
    )
      throw new Error("Tarball contents do not match the release manifest.");
  }
  if (
    layout.format !== 3 ||
    !layout.entries ||
    Object.hasOwn(layout.entries, "mermaid") ||
    Object.entries(builtViewerEntries).some(([key, file]) => layout.entries[key] !== file)
  )
    throw new Error("Invalid packed layout.");
  const workers = layout.webAssets.filter(isReadingWorkerAsset);
  if (workers.length !== 1 || workers[0] !== layout.entries.worker)
    throw new Error("Expected exactly one reading worker matching the release manifest.");
  verifyContents(packedFiles);
  // Reading the served bytes alone cannot detect a truncated viewer bundle.
  for (const asset of layout.webAssets) {
    if (asset.endsWith(".js"))
      execFileSync(process.execPath, ["--check", path.join(root, "dist", asset)]);
  }
  // Users can pack a previously built checkout. Exercise npm's real inclusion
  // rules with ordinary development leftovers, only inside the isolated install.
  for (const file of [
    "dist/retired-cli-map.txt",
    "dist/cli.d.mts",
    "dist/cli.mjs.map",
    "dist/web/index.html.map",
    ".cache/local-draft.txt",
    "packages/fixture/src/index.ts",
    "tests/fixture.test.ts",
  ]) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "not part of the distributable\n");
  }
  verifyContents(
    archivePaths(JSON.parse(runNpm([...pack, "--dry-run"], { cwd: root, encoding: "utf8" }))[0]),
  );
  const viewRoot = path.join(directory, "view");
  const home = path.join(directory, "home");
  await mkdir(viewRoot);
  await mkdir(home, { mode: 0o700 });
  const fixture = path.join(viewRoot, "sample 日本語.txt");
  const expectedText = "日本語のテキスト\r\nMIRU の配布テスト\r\n";
  await writeFile(fixture, expectedText, "utf8");
  expectRefused(
    launcher,
    [...launcherArgs, "--foreground", viewRoot + ":1-2"],
    (stderr) => stderr.includes("行を指定する場合はテキストファイルを1つ指定してください。"),
    "A line range must refuse an ordinary directory before opening the viewer.",
  );
  // The actual POSIX npm launcher is a symlink; a user's Node options can preserve that
  // path instead of the physical package entry path exposed by the default loader.
  const launch = (...args) =>
    spawn(launcher, [...launcherArgs, "--foreground", ...args], {
      cwd: viewRoot,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        MIRU_NO_OPEN: "1",
        ...(windows ? {} : { NODE_OPTIONS: "--preserve-symlinks-main" }),
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
  for (const [args, expectedFolder, label] of [
    [[], home, "no path"],
    [["."], viewRoot, "dot path"],
  ]) {
    child = launch(...args);
    const url = await foregroundOrigin(child);
    const page = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!page.ok) throw new Error("Packaged HTML unavailable.");
    const initial = await viewerApi(url, await page.text())({ op: "state" });
    if (initial.root?.displayPath !== (await realpath(expectedFolder)) || initial.selected !== null)
      throw new Error(`Packaged CLI opened the wrong folder for ${label}.`);
    await stopViewer(child);
  }
  let viewTarget = fixture;
  if (!windows) {
    expectRefused(
      launcher,
      [...launcherArgs, "--foreground", fixture + "/"],
      (stderr) => stderr.includes("指定したパスにフォルダではない項目があります。"),
      "A POSIX trailing slash must report an existing file where a directory is required.",
    );
    const nested = path.join(viewRoot, "nested");
    const alias = path.join(directory, "view-alias");
    await mkdir(nested);
    await symlink(nested, alias, "dir");
    await writeFile(path.join(directory, path.basename(fixture)), "same name, different file\n");
    // Keep the parent component intact so the filesystem sees it after following the link.
    viewTarget = `${alias}/../${path.basename(fixture)}`;
  }
  child = launch(viewTarget + ":1-2");
  const url = await foregroundOrigin(child);
  const origin = new URL(url).origin;
  const get = (target) => {
    const endpoint = new URL(target, origin);
    if (endpoint.origin !== origin) throw new Error("Packaged resource is not local.");
    return fetch(endpoint, { signal: AbortSignal.timeout(3000), redirect: "error" });
  };
  const response = await get(url);
  if (!response.ok) throw new Error("Packaged HTML unavailable.");
  const html = await response.text();
  const { assetReferences, hasJavaScriptEntry } = inspectBuiltViewerHtml(html);
  if (!hasJavaScriptEntry) throw new Error("Packaged HTML does not reference a JavaScript entry.");
  const assets = new Set(layout.webAssets);
  const references = new Set(assetReferences);
  for (const reference of references) {
    if (!assets.has("web" + reference))
      throw new Error("Packaged HTML refers to an unlisted asset: " + reference);
  }
  const iconSource = await readFile(new URL("../../src/web/miru.svg", import.meta.url));
  let servesMiruIcon = false;
  for (const asset of assets) {
    const resource = asset.slice("web".length);
    const received = await get(resource);
    if (!received.ok) throw new Error("Packaged asset missing: " + asset);
    const bytes = Buffer.from(await received.arrayBuffer());
    if (!bytes.equals(await readFile(path.join(root, "dist", asset))))
      throw new Error("Served asset differs from the installed file: " + asset);
    if (
      references.has(resource) &&
      received.headers.get("content-type") === "image/svg+xml" &&
      bytes.equals(iconSource)
    )
      servesMiruIcon = true;
  }
  if (!servesMiruIcon)
    throw new Error("Packaged HTML must reference the original Miru SVG served as image/svg+xml.");
  const api = viewerApi(url, html);
  const { root: view, selected, diffMode, location } = await api({ op: "state" });
  if (selected?.name !== path.basename(fixture))
    throw new Error("Packaged CLI did not select the fixture file.");
  if (location?.from !== 1 || location.to !== 2)
    throw new Error("Packaged CLI did not open the requested inclusive line range.");
  if ((await api({ op: "state" })).location !== undefined)
    throw new Error("Packaged CLI repeated the one-time line range.");
  const content = await api({
    op: "read",
    id: selected.id,
    context: { root: view.displayPath, selected: selected.id, diffMode },
  });
  if (content.mime !== "text/plain" || content.binary !== false || content.text !== expectedText)
    throw new Error("Packaged CLI did not return the original UTF-8 text from the requested path.");

  if (windows) {
    // Typical Windows directories retain their new spelling after an external case-only rename.
    const original = path.join(viewRoot, "Notes");
    const renamed = path.join(viewRoot, "NOTES");
    const temporary = path.join(viewRoot, "notes-transition");
    const nested = path.join(original, "Child");
    await mkdir(nested, { recursive: true });
    const tab = await api({ op: "state", target: nested });
    await rename(original, temporary);
    await rename(temporary, renamed);
    const parent = await api({
      op: "parent",
      context: { root: tab.root.displayPath, selected: null, diffMode: tab.diffMode },
    });
    if (parent.root?.displayPath !== (await realpath(renamed)) || parent.selected !== null)
      throw new Error(
        "The packaged CLI could not open the canonical parent after its spelling changed.",
      );
  }

  const renderer = await get(url + "/renderer/mermaid");
  if (renderer.status !== 404) throw new Error("Obsolete Mermaid renderer route is still served.");
  const saved = await api({ op: "set-theme", theme: "dark" });
  const settings = path.join(home, ".miru", "settings.json");
  const expectedSettings = await readFile(settings);
  if (saved.theme !== "dark" || JSON.parse(expectedSettings.toString("utf8")).theme !== "dark")
    throw new Error("The installed CLI did not persist its theme in the fixture home.");
  await stopViewer(child);
  // Windows terminates the child directly; only POSIX exercises the Ctrl+C handler.
  if (!windows && child.exitCode !== 0)
    throw new Error(
      `Packaged CLI did not exit cleanly on SIGINT: ${child.signalCode ?? child.exitCode}.`,
    );
  runNpm(["uninstall", ...globalArgs, "@koumatsumoto/miru"], { cwd: directory, stdio: "pipe" });
  for (const filename of [root, ...extensions.map((ext) => path.join(bin, "miru" + ext))]) {
    // Check the link itself; a dangling shim must not look like a successful uninstall.
    if (lstatSync(filename, { throwIfNoEntry: false }))
      throw new Error("Uninstall left part of the installed package in the isolated prefix.");
  }
  if (
    !(await readFile(settings)).equals(expectedSettings) ||
    (await readFile(fixture, "utf8")) !== expectedText
  )
    throw new Error("Uninstall changed the saved theme or the file being viewed.");
  console.log(
    "PASS: offline global install opens HOME, the working folder and the requested range, and serves verified assets; uninstall removes the miru command and retains settings and source.",
  );
} finally {
  try {
    await stopViewer(child);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function viewerApi(url, html) {
  const token = /<meta name="ev-session" content="([a-f0-9]{64})"/u.exec(html)?.[1];
  if (!token) throw new Error("Packaged foreground session unavailable.");
  return async (body) => {
    const response = await fetch(new URL("/api", url), {
      method: "POST",
      headers: { Origin: url, "X-Ev-Session": token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`Packaged ${body.op} failed: HTTP ${response.status}.`);
    return response.json();
  };
}

async function stopViewer(viewer) {
  if (!viewer?.pid || viewer.exitCode !== null || viewer.signalCode !== null) return;
  const exited = once(viewer, "exit");
  // Allow the viewer's 1.5-second write drain to finish before forcing cleanup.
  const escalation = setTimeout(() => viewer.kill("SIGKILL"), 5000);
  try {
    viewer.kill(process.platform === "win32" ? "SIGTERM" : "SIGINT");
    await exited;
  } finally {
    clearTimeout(escalation);
    viewer.stdout.destroy();
  }
}
