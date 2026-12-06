import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("uses the five library APIs outside the Miru application", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-library-consumer-"));
  try {
    const scope = path.join(root, "node_modules", "@koumatsumoto");
    mkdirSync(scope, { recursive: true });
    const covered: string[] = [];
    for (const name of ["markdown", "highlight", "highlight-markdown", "diff", "diagram"]) {
      const library = path.join(root, "packages", name);
      const source = new URL("../packages/" + name + "/", import.meta.url);
      mkdirSync(library, { recursive: true });
      cpSync(new URL("src", source), path.join(library, "src"), { recursive: true });
      const manifestPath = new URL("package.json", source);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const dependencies = Object.keys({
        ...manifest.dependencies,
        ...manifest.optionalDependencies,
        ...manifest.peerDependencies,
      }).sort();
      expect(dependencies, name).toEqual(
        name === "highlight-markdown"
          ? ["@koumatsumoto/miru-highlight", "@koumatsumoto/miru-markdown"]
          : [],
      );
      covered.push(manifest.name);
      cpSync(manifestPath, path.join(library, "package.json"));
      symlinkSync(library, path.join(scope, "miru-" + name), "junction");
    }
    // The lockfile/devDependencies can still link an omitted workspace. Use npm's
    // registration, not directory discovery, to check this independent consumer.
    const args = [
      "pkg",
      "get",
      "name",
      "--workspaces",
      "--json",
      "--offline",
      "--no-update-notifier",
    ];
    const npmCli =
      process.env["npm_execpath"] ??
      (process.platform === "win32"
        ? path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
        : undefined);
    const registered = spawnSync(
      npmCli ? process.execPath : "npm",
      npmCli ? [npmCli, ...args] : args,
      {
        cwd: new URL("../", import.meta.url),
        timeout: 10_000,
        encoding: "utf8",
      },
    );
    expect(registered.status, registered.error?.message ?? registered.stderr).toBe(0);
    expect(Object.keys(JSON.parse(registered.stdout)).sort()).toEqual(covered.sort());
    // Native Node strips type-only imports. Check the source packages' public types from
    // a separate ESM consumer without the app's DOM libraries or @types/node.
    cpSync(
      new URL("./fixtures/library-consumer.mts", import.meta.url),
      path.join(root, "consumer.mts"),
    );
    writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          lib: ["ES2023"],
          types: [],
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
        },
        files: ["consumer.mts"],
      }),
    );
    const checked = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", "."],
      { cwd: root, encoding: "utf8" },
    );
    expect(checked.status, checked.error?.message ?? checked.stdout + checked.stderr).toBe(0);
    // These source workspaces can be consumed without the application, not installed
    // as npm registry packages. Junctions keep Node's TypeScript sources outside node_modules.
    const usePackages = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        String.raw`
          import assert from "node:assert/strict";
          for (const name of ["document", "window", "OffscreenCanvas"]) {
            Object.defineProperty(globalThis, name, {
              get() { throw new Error("Unexpected browser global access: " + name); },
            });
          }
          const { document, diagram, pureDiagramHasRenderer, diff, inlineDiff, standalone, embeddedNumber } =
            await import("./consumer.mts");
          assert.equal(document.children[0]?.kind, "heading");
          assert.equal(diagram.kind, "flow");
          assert.deepEqual(diagram.nodes.map(node => node.label), ["下書き", "公開"]);
          assert.deepEqual(diff, [
            { value: "same\n" },
            { value: "old\n", removed: true },
            { value: "new\n", added: true },
          ]);
          assert.deepEqual(inlineDiff?.map(part => part.inline?.[0]?.ranges), [
            [{ from: 3, to: 4 }], [{ from: 3, to: 4 }],
          ]);
          assert.deepEqual(standalone, { status: "ok", tokens: [{ from: 0, to: 1, kind: "number" }] });
          assert(embeddedNumber);
          assert(!pureDiagramHasRenderer);
          const browser = await import("@koumatsumoto/miru-diagram/browser");
          assert.equal(typeof browser.renderDiagramPng, "function");
        `,
      ],
      { cwd: root, encoding: "utf8", env: { ...process.env, NODE_PATH: "" } },
    );
    expect(usePackages.status, usePackages.error?.message ?? usePackages.stderr).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
