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
  "pack-smoke.mjs",
  "upstream-smoke.mjs",
  "windows-reveal-smoke.mjs",
]);
const watchers = [];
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

for (const directory of ["", "src", "packages", "scripts"]) {
  watchers.push(
    watch(path.join(root, directory), { recursive: directory !== "" }, (event, file) =>
      onChange(directory, event, file),
    ),
  );
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    active?.kill(signal);
  });
build();
