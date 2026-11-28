import { MarkdownLimitError, parseMarkdown } from "@koumatsumoto/miru-markdown";
import { expect, it, vi } from "vite-plus/test";
import { markdownDom } from "../src/web/preview/markdown-dom";

interface FixtureElement {
  localName: string;
  childNodes: FixtureElement[];
  readonly children: FixtureElement[];
  append(node: FixtureElement): void;
}

function elementFixture(localName = ""): FixtureElement {
  const childNodes: FixtureElement[] = [];
  return {
    localName,
    childNodes,
    get children() {
      return childNodes.filter((node) => node.localName);
    },
    append(node: FixtureElement) {
      childNodes.push(node);
    },
  };
}

it.each([127, 128, 129])("bounds DOM construction at 128 reading sections (%i)", (depth) => {
  const source = "<details>".repeat(depth) + "Notes" + "</details>".repeat(depth);
  const ast = parseMarkdown(source, {
    dialect: "gfm",
    limits: { maxNodes: 100_000, maxDepth: 128 },
  });
  // Count element creation, not just the fallback that's visible after rejection.
  const createElement = vi.fn(elementFixture);
  const doc = {
    body: elementFixture("body"),
    createElement,
    createTextNode: () => elementFixture(),
  } as unknown as Document;
  const render = () => markdownDom(doc, ast, source, new Map());
  if (depth > 128) {
    let failure: unknown;
    try {
      render();
    } catch (error) {
      failure = error;
    }
    expect(failure).toHaveProperty("message", "Preview DOM nesting limit");
    expect(failure).not.toBeInstanceOf(MarkdownLimitError);
  } else expect(render().root).toBe(doc.body);
  expect(createElement).toHaveBeenCalledTimes(Math.min(depth, 128));
});

it("returns original text and a language ID without depending on a Worker message", () => {
  const source = "> ~~~py\r\n> print('猫🐈')\r\n> ~~~\r\n\r\n~~~mermaid\r\nflowchart LR\r\n~~~";
  const ast = parseMarkdown(source, { dialect: "gfm" });
  const quote = ast.children[0];
  if (quote.kind !== "blockQuote") throw new Error("expected fixture quote");
  const selected = new Map([
    [quote.children[0].range.from, "python"],
    [ast.children[1].range.from, "javascript"],
  ]);
  const doc = {
    body: elementFixture("body"),
    createElement: elementFixture,
    createTextNode: () => elementFixture(),
  } as unknown as Document;
  const result = markdownDom(doc, ast, source, selected);
  expect(result.highlights).toEqual([
    {
      node: expect.objectContaining({ localName: "code" }),
      source: "print('猫🐈')\r\n",
      languageId: "python",
    },
  ]);
  expect(result.diagrams).toHaveLength(1);
});
