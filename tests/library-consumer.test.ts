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
          import { parseMarkdown } from "@koumatsumoto/miru-markdown";
          import { createRegistry, tokenize } from "@koumatsumoto/miru-highlight";
          import { javascript, csharp, json, jsonc, python, yaml, gitignore, gitattributes, dotenv, toml, shell, sql, html, xml, css, csv, tsv } from "@koumatsumoto/miru-highlight/languages";
          import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
          import { diffLines, diffLinesWithInlineChanges } from "@koumatsumoto/miru-diff";
          import * as diagram from "@koumatsumoto/miru-diagram";

          assert.equal(parseMarkdown("# A", { dialect: "gfm" }).children[0]?.kind, "heading");
          const toy = {
            id: "toy",
            extensions: [".toy"],
            aliases: ["example"],
            scan(ctx) { ctx.emit(0, 1, "number"); },
          };
          const registry = createRegistry([javascript, markdownLanguage, toy, csharp, json, jsonc, python, yaml, gitignore, gitattributes, dotenv, toml, shell, sql, html, xml, css, csv, tsv]);
          const options = { maxTokens: 100, maxEmbeddedDepth: 1 };
          const standalone = tokenize(registry, registry.forFilename("a.toy"), "1", options);
          assert.deepEqual(standalone, { status: "ok", tokens: [{ from: 0, to: 1, kind: "number" }] });
          const fenced = tokenize(registry, registry.forFence("md"), "~~~example\n1\n~~~", options);
          assert(fenced.tokens?.some(t => t.kind === "number"));
          for (const [fence, filename, snippet] of [
            ["py", "case.pyi", "count = 23"],
            ["yml", "case.yaml", "count: 23"],
          ]) {
            assert.equal(registry.forFence(fence), registry.forFilename(filename));
            for (const [info, source] of [
              [fence, snippet],
              ["md", "~~~" + fence + "\r\n" + snippet + "\r\n~~~"],
            ]) {
              const result = tokenize(registry, registry.forFence(info), source, options);
              assert(result.tokens?.some(t =>
                t.kind === "number" && source.slice(t.from, t.to) === "23"
              ));
            }
          }

          for (const [fence, filename, snippet] of [
            ["gitignore", ".gitignore", "# note"],
            ["gitattributes", ".gitattributes", "*.sh text"],
            ["env", ".env.sample", "MIRU_EXAMPLE='test'"],
            ["toml", "uv.lock", "version = 1"],
            ["bash", "publish.sh", "echo $HOME"],
            ["sql", "store.sql", "SELECT 1"],
            ["html", "sample.htm", "<p id=x>text</p>"],
            ["xml", "fact.xbrl", "<x:value>1</x:value>"],
            ["css", "sample.css", "p { color: #369 }"],
            ["csv", "table.csv", 'a,"b,c",d'],
            ["tsv", "table.tsv", "a\tb"],
          ]) {
            const choice = registry.forFilename(filename);
            assert(choice && choice === registry.forFence(fence), filename);
            assert(tokenize(registry, choice, snippet, options).tokens?.length, filename);
          }

          // The less common reader names work through the portable public subpath too.
          // These checks do not execute the source or import the application's Worker.
          const manifest = '{"name":"日誌🐈","display":"standalone"}';
          assert.equal(JSON.parse(manifest).display, "standalone");
          const project = '{"compilerOptions":{/* setting */ "strict":true}}';
          const schema = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">\r\n'
            + '  <xs:element name="報告" type="xs:string"/>\r\n</xs:schema>';
          const dotenvExample = 'export NAME="項目🐈\r\nnot_a_setting = # text" # note';
          const attributeFile = '[attr]portable text\r\n"日本語🐈.txt" text eol=lf';
          for (const [filename, fence, snippet, expected] of [
            ["Site.WEBMANIFEST", "JSON title", manifest, [["property", '"display"'], ["string", '"standalone"']]],
            ["work/TSCONFIG.JSON", "JSONC title", project, [["comment", "/* setting */"], ["literal", "true"]]],
            ["schema.XSD", "XSD example", schema, [["tag", "xs:element"], ["string", '"報告"']]],
            [".dev.vars.example", "ENV example", dotenvExample, [["property", "NAME"], ["comment", "# note"]]],
            [".GITATTRIBUTES", "gitattributes", attributeFile, [["string", '"日本語🐈.txt"'], ["attribute", "eol"]]],
          ]) {
            const definition = registry.forFilename(filename);
            assert(definition && definition === registry.forFence(fence), filename);
            const byFile = tokenize(registry, definition, snippet, options);
            assert.equal(byFile.status, "ok", filename);
            const ranges = byFile.tokens.map(({ kind, from, to }) => [kind, snippet.slice(from, to)]);
            for (const [kind, text] of expected)
              assert(ranges.some(([k, s]) => k === kind && s === text), filename + ": " + text);
          }
          const strict = tokenize(registry, registry.forFilename("project.webmanifest"), project, options);
          assert.equal(strict.status, "ok");
          assert(!strict.tokens.some(({ kind }) => kind === "comment"));
          for (const name of ["site.webmanifest.bak", "schema.xsd.txt", ".dev.vars"])
            assert.equal(registry.forFilename(name), undefined, name);

          const csharpSource = "// 🐈\r\npublic record /* note */ class Reader(int Count);";
          const csharpFile = registry.forFilename("C:\\work\\Script.CSX");
          assert.equal(csharpFile, csharp);
          assert.equal(registry.forFence("C# example"), csharpFile);
          assert.equal(registry.forFilename("Script.CSX.bak"), undefined);
          const csharpResult = tokenize(registry, csharpFile, csharpSource, options);
          assert.equal(csharpResult.status, "ok");
          for (const word of ["record", "class"]) {
            const from = csharpSource.indexOf(word);
            assert(csharpResult.tokens.some(t =>
              t.kind === "keyword" && t.from === from && t.to === from + word.length
            ), word);
          }

          assert.deepEqual(diffLines("same\nold\n", "same\nnew\n", () => false), [
            { value: "same\n" },
            { value: "old\n", removed: true },
            { value: "new\n", added: true },
          ]);
          assert.deepEqual(diffLinesWithInlineChanges("表示: 👩‍🔧\n", "表示: 👨‍🔧\n"), [
            { value: "表示: 👩‍🔧\n", removed: true, inline: [{ line: 0, ranges: [{ from: 4, to: 9 }] }] },
            { value: "表示: 👨‍🔧\n", added: true, inline: [{ line: 0, ranges: [{ from: 4, to: 9 }] }] },
          ]);

          // The portable entry point parses without the browser leaf. Importing
          // that leaf is also inert; Canvas is used only when the renderer is called.
          const flow = diagram.parseDiagram("flowchart LR\nA[下書き] --> B[公開]");
          assert.equal(flow.kind, "flow");
          assert.deepEqual(flow.nodes.map(node => node.label), ["下書き", "公開"]);
          for (const [source, kind] of [
            ["sequenceDiagram\nA->>B: hello", "sequence"],
            ["erDiagram\nShelf", "er"],
            ["classDiagram\nclass Reader", "class"],
            ["stateDiagram-v2\n[*] --> Ready", "state"],
            ['pie\n"ready": 1', "pie"],
            ["timeline\n2027 : ready", "timeline"],
          ]) assert.equal(diagram.parseDiagram(source).kind, kind);
          assert(!Object.hasOwn(diagram, "renderDiagramPng"));
          for (const name of ["document", "window", "OffscreenCanvas"]) {
            Object.defineProperty(globalThis, name, {
              get() { throw new Error("Unexpected browser global access: " + name); },
            });
          }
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
