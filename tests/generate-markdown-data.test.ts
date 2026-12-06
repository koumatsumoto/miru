import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { gfmExamples, readSource, sourceHashes } from "../scripts/generate-markdown-data.ts";

const markdown = new URL("../packages/markdown/", import.meta.url);
const script = fileURLToPath(new URL("../scripts/generate-markdown-data.ts", import.meta.url));

it("binds each local input's byte checksum to the documented upstream snapshot", () => {
  const entries = [
    ["src/data", "entities.json", "https://html.spec.whatwg.org/entities.json"],
    ["src/data", "CaseFolding.txt", "https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt"],
    ["test/spec", "commonmark.json", "https://spec.commonmark.org/0.31.2/spec.json"],
    ["test/spec", "gfm.html", "https://github.github.com/gfm/"],
  ] as const;
  expect(Object.keys(sourceHashes)).toHaveLength(entries.length);
  for (const [dir, name, url] of entries) {
    const text = readFileSync(new URL(dir + "/SOURCES.md", markdown), "utf8");
    const after = text.split("](" + url + ")")[1];
    expect(after?.match(/^(?:\s*\|\s*|\s+SHA-256\s+)([0-9a-f]{64})\b/u)?.[1]).toBe(
      sourceHashes[name],
    );
  }

  const dir = mkdtempSync(join(tmpdir(), "miru-markdown-source-"));
  try {
    const original = "input\r\n";
    const digest = createHash("sha256").update(original).digest("hex");
    const file = join(dir, "source");
    writeFileSync(file, original);
    expect(readSource(dir, "source", digest)).toBe(original);
    writeFileSync(file, "input\n");
    expect(() => readSource(dir, "source", digest)).toThrow("source: expected SHA-256");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("extracts numbered GFM examples, not prose code snippets, preserving their text", () => {
  const html = `<h2><span class="number">2.2</span> Tabs</h2>
<code class="language-markdown">not a numbered example</code>
<div class="example" id="example-1">
<div class="column"><pre><code class="language-markdown">→foo→baz→→bim
</code></pre></div>
<div class="column"><pre><code class="language-html">&lt;pre&gt;&lt;code&gt;foo→baz→→bim
&lt;/code&gt;&lt;/pre&gt;
</code></pre></div></div>`;
  const first: unknown = JSON.parse(
    readFileSync(new URL("test/spec/gfm.json", markdown), "utf8"),
  )[0];
  expect(gfmExamples(html)).toEqual([first]);
  expect(() => gfmExamples(html.slice(0, html.indexOf('class="language-html"')))).toThrow(
    "Incomplete GFM example 1",
  );
});

it("requires exactly one local source directory before attempting to read or write files", () => {
  for (const args of [[], ["missing-input", "extra-output"]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe("Usage: generate-markdown-data.ts <source-directory>");
  }
});
