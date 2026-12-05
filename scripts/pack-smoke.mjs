import { execFileSync, spawn, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { checkDependencyFields } from "./dependency-fields.mjs";
import {
  builtHtmlAssetReferences,
  hasBuiltJavaScriptEntry,
  isReadingWorkerAsset,
} from "../src/server/web-asset-path.ts";
const checkout = fileURLToPath(new URL("../", import.meta.url));
const windows = process.platform === "win32";
const npmCli = windows ? process.env.npm_execpath : undefined;
if (windows && (!npmCli || !path.isAbsolute(npmCli))) {
  throw new Error("Run npm run test:pack to use npm's JavaScript entry point on Windows.");
}
function runNpm(args, options) {
  return npmCli
    ? execFileSync(process.execPath, [npmCli, ...args], options)
    : execFileSync("npm", args, options);
}

const releaseEntries = {
  cli: "cli.mjs",
  index: "web/index.html",
  licenses: "THIRD_PARTY_LICENSES.txt",
};
const commands = ["miru", "ev"];
const requiredFiles = [
  "LICENSE",
  "README.md",
  "package.json",
  "dist/build-manifest.json",
  ...Object.values(releaseEntries).map((file) => "dist/" + file),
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

const directory = await mkdtemp(path.join(os.tmpdir(), "ev-package-"));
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
    Object.keys(manifest.bin).length !== commands.length ||
    commands.some((name) => manifest.bin[name] !== "dist/" + releaseEntries.cli)
  )
    throw new Error("The installed package must declare exactly miru and ev for its CLI.");
  const projectLicense = await readFile(new URL("../LICENSE", import.meta.url), "utf8");
  if (
    manifest.license !== "0BSD" ||
    !projectLicense.trim() ||
    (await readFile(path.join(root, "LICENSE"), "utf8")) !== projectLicense
  )
    throw new Error("Packed 0BSD license is missing or does not match the project license.");
  const bin = windows ? prefix : path.join(prefix, "bin");
  for (const name of commands) {
    // Exercise npm's actual shims. The Windows command receives only fixed alias names and flags.
    const help = windows
      ? spawnSync("cmd.exe", ["/d", "/c", `.\\${name}.cmd`, "--help"], {
          cwd: bin,
          encoding: "utf8",
          timeout: 5000,
        })
      : spawnSync(path.join(bin, name), ["--help"], { encoding: "utf8", timeout: 5000 });
    if (help.status !== 0 || !help.stdout.startsWith("Miru (browser viewer)"))
      throw new Error(`Installed ${name} command did not show the Miru help banner.`);
  }
  // Keep direct ownership of the long-running foreground Node process on Windows.
  const launcher = windows ? process.execPath : path.join(bin, "miru");
  const launcherArgs = windows ? [path.join(root, "dist", "cli.mjs")] : [];
  if (windows) {
    const resident = spawnSync(launcher, [...launcherArgs, "server"], {
      encoding: "utf8",
      timeout: 5000,
    });
    if (
      resident.status !== 1 ||
      resident.stdout !== "" ||
      !resident.stderr.includes("miru --foreground <path>")
    )
      throw new Error("Native Windows must point to the foreground command instead.");
  }
  const missingHome = path.join(directory, "missing-home");
  const failedLaunch = spawnSync(
    process.execPath,
    [path.join(root, "dist", "cli.mjs"), "--foreground"],
    {
      env: { ...process.env, HOME: missingHome, USERPROFILE: missingHome, MIRU_NO_OPEN: "1" },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  if (
    failedLaunch.status !== 1 ||
    failedLaunch.stdout !== "" ||
    !failedLaunch.stderr.includes("ホームフォルダを開けません。")
  )
    throw new Error("Missing HOME must report an error before printing a viewer URL.");
  // A valid numeric suffix still means a source line. Do not silently open the literal file.
  const datedFile = path.join(directory, "report:2026");
  if (!windows) await writeFile(datedFile, "literal filename\n");
  const missingLineTarget = spawnSync(launcher, [...launcherArgs, "--foreground", datedFile], {
    env: { ...process.env, MIRU_NO_OPEN: "1" },
    encoding: "utf8",
    timeout: 5000,
  });
  if (
    missingLineTarget.status !== 1 ||
    missingLineTarget.stdout !== "" ||
    !missingLineTarget.stderr.includes("見つかりません") ||
    missingLineTarget.stderr.includes("miru --foreground -- <path>") !== !windows
  )
    throw new Error("A missing line target must explain literal POSIX names without opening them.");
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("./licenses.mjs", import.meta.url)), "--check"],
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
    Object.entries(releaseEntries).some(([key, file]) => layout.entries[key] !== file)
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
  const directoryRange = spawnSync(launcher, [...launcherArgs, "--foreground", viewRoot + ":1-2"], {
    env: { ...process.env, MIRU_NO_OPEN: "1" },
    encoding: "utf8",
    timeout: 5000,
  });
  if (
    directoryRange.status !== 1 ||
    directoryRange.stdout !== "" ||
    !directoryRange.stderr.includes("行を指定する場合はテキストファイルを1つ指定してください。")
  )
    throw new Error("A line range must refuse an ordinary directory before opening the viewer.");
  let viewTarget = fixture;
  if (!windows) {
    const suffix = spawnSync(launcher, [...launcherArgs, "--foreground", fixture + "/"], {
      env: { ...process.env, MIRU_NO_OPEN: "1" },
      encoding: "utf8",
      timeout: 5000,
    });
    if (
      suffix.status !== 1 ||
      suffix.stdout !== "" ||
      !suffix.stderr.includes("指定したパスにフォルダではない項目があります。")
    )
      throw new Error(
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
  // The actual POSIX npm alias is a symlink; a user's Node options can preserve that
  // path instead of the physical package entry path exposed by the default loader.
  const viewLauncher = windows ? launcher : path.join(bin, "ev");
  child = spawn(viewLauncher, [...launcherArgs, "--foreground", viewTarget + ":1-2"], {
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
  if (!hasBuiltJavaScriptEntry(html))
    throw new Error("Packaged HTML does not reference a JavaScript entry.");
  const favicon = /<link rel="icon" type="image\/svg\+xml" href="([^"]+)"/u.exec(html)?.[1];
  const brandIcon = /class="brand">\s*<img src="([^"]+)"/u.exec(html)?.[1];
  if (!(html.includes("<title>Miru</title>") && favicon && favicon === brandIcon))
    throw new Error("The Miru header and browser tab must share the brand icon.");
  const assets = new Set(layout.webAssets);
  for (const reference of builtHtmlAssetReferences(html)) {
    if (!assets.has("web" + reference))
      throw new Error("Packaged HTML refers to an unlisted asset: " + reference);
  }
  if (!assets.has("web" + favicon)) throw new Error("Packaged icon is not listed.");
  for (const asset of assets) {
    const resource = asset.slice("web".length);
    const received = await get(resource);
    if (!received.ok) throw new Error("Packaged asset missing: " + asset);
    const bytes = Buffer.from(await received.arrayBuffer());
    if (!bytes.equals(await readFile(path.join(root, "dist", asset))))
      throw new Error("Served asset differs from the installed file: " + asset);
    if (
      resource === favicon &&
      (received.headers.get("content-type") !== "image/svg+xml" ||
        !bytes.equals(await readFile(new URL("../src/web/miru.svg", import.meta.url))))
    )
      throw new Error("The packaged Miru icon did not match its source.");
  }
  const token = /<meta name="ev-session" content="([a-f0-9]{64})"/u.exec(html)?.[1];
  if (!token) throw new Error("Packaged foreground session unavailable.");
  async function api(body) {
    const response = await fetch(new URL("/api", url), {
      method: "POST",
      headers: { Origin: url, "X-Ev-Session": token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`Packaged ${body.op} failed: HTTP ${response.status}.`);
    return response.json();
  }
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
  const extensions = windows ? ["", ".cmd", ".ps1"] : [""];
  for (const filename of [
    root,
    ...commands.flatMap((alias) => extensions.map((ext) => path.join(bin, alias + ext))),
  ]) {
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
    "PASS: offline global install opens the requested range and serves verified assets; uninstall removes both commands and retains settings and source.",
  );
} finally {
  try {
    await stopViewer(child);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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

// The actual startup contract is one complete foreground announcement. Never
// retain subsequent logs or print an unexpected line (it may include a grant).
function foregroundOrigin(viewer) {
  return new Promise((resolve, reject) => {
    const limit = 512;
    const prefix = Buffer.alloc(limit);
    let size = 0;
    const timeout = setTimeout(() => finish(new Error("Packaged CLI startup timed out.")), 10000);
    const invalid = () => finish(new Error("Packaged CLI did not announce a valid local origin."));
    const failed = () => finish(new Error("Packaged CLI failed to start."));
    const exited = () => finish(new Error("Packaged CLI exited before startup."));
    function finish(error, url) {
      clearTimeout(timeout);
      viewer.off("error", failed).off("exit", exited);
      viewer.stdout.off("data", data).off("end", exited);
      viewer.stdout.resume();
      if (error) reject(error);
      else resolve(url);
    }
    function data(chunk) {
      const newline = chunk.indexOf(10);
      const count = newline >= 0 ? newline : chunk.length;
      if (size + count > limit) return invalid();
      chunk.copy(prefix, size, 0, count);
      size += count;
      if (newline < 0) return;
      const match = /^Miru: (http:\/\/localhost:([0-9]{1,5}))\/?\r?$/u.exec(
        prefix.toString("utf8", 0, size),
      );
      if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return invalid();
      finish(undefined, match[1]);
    }
    viewer.once("error", failed).once("exit", exited);
    viewer.stdout.on("data", data).once("end", exited);
  });
}
