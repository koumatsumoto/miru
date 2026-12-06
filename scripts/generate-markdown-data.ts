// Offline maintainer tool. Only the four pinned upstream snapshots are supported.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const sourceHashes = {
  "commonmark.json": "d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20",
  "gfm.html": "b153d814fdfc8624bb6da7449162c1cd707a637f7d1c1b636eb44b9cf63fa220",
  "entities.json": "d741d877ac77c4194c4ad526b5b4a19aef8dfe411ab840a466891cdbb9f362e6",
  "CaseFolding.txt": "ff8d8fefbf123574205085d6714c36149eb946d717a0c585c27f0f4ef58c4183",
};

export function readSource(directory: string, name: string, expected: string) {
  const bytes = readFileSync(join(directory, name));
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw new Error(`${name}: expected SHA-256 ${expected}, got ${actual}`);
  return bytes.toString("utf8");
}

const markupEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
function visibleText(html: string) {
  // Inside these pinned headings and examples, markup formats the numbered links and spaces.
  // Strip it before decoding so a literal example such as &lt;b&gt; remains text.
  return html
    .replace(/<[^>]*>/gu, "")
    .replace(/&(amp|lt|gt|quot);/gu, (_whole, key: string) => markupEntities[key]!);
}

export function gfmExamples(html: string) {
  const records: { example: number; section: string; markdown: string; html: string }[] = [];
  const tokens =
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>|<div class="example" id="example-(\d+)">|<code class="language-(markdown|html)">([\s\S]*?)<\/code>/gu;
  let section = "";
  let example: number | undefined;
  let markdown: string | undefined;
  for (const match of html.matchAll(tokens)) {
    if (match[1]) {
      section = visibleText(match[2]!)
        .trim()
        .replace(/\s+/gu, " ")
        .replace(/^[\d.]+\s*/u, "");
    } else if (match[3]) {
      if (example !== undefined) throw new Error(`Incomplete GFM example ${example}.`);
      example = Number(match[3]);
    } else if (example !== undefined) {
      const text = visibleText(match[5]!).replaceAll("→", "\t");
      if (match[4] === "markdown" && markdown === undefined) markdown = text;
      else if (match[4] === "html" && markdown !== undefined) {
        records.push({ example, section, markdown, html: text });
        example = markdown = undefined;
      } else throw new Error(`Unexpected field in GFM example ${example}.`);
    }
  }
  if (example !== undefined) throw new Error(`Incomplete GFM example ${example}.`);
  return records;
}

function numbered(records: readonly { example: number }[], count: number, name: string) {
  if (records.length !== count || !records.every((row, index) => row.example === index + 1))
    throw new Error(`Expected examples 1 through ${count} in ${name}.`);
  return records;
}

function json(data: unknown, asciiOnly = false) {
  const output = JSON.stringify(data, null, 2) + "\n";
  // Escape each UTF-16 unit, including both halves of a supplementary character.
  return asciiOnly
    ? output.replace(
        /[\u007f-\uffff]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      )
    : output;
}

function generate(directory: string) {
  const input = (name: keyof typeof sourceHashes) =>
    readSource(directory, name, sourceHashes[name]);
  const commonmark: { example: number }[] = JSON.parse(input("commonmark.json"));
  const gfm = gfmExamples(input("gfm.html"));
  const names: Record<string, { characters: string }> = JSON.parse(input("entities.json"));
  const entities = Object.fromEntries(
    Object.entries(names)
      .filter(([key]) => key.endsWith(";"))
      .map(([key, value]) => [key.slice(1, -1), value.characters]),
  );
  const folds: Record<string, string> = {};
  for (const line of input("CaseFolding.txt").split(/\r?\n/u)) {
    const [from, status, to] = line
      .split("#", 1)[0]!
      .split(";")
      .map((part) => part.trim());
    if (from && to && (status === "C" || status === "F"))
      folds[String.fromCodePoint(parseInt(from, 16))] = String.fromCodePoint(
        ...to.split(/\s+/u).map((cp) => parseInt(cp, 16)),
      );
  }

  // Validate and encode all outputs before replacing any tracked file.
  const files = {
    "test/spec/commonmark.json": json(numbered(commonmark, 652, "commonmark.json")),
    "test/spec/gfm.json": json(numbered(gfm, 677, "gfm.html")),
    "src/data/entities.json": json(entities, true),
    "src/data/folds.json": json(folds, true),
  };
  const root = fileURLToPath(new URL("../packages/markdown/", import.meta.url));
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data);
}

if (import.meta.main) {
  if (process.argv.length !== 3) {
    process.stderr.write("Usage: generate-markdown-data.ts <source-directory>\n");
    process.exitCode = 1;
  } else generate(process.argv[2]!);
}
