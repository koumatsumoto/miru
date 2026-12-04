import { spawn } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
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

async function run(file, args = []) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd: root,
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  const [status] = await once(child, "exit");
  if (status !== 0)
    throw new Error(
      `Miru build step failed: ${path.basename(file)}${args.length ? " " + args.join(" ") : ""}`,
    );
}

await run(vp, ["build"]);
await run(vp, ["pack"]);
await run(path.join(root, "scripts", "licenses.mjs"));
await run(path.join(root, "scripts", "build-manifest.mjs"));
