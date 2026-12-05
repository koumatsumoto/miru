import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const vp = path.join(root, "node_modules", "vite-plus", "bin", "vp");
// npm packs the checkout's dist even when a staged build uses another directory.
const env =
  process.argv[2] === "--package"
    ? { ...process.env, MIRU_BUILD_DIR: path.join(root, "dist") }
    : process.env;
try {
  await access(vp);
} catch {
  throw new Error(
    "Vite+ is not installed in this checkout. Run npm ci --include=dev --include=optional --ignore-scripts first.",
  );
}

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
    if (!interrupted && status !== 0)
      throw new Error(
        `Miru build step failed: ${path.basename(file)}${args.length ? " " + args.join(" ") : ""}`,
      );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

await run(vp, ["build"]);
await run(vp, ["pack"]);
await run(path.join(root, "scripts", "licenses.mjs"));
await run(path.join(root, "scripts", "build-manifest.mjs"));
