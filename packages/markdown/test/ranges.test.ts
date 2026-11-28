import { expect, it } from "vite-plus/test";
import { MarkdownLimitError, originalRanges, parseMarkdown, type CodeBlock } from "../src/index.ts";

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

it("ends block quotes and list items before unprefixed fenced code continuation", () => {
  for (const source of ["> ~~~js\n> const x = 1\noutside", "- ~~~js\n  const x = 1\noutside"]) {
    const doc = parseMarkdown(source, { dialect: "gfm" });
    expect(doc.children.map((node) => node.kind)).toEqual([
      source[0] === ">" ? "blockQuote" : "list",
      "paragraph",
    ]);
  }
});
