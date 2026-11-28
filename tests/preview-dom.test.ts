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
  const render = () => markdownDom(doc, ast, source, []);
  if (depth > 128) expect(render).toThrow(MarkdownLimitError);
  else expect(render().root).toBe(doc.body);
  expect(createElement).toHaveBeenCalledTimes(Math.min(depth, 128));
});
