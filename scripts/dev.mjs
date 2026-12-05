import { spawnSync } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(root, process.env.MIRU_BUILD_DIR ?? "dist");
const watchers = [];
let timer;

// Run the ordinary build to completion, never two writers to the same output.
// Events queued during a build form one follow-up build after edits settle.
function build() {
  const result = spawnSync(process.execPath, ["scripts/build.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) console.error("Miru build failed; watching for the next edit.");
}

function onChange(directory, filename) {
  const relative = filename?.split(path.sep).join("/");
  if (
    directory === "" &&
    relative &&
    !/^(?:package\.json|vite\.config\.ts|tsconfig\.json)$/u.test(relative)
  )
    return;
  if (
    directory === "packages" &&
    relative &&
    !/^[^/]+\/(?:src(?:\/|$)|(?:package|tsconfig)\.json$)/u.test(relative)
  )
    return;
  if (filename) {
    const file = path.resolve(root, directory, filename);
    if (file === output || file.startsWith(output + path.sep)) return;
  }
  clearTimeout(timer);
  timer = setTimeout(build, 100);
}

for (const directory of ["", "src", "packages", "scripts"]) {
  watchers.push(
    watch(path.join(root, directory), { recursive: directory !== "" }, (_event, file) =>
      onChange(directory, file),
    ),
  );
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  });
build();
