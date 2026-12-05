import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

const checker = fileURLToPath(new URL("../scripts/check-package-boundaries.mjs", import.meta.url));
const diagramManifest = {
  name: "@example/diagram",
  version: "0.0.0",
  exports: { ".": "./src/index.ts", "./browser": "./src/browser.ts" },
  dependencies: { "@example/text": "0.0.0" },
};
const fixture: Record<string, string> = {
  "package.json": JSON.stringify({ name: "app", workspaces: ["packages/*"] }),
  "src/cli.ts": 'import "./server/server.js"; import "./shared/example.js";',
  "src/server/server.ts":
    'import { sep } from "node:path"; export { marker } from "../shared/example.js";',
  "src/shared/example.ts": 'export const marker = "example";',
  "src/web/view.ts": `
    import { label } from "@example/diagram";
    import { paint } from "@example/diagram/browser";
    export type Marker = typeof import("../shared/example.js").marker;
    new Worker(new URL("./reader.ts", import.meta.url), { type: "module" });
  `,
  "src/web/reader.ts": 'import { label } from "@example/diagram";',
  "packages/text/package.json": JSON.stringify({
    name: "@example/text",
    version: "0.0.0",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/text/src/index.ts": 'export const text = "example";',
  "packages/diagram/package.json": JSON.stringify(diagramManifest),
  "packages/diagram/src/index.ts": 'export { text as label } from "@example/text";',
  "packages/diagram/src/browser.ts": 'export { label as paint } from "./index.ts";',
};

function run(overrides: Record<string, string> = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), "miru-layer-fixture-"));
  try {
    for (const [file, source] of Object.entries({ ...fixture, ...overrides })) {
      const target = path.join(base, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    return spawnSync(process.execPath, [checker, base], { encoding: "utf8" });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

it("discovers first-party workspaces and accepts their public entries in the correct layers", () => {
  const result = run();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it("accepts adjacent type-only files and a declared workspace's public types", () => {
  const result = run({
    "packages/text/src/index.ts": `
      export const text = "example";
      export interface Range { from: number; to: number; }
    `,
    "packages/diagram/src/index.ts": `
      export { text as label } from "@example/text";
      export type { Preview } from "./model.js";
    `,
    "packages/diagram/src/model.ts": `
      import type { Span } from "./span.js";
      export type Preview = { source: Span };
    `,
    "packages/diagram/src/span.d.ts": `
      import type { Range } from "@example/text";
      export interface Span extends Range { kind: "diagram"; }
    `,
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it.each([
  [
    "src/web/view.ts",
    'import { sep } from "node:path";',
    "imports a Node builtin outside CLI/Server",
  ],
  ["src/server/server.ts", 'export * from "../web/view.js";', "crosses layer boundary"],
  [
    "src/cli.ts",
    'import { label } from "@example/diagram";',
    "imports an unavailable workspace entry",
  ],
  [
    "src/shared/example.ts",
    'export type View = import("../web/view.js").View;',
    "crosses layer boundary",
  ],
  [
    "src/web/view.ts",
    'import { text } from "@example/text/private";',
    "imports an unavailable module",
  ],
  ["src/web/view.ts", 'import("../../packages/text/src/index.ts");', "crosses layer boundary"],
  [
    "src/web/view.ts",
    'new Worker(new URL("../server/server.ts", import.meta.url));',
    "crosses layer boundary",
  ],
  [
    "src/web/view.ts",
    'new SharedWorker(new URL("../server/server.ts", import.meta.url));',
    "crosses layer boundary",
  ],
  [
    "src/web/view.ts",
    'const modules = import.meta.glob("../server/*.ts");',
    "declares implicit module entries",
  ],
  ["src/cli.extra.ts", "export const extra = 0;", "has no application layer"],
  ["src/web/layer.js", 'const mod = require("path");', "imports a Node builtin outside CLI/Server"],
  [
    "src/web/view.ts",
    "const load = (name: string) => import(name);",
    "requires a literal module specifier",
  ],
  ["src/application.ts", "export const extra = 0;", "has no application layer"],
  [
    "packages/text/src/index.ts",
    'export * from "../../../src/shared/example.ts";',
    "crosses layer boundary",
  ],
  [
    "packages/text/src/index.ts",
    'export * from "@example/diagram";',
    "imports an unavailable workspace entry",
  ],
  [
    "packages/diagram/src/index.ts",
    'export * from "some-package";',
    "imports an unavailable module",
  ],
])("rejects the misplaced reference in %s: %s", (filename, source, reason) => {
  const result = run({ [filename]: source });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(filename + ": " + reason);
});

it.each([
  ["directory", "./src/empty.ts", "packages/text/src/empty.ts/README.txt", "not code"],
  ["declaration", "./src/types.d.ts", "packages/text/src/types.d.ts", "export type Text = string;"],
])("rejects a %s used as a workspace's runtime entry", (_kind, entry, file, contents) => {
  const result = run({
    "packages/text/package.json": JSON.stringify({
      name: "@example/text",
      version: "0.0.0",
      exports: { ".": entry },
    }),
    [file]: contents,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("@example/text must export a literal source entry: .");
});

it.each(["./", "./browser/"])("rejects a public name that Node cannot import: %s", (name) => {
  const result = run({
    "packages/diagram/package.json": JSON.stringify({
      ...diagramManifest,
      exports: { ...diagramManifest.exports, [name]: "./src/browser.ts" },
    }),
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("@example/diagram must export a literal source entry: " + name);
});

function checkTextEntry(entry: string, filename: string = entry) {
  return run({
    "packages/text/package.json": JSON.stringify({
      name: "@example/text",
      version: "0.0.0",
      exports: { ".": entry },
    }),
    ["packages/text/" + path.posix.normalize(filename)]: 'export const text = "example";',
  });
}

it.each([
  "./src/./index.ts",
  "./src/../src/index.ts",
  "./src/node_modules/index.ts",
  "./src/Node_Modules/index.ts",
  "./src/%2e/index.ts",
  "./src/%2E%2e/index.ts",
  "./src/%6eode_modules/index.ts",
  "./src/percent%25.ts",
  "./src/part#fragment.ts",
  "./src/folder\\entry.ts",
])("rejects a target whose URL interpretation is not a literal source path: %s", (entry) => {
  const result = checkTextEntry(entry);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("@example/text must export a literal source entry: .");
});

it.each(["./src/index.ts?view.ts", "./src/in\tdex.ts"])(
  "rejects URL query and whitespace controls rather than resolving them to the existing index",
  (entry) => {
    // Neither '?' nor tab is a Windows filename character.
    const result = checkTextEntry(entry, process.platform === "win32" ? "./src/index.ts" : entry);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("@example/text must export a literal source entry: .");
  },
);

it("accepts spaces, Unicode and a directory whose name only resembles node_modules", () => {
  const result = checkTextEntry("./src/node_modules-tools/公開 入口.ts");
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it("keeps a declared browser adapter out of a pure workspace consumer", () => {
  const result = run({
    "packages/consumer/package.json": JSON.stringify({
      name: "@example/consumer",
      exports: { ".": "./src/index.ts" },
      dependencies: { "@example/diagram": "0.0.0" },
    }),
    "packages/consumer/src/index.ts": 'export * from "@example/diagram/browser";',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "packages/consumer/src/index.ts: imports an unavailable workspace entry",
  );
});

for (const [manifest, reason] of [
  [
    JSON.stringify({ name: "root", optionalDependencies: { "some-package": "1.0.0" } }),
    "root cannot declare optionalDependencies",
  ],
  [
    JSON.stringify({
      name: "@example/text",
      version: "0.0.0",
      exports: { ".": "./src/index.ts" },
      dependencies: { "some-package": "1.0.0" },
    }),
    "declares a non-workspace dependency",
  ],
  [
    JSON.stringify({
      name: "@example/text",
      version: "0.0.0",
      exports: { ".": "./src/index.ts" },
      dependencies: { "@example/diagram": "0.0.0" },
    }),
    "Circular workspace dependencies",
  ],
] as const) {
  it(`reports the workspace graph error: ${reason}`, () => {
    const file = reason.startsWith("root") ? "package.json" : "packages/text/package.json";
    const result = run({ [file]: manifest });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
  });
}

it.each(["bundleDependencies", "bundledDependencies"])(
  "does not let a workspace bundle its declared dependencies via %s",
  (field) => {
    const result = run({
      "packages/diagram/package.json": JSON.stringify({ ...diagramManifest, [field]: true }),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("@example/diagram cannot declare " + field);
  },
);

it("requires declarations of a first-party workspace to resolve to its local version", () => {
  const result = run({
    "packages/diagram/package.json": JSON.stringify({
      ...diagramManifest,
      dependencies: { "@example/text": "1.0.0" },
    }),
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("@example/diagram must pin @example/text to local version 0.0.0");
});

it("also checks first-party entries among the app's development tools", () => {
  const target = "package.json";
  const manifest = { name: "app", workspaces: ["packages/*"] };
  expect(
    run({
      [target]: JSON.stringify({
        ...manifest,
        devDependencies: { "@example/text": "0.0.0", tool: "^1.0.0" },
      }),
    }).status,
  ).toBe(0);
  const result = run({
    [target]: JSON.stringify({
      ...manifest,
      devDependencies: { "@example/text": "^1.0.0", tool: "^1.0.0" },
    }),
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("app must pin @example/text to local version 0.0.0");
});
