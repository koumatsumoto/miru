import { expect, it } from "vite-plus/test";
import { MarkdownLimitError, originalRanges, parseMarkdown, type CodeBlock } from "../src/index.ts";
import { renderSpecHtml } from "./spec/render.ts";

it("maps fence marks and code body past a partially expanded quote tab", () => {
  const source = ">\t~~~js\r\n>\tconst id = 42;\r\n>\t~~~";
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
    throw new Error("quoted fence missing");
  const block = quote.children[0];
  expect(block.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
    "~~~",
    "js",
    "~~~",
  ]);
  expect(
    originalRanges(block.sourceMap, 0, block.value.length)
      .map(({ from, to }) => source.slice(from, to))
      .join(""),
  ).toBe("const id = 42;\r\n");
});

it("keeps a code line containing only an ideographic space and continues parsing", () => {
  const source = "    \u3000\n\n# next\n\n\u3000本文\u3000";
  for (const dialect of ["commonmark", "gfm"] as const) {
    const doc = parseMarkdown(source, { dialect, limits: { maxNodes: 20, maxDepth: 4 } });
    expect(doc.children).toMatchObject([
      { kind: "codeBlock", value: "\u3000\n" },
      { kind: "heading", level: 1 },
      { kind: "paragraph", children: [{ kind: "text", value: "\u3000本文\u3000" }] },
    ]);
  }
});

it("records real table pipes and only the reference label across physical lines", () => {
  const source =
    '>\t| a \\| a | b |\r\n>\t| --- | --- |\r\n>\t| c | d |\r\n\r\n[参照\r\n 続き]: url "title"';
  const [quote, definition] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "table")
    throw new Error("quoted table missing");
  const table = quote.children[0];
  const pipes = table.marks.filter((mark) => mark.role === "tablePipe");
  expect(pipes).toHaveLength(9);
  expect(pipes.every(({ range }) => source.slice(range.from, range.to) === "|")).toBe(true);
  expect(pipes.some(({ range }) => range.from === source.indexOf("\\|") + 1)).toBe(false);
  expect(definition).toMatchObject({ kind: "definition", label: "参照 続き" });
  expect(definition.marks.map(({ range }) => source.slice(range.from, range.to)).join("")).toBe(
    "参照\r\n 続き",
  );
});

it("maps dedented and CRLF code to its original offsets", () => {
  const source = "> \x60\x60\x60ts\r\n> const x = '🐈'\r\n> \x60\x60\x60";
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  expect(quote.kind).toBe("blockQuote");
  if (quote.kind !== "blockQuote") throw new Error("quote missing");
  const block = quote.children[0] as CodeBlock;
  expect(block.value).toBe("const x = '🐈'\n");
  expect(
    originalRanges(block.sourceMap, 0, block.value.length)
      .map((r) => source.slice(r.from, r.to))
      .join(""),
  ).toBe("const x = '🐈'\r\n");
  expect(block.marks.map((x) => source.slice(x.range.from, x.range.to))).toEqual([
    "\x60\x60\x60",
    "ts",
    "\x60\x60\x60",
  ]);
});
it("preserves source positions beyond EOF normalization", () => {
  const code = parseMarkdown("\x60\x60\x60js\nx", { dialect: "gfm" }).children[0] as CodeBlock;
  expect(code.value).toBe("x\n");
  expect(originalRanges(code.sourceMap, 0, 2)).toEqual([{ from: 6, to: 7 }]);
});
it("bounds excessive nesting and node counts", () => {
  for (const source of ["> ".repeat(30) + "hi", "text\n\n".repeat(30)])
    expect(() =>
      parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 20, maxDepth: 4 } }),
    ).toThrow(MarkdownLimitError);
});

it("counts actual nodes including the document and merged text", () => {
  const text = "word ".repeat(52_000).trimEnd();
  const options = { dialect: "gfm", limits: { maxNodes: 3, maxDepth: 2 } } as const;
  expect(parseMarkdown(text, options).children).toMatchObject([
    { kind: "paragraph", children: [{ kind: "text", value: text }] },
  ]);
  expect(() => parseMarkdown(text, { ...options, limits: { maxNodes: 2, maxDepth: 2 } })).toThrow(
    MarkdownLimitError,
  );
});

it("keeps hanging indents inside an ongoing paragraph in quotes and list items", () => {
  const options = { dialect: "commonmark" } as const;
  expect(renderSpecHtml(parseMarkdown("> first\n>     second\nlast", options))).toBe(
    "<blockquote>\n<p>first\nsecond\nlast</p>\n</blockquote>\n",
  );
  expect(renderSpecHtml(parseMarkdown("- first\n      second\nlast", options))).toBe(
    "<ul>\n<li>first\nsecond\nlast</li>\n</ul>\n",
  );
});

it("uses the remaining backticks after an escape as a code span opener", () => {
  const source = "\\\x60\x60cmd\x60";
  const tree = parseMarkdown(source, { dialect: "commonmark" });
  expect(renderSpecHtml(tree)).toBe("<p>\x60<code>cmd</code></p>\n");
  expect(tree.children).toMatchObject([
    {
      kind: "paragraph",
      children: [
        { kind: "text", range: { from: 0, to: 2 } },
        { kind: "codeSpan", range: { from: 2, to: 7 } },
      ],
    },
  ]);
});

it("keeps GFM autolinks inside literal brackets and avoids nesting within links", () => {
  const options = { dialect: "gfm" } as const;
  expect(
    renderSpecHtml(
      parseMarkdown("The [ character is documented at https://docs.example.org", options),
    ),
  ).toBe(
    '<p>The [ character is documented at <a href="https://docs.example.org">https://docs.example.org</a></p>\n',
  );
  expect(renderSpecHtml(parseMarkdown("[visit https://docs.example.org](/docs)", options))).toBe(
    '<p><a href="/docs">visit https://docs.example.org</a></p>\n',
  );
  expect(
    renderSpecHtml(parseMarkdown("[https://docs.example.org/**bold** label](/docs)", options)),
  ).toBe('<p><a href="/docs">https://docs.example.org/<strong>bold</strong> label</a></p>\n');
});

it("ends block quotes and list items before unprefixed fenced code continuation", () => {
  for (const source of ["> ~~~js\n> const x = 1\noutside", "- ~~~js\n  const x = 1\noutside"]) {
    const doc = parseMarkdown(source, { dialect: "gfm" });
    expect(doc.children.map((node) => node.kind)).toEqual([
      source[0] === ">" ? "blockQuote" : "list",
      "paragraph",
    ]);
  }
});
