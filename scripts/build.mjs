import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const vp = path.join(root, "node_modules", "vite-plus", "bin", "vp");
const restoreTools = "npm ci --include=dev --include=optional --ignore-scripts";
// npm packs the checkout's dist even when a staged build uses another directory.
const env =
  process.argv[2] === "--package"
    ? { ...process.env, MIRU_BUILD_DIR: path.join(root, "dist") }
    : process.env;
const viteEntry = await stat(vp).catch((error) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
  throw error;
});
if (!viteEntry?.isFile())
  throw new Error(`Vite+ is missing or incomplete in this checkout. Run ${restoreTools} first.`);
await access(vp, constants.R_OK);

// Once an in-place build starts to write, the previous manifest can no longer
// certify these files, even when their names stay the same.
const output = path.resolve(root, env.MIRU_BUILD_DIR ?? "dist");
await rm(path.join(output, "build-manifest.json"), { force: true });

let interrupted = false;

async function run(file, args = []) {
  if (interrupted) return;
  const child = spawn(process.execPath, [file, ...args], {
    cwd: root,
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  // A signal sent only to this launcher must also stop its current build step.
  const stop = (signal) => {
    if (interrupted) return;
    interrupted = true;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    child.kill(signal);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const [status] = await once(child, "exit");
    if (!interrupted && status !== 0) {
      const step = path.basename(file) + (args.length ? " " + args.join(" ") : "");
      const hint =
        file === vp
          ? `\nIf Vite+ cannot load its native dependencies, keep package-lock.json and run ${restoreTools}.`
          : "";
      throw new Error(`Miru build step failed: ${step}${hint}`);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

await run(vp, ["build"]);
await run(vp, ["pack"]);
await run(path.join(root, "scripts", "licenses.mjs"));
await run(path.join(root, "scripts", "build-manifest.mjs"));
