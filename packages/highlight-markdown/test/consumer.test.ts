import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, cpSync, symlinkSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";

it("uses all three public entry points outside Miru", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-library-consumer-"));
  try {
    for (const name of ["markdown", "highlight", "highlight-markdown"]) {
      const library = path.join(root, "packages", name);
      mkdirSync(library, { recursive: true });
      cpSync(new URL("../../" + name + "/src", import.meta.url), path.join(library, "src"), {
        recursive: true,
      });
      cpSync(
        new URL("../../" + name + "/package.json", import.meta.url),
        path.join(library, "package.json"),
      );
      const scope = path.join(root, "node_modules", "@koumatsumoto");
      mkdirSync(scope, { recursive: true });
      symlinkSync(library, path.join(scope, "miru-" + name), "junction");
    }
    const usePackages = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import {parseMarkdown} from "@koumatsumoto/miru-markdown"',
          'import {createRegistry, tokenize} from "@koumatsumoto/miru-highlight"',
          'import {javascript} from "@koumatsumoto/miru-highlight/languages"',
          'import {markdownLanguage} from "@koumatsumoto/miru-highlight-markdown"',
          'if(parseMarkdown("# A",{dialect:"gfm"}).children[0]?.kind!=="heading") process.exit(1)',
          'const toy={id:"toy", extensions:[".toy"], aliases:["example"], scan(ctx){ctx.emit(0,1,"number")}}',
          "const registry=createRegistry([javascript,markdownLanguage,toy])",
          "const options={maxTokens:100,maxEmbeddedDepth:1}",
          'const standalone=tokenize(registry,registry.forFilename("a.toy"),"1",options)',
          'const fenced=tokenize(registry,registry.forFence("md"),"~~~example\\n1\\n~~~",options)',
          'if(standalone.tokens?.[0]?.kind!=="number"||!fenced.tokens?.some(t=>t.kind==="number")) process.exit(2)',
        ].join("\n"),
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(usePackages.status, usePackages.stderr).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
