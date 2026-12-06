import { spawn } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(root, process.env.MIRU_BUILD_DIR ?? "dist");
// These checks consume the build rather than producing it. All other scripts
// stay watched, including newly introduced build helpers.
const standaloneChecks = new Set([
  "daemon-smoke.mjs",
  "foreground-smoke.mjs",
  "pack-smoke.mjs",
  "upstream-smoke.mjs",
  "windows-reveal-smoke.mjs",
]);
const sourceDirectories = new Set(["src", "packages", "scripts"]);
const watchers = new Map();
let timer;
let active;
let pending = false;
let stopping = false;

// Only one build may write to the output; fs events and stop requests remain
// responsive while it runs.
function build() {
  pending = false;
  const child = spawn(process.execPath, ["scripts/build.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
  active = child;
  child.once("error", (error) => {
    if (!stopping) console.error(error.message);
  });
  child.once("close", (status) => {
    active = undefined;
    if (stopping) return;
    if (status !== 0) console.error("Miru build failed; watching for the next edit.");
    if (pending) scheduleBuild();
  });
}

function scheduleBuild() {
  pending = true;
  if (active || stopping) return;
  clearTimeout(timer);
  timer = setTimeout(build, 100);
}

function onChange(directory, event, filename) {
  const relative = filename?.split(path.sep).join("/");
  if (directory === "" && event === "rename") {
    // A recursive watch may remain tied to the old directory after it is replaced.
    if (!relative) {
      for (const source of sourceDirectories) attachWatch(source);
      scheduleBuild();
      return;
    }
    if (sourceDirectories.has(relative)) {
      attachWatch(relative);
      scheduleBuild();
      return;
    }
  }
  if (
    directory === "" &&
    relative &&
    !/^(?:package\.json|vite\.config\.ts|tsconfig\.json)$/u.test(relative)
  )
    return;
  if (
    directory === "scripts" &&
    relative &&
    standaloneChecks.has(relative.replace(/(?:~|\.(?:save|tmp))$/u, ""))
  )
    return;
  if (
    directory === "packages" &&
    relative &&
    // A removed workspace can emit only a rename for its directory, not for its files.
    !(event === "rename" && !relative.includes("/")) &&
    !/^[^/]+\/(?:src(?:\/|$)|(?:package|tsconfig)\.json$)/u.test(relative)
  )
    return;
  if (filename) {
    const file = path.resolve(root, directory, filename);
    if (file === output || file.startsWith(output + path.sep)) return;
  }
  scheduleBuild();
}

function attachWatch(directory) {
  watchers.get(directory)?.close();
  watchers.delete(directory);
  let watcher;
  try {
    watcher = watch(path.join(root, directory), { recursive: directory !== "" }, (event, file) => {
      if (watchers.get(directory) === watcher) onChange(directory, event, file);
    });
  } catch (error) {
    // The parent watch will try again if a temporarily missing input is restored.
    if (directory && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
    throw error;
  }
  watchers.set(directory, watcher);
  watcher.on("error", (error) => {
    if (watchers.get(directory) !== watcher) return;
    // Windows can report that the watched directory was deleted as EPERM.
    const vanished =
      error.code === "ENOENT" || (process.platform === "win32" && error.code === "EPERM");
    if (!directory || !vanished) throw error;
    watcher.close();
    watchers.delete(directory);
    scheduleBuild();
  });
}

attachWatch("");
for (const directory of sourceDirectories) attachWatch(directory);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    active?.kill(signal);
  });
build();
