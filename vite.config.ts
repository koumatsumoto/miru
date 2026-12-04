import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import manifest from "./package.json";
import { checkoutEnvironment } from "./src/server/git-environment";
const outDir = path.resolve(
  process.env["MIRU_BUILD_DIR"] ?? fileURLToPath(new URL("./dist", import.meta.url)),
);
export function buildRevision(root: string): string {
  try {
    const [prefix, revision, ...extra] = execFileSync(
      "git",
      ["rev-parse", "--show-prefix", "--short=8", "HEAD"],
      {
        cwd: root,
        env: checkoutEnvironment(),
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      },
    )
      .trimEnd()
      .split(/\r?\n/u);
    // A source archive nested in another checkout does not inherit its revision.
    return prefix === "" && extra.length === 0 ? (revision ?? "") : "";
  } catch {
    return "";
  }
}

const revision = buildRevision(fileURLToPath(new URL(".", import.meta.url)));
export default defineConfig({
  root: "src/web",
  // Ship viewer assets through explicit references, not an implicit public directory.
  publicDir: false,
  // Unicode table keys are data, not identifiers in the target JavaScript engine.
  json: { namedExports: false },
  define: {
    __MIRU_VERSION__: JSON.stringify(`v${manifest.version}${revision ? ` · ${revision}` : ""}`),
  },
  worker: {
    format: "es",
    rolldownOptions: { output: { entryFileNames: "assets/reading-worker-[hash].js" } },
  },
  build: {
    outDir: path.join(outDir, "web"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    // The viewer directly loads its page and module worker; no legacy preload fetcher is needed.
    modulePreload: { polyfill: false },
  },
  pack: {
    entry: ["src/cli.ts"],
    outDir,
    format: "esm",
    platform: "node",
    target: "node24",
    clean: false,
    dts: false,
    sourcemap: false,
  },
  test: {
    root: ".",
    include: ["tests/**/*.test.ts", "packages/*/test/**/*.test.ts"],
    testTimeout: 15000,
  },
  lint: {
    ignorePatterns: ["dist/**", "node_modules/**"],
    categories: { correctness: "error" },
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-unsafe-finally": "error",
      "typescript/ban-ts-comment": [
        "error",
        { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
      ],
      "typescript/no-explicit-any": "error",
    },
  },
  fmt: { ignorePatterns: ["dist/**", "node_modules/**", "package-lock.json"] },
});
