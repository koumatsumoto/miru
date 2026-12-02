import { readFileSync } from "node:fs";
import { parseSync } from "vite";
import { createRegistry, tokenize, type TokenResult } from "@koumatsumoto/miru-highlight";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import { expect, it, vi } from "vite-plus/test";
import { applyTokens, codeDisplayText } from "../src/web/reading/token-dom";

type TextPart = { textContent: string; className?: string };

function codeFixture(source: string) {
  let children: TextPart[] = [{ textContent: source }];
  const createElement = vi.fn((): TextPart => ({ textContent: "", className: "" }));
  const createDocumentFragment = vi.fn(() => {
    const parts: TextPart[] = [];
    return { parts, append: (part: TextPart) => parts.push(part) };
  });
  const addCodeClass = vi.fn();
  const addPreClass = vi.fn();
  const node = {
    ownerDocument: {
      createElement,
      createDocumentFragment,
      createTextNode: (textContent: string) => ({ textContent }),
    },
    classList: { add: addCodeClass },
    closest: () => ({ classList: { add: addPreClass } }),
    replaceChildren: ({ parts }: { parts: TextPart[] }) => (children = parts),
  } as unknown as HTMLElement;
  return {
    node,
    children: () => children,
    createDocumentFragment,
    createElement,
    addCodeClass,
    addPreClass,
  };
}

it("does not import Worker orchestration or source eligibility in the DOM renderer", () => {
  const file = new URL("../src/web/reading/token-dom.ts", import.meta.url);
  const { program, errors } = parseSync(file.pathname, readFileSync(file, "utf8"));
  expect(errors).toEqual([]);
  const imports = program.body.flatMap((node) =>
    node.type === "ImportDeclaration" ? [node.source.value] : [],
  );
  expect(
    imports.filter(
      (name) =>
        typeof name === "string" &&
        /(?:^|\/)(?:worker(?:-client)?|limits)(?:\.[jt]s)?$/u.test(name),
    ),
  ).toEqual([]);
});

it("renders supplied UTF-16 tokens as literal text without interpreting source markup", () => {
  const tag = "<em>🐈</em>";
  const source = "return 🐾\r\n" + tag + "&\r\n";
  const fixture = codeFixture(source);
  const from = source.indexOf(tag);
  applyTokens(fixture.node, source, {
    status: "ok",
    tokens: [
      { from: 0, to: 6, kind: "keyword" },
      { from, to: from + tag.length, kind: "string" },
    ],
  });

  expect(fixture.children()).toEqual([
    { className: "token-keyword", textContent: "return" },
    { textContent: " 🐾\r\n" },
    { className: "token-string", textContent: tag },
    { textContent: "&\r\n" },
  ]);
  expect(
    fixture
      .children()
      .map((part) => part.textContent)
      .join(""),
  ).toBe(source);
  expect(fixture.createElement.mock.calls).toEqual([["span"], ["span"]]);
  expect(fixture.addPreClass).toHaveBeenCalledExactlyOnceWith("syntax-highlighted");
  expect(fixture.addCodeClass).not.toHaveBeenCalled();
});

it("keeps the original plain text node for missing, plain, empty, or invalid tokens", () => {
  const source = "🐈\r\n<draft>";
  const valid = { from: 0, to: 2, kind: "string" };
  const sparse = Object.assign(new Array<unknown>(2), [valid]);
  const malformed = [[valid, null], [valid, undefined], [valid, 0], sparse];
  const results: Array<TokenResult | undefined> = [
    undefined,
    { status: "plain", reason: "limit" },
    { status: "ok", tokens: [] },
    // Offset 1 splits the surrogate pair.
    { status: "ok", tokens: [{ from: 1, to: 2, kind: "string" }] },
    ...malformed.map((tokens) => ({ status: "ok", tokens }) as TokenResult),
  ];
  for (const result of results) {
    const fixture = codeFixture(source);
    const original = fixture.children();
    applyTokens(fixture.node, source, result);
    expect(fixture.children()).toBe(original);
    expect(fixture.createDocumentFragment).not.toHaveBeenCalled();
    expect(fixture.addPreClass).not.toHaveBeenCalled();
    expect(fixture.addCodeClass).not.toHaveBeenCalled();
  }
});

it("keeps the initial signature and exact CRLF when rendering highlights in code mode", () => {
  const source = "\uFEFF**芽** と\uFEFF記録\r\n";
  const fixture = codeFixture(source);
  const registry = createRegistry([markdownLanguage]);
  const result = tokenize(registry, markdownLanguage, source, {
    maxTokens: 100,
    maxEmbeddedDepth: 1,
  });
  applyTokens(fixture.node, source, result);
  expect(fixture.children()[0]).toEqual({ textContent: "\uFEFF" });
  expect(fixture.children()).toContainEqual({ className: "token-strong", textContent: "芽" });
  expect(
    fixture
      .children()
      .map((part) => part.textContent)
      .join(""),
  ).toBe(source);
});

it("breaks on a standalone CR without splitting a CRLF between displayed tokens", () => {
  const source = "🐈\r\nx\ry";
  const display = codeDisplayText(source);
  const fixture = codeFixture(display);
  applyTokens(fixture.node, display, { status: "plain", reason: "limit" });
  expect(fixture.children()).toEqual([{ textContent: "🐈\r\nx\ny" }]);

  applyTokens(fixture.node, display, {
    status: "ok",
    tokens: [
      { from: 0, to: 3, kind: "comment" },
      { from: 3, to: 6, kind: "string" },
    ],
  });
  expect(fixture.children()).toEqual([
    { className: "token-comment", textContent: "🐈\r" },
    { className: "token-string", textContent: "\nx\n" },
    { textContent: "y" },
  ]);
});
