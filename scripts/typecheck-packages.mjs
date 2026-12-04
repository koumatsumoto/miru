import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
const packages = path.join(root, "packages");
const workspaces = readdirSync(packages, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

for (const workspace of workspaces) {
  const directory = path.join(packages, workspace);
  const files = readdirSync(directory);
  if (!files.includes("package.json")) continue;
  const projects = files.filter((filename) => /^tsconfig(?:\.[\w-]+)*\.json$/u.test(filename));
  if (!projects.includes("tsconfig.json"))
    throw new Error(`Missing TypeScript project: packages/${workspace}/tsconfig.json`);
  for (const project of projects.sort()) {
    const result = spawnSync(
      process.execPath,
      [tsc, "--noEmit", "-p", path.join(directory, project)],
      {
        cwd: root,
        stdio: "inherit",
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      console.error(`TypeScript project failed: packages/${workspace}/${project}`);
      process.exit(result.status ?? 1);
    }
  }
}
