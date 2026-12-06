import { expect, it } from "vite-plus/test";
import {
  type Language,
  type TokenKind,
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
} from "@koumatsumoto/miru-highlight";
import {
  css,
  csv,
  json,
  jsonc,
  sql,
  tsx,
  typescript,
  yaml,
} from "@koumatsumoto/miru-highlight/languages";
import { markdownLanguage } from "../src/index.ts";

function markdownTokens(source: string, maxTokens: number, ...embedded: Language[]) {
  const registry = createRegistry([markdownLanguage, ...embedded]);
  const result = tokenize(registry, markdownLanguage, source, { maxTokens, maxEmbeddedDepth: 1 });
  if (result.status !== "ok") throw new Error(result.reason);
  const tokens = result.tokens;
  return {
    tokens,
    text: (kind: TokenKind) =>
      tokens.filter((token) => token.kind === kind).map(({ from, to }) => source.slice(from, to)),
  };
}

it("maps tokens in a quoted code fence back across CRLF to the original source", () => {
  const source = "# Hello **world**\r\n\r\n> \x60\x60\x60ts\r\n> const g = '🐈'\r\n> \x60\x60\x60";
  const registry = createRegistry([typescript, markdownLanguage]);
  const result = tokenize(registry, registry.forFilename("demo.md"), source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  const values = result.tokens.map((t) => [source.slice(t.from, t.to), t.kind]);
  expect(values).toContainEqual(["world", "strong"]);
  expect(values).toContainEqual(["const", "keyword"]);
  expect(values).toContainEqual(["'🐈'", "string"]);
  expect(values.filter(([t]) => t === ">")).toHaveLength(3);
});

it("maps plain YAML folding inside a quoted fence without coloring the quote markers as data", () => {
  const fence = String.fromCharCode(96).repeat(3);
  const source = [
    "> " + fence + "yaml",
    "> label: false",
    ">",
    ">   published 🐈",
    "> ready: true",
    "> " + fence,
  ].join("\r\n");
  const view = markdownTokens(source, 200, yaml);
  expect(view.text("literal")).toEqual(["true"]);
  expect(view.text("string").join("")).toBe("false\r\n\r\n  published 🐈");
  expect(view.text("marker").filter((text) => text === ">")).toHaveLength(6);
});

it.each(["\n", "\r", "\r\n"])(
  "maps nested YAML quotes and block values back to the original tab and UTF-16 text (%j)",
  (eol) => {
    const quotedTail = '\t本文𐐨 # inside"';
    const blockText = "test: false # also inside";
    const source = [
      "\uFEFF> 1. ~~~yml",
      '>    message: "予定🐈',
      ">",
      ">   " + quotedTail + " # outside",
      ">    block: |-",
      ">      " + blockText,
      ">    ready: true",
      ">    ~~~",
      "",
      "# 結果",
    ].join(eol);
    const view = markdownTokens(source, 200, yaml);
    expect(validTokens(source, view.tokens)).toBe(true);

    expect(view.text("property")).toEqual(["message", "block", "ready"]);
    expect(view.text("string")).toEqual(['"予定🐈' + eol, eol, quotedTail, blockText]);
    expect(view.text("comment")).toEqual(["# outside"]);
    expect(view.text("literal")).toEqual(["true"]);
    expect(view.text("marker").filter((token) => token === ">")).toHaveLength(8);
    expect(view.text("heading")).toEqual([" 結果"]);
    const from = source.indexOf(quotedTail);
    expect(view.tokens).toContainEqual({ from, to: from + quotedTail.length, kind: "string" });
  },
);

it.each(["\n", "\r", "\r\n"])(
  "keeps an unfinished JSONC comment, an unknown config label, and the next JSON fence separate (%j)",
  (eol) => {
    const property = '"道路𐐨"';
    const value = '"区切り\u2028文字🐈"';
    const object = `{${property}:${value}, "enabled":true}`;
    const comment = ["/* メモ🐈", '   "unused": false'];
    const source = [
      "> ~~~JSONC sample",
      ...comment.map((line) => "> " + line),
      "> ~~~",
      "> ~~~tsconfig.json",
      "> " + object,
      "> ~~~",
      "> ~~~json",
      "> " + object,
      "> ~~~",
      "",
      "# 結果",
    ].join(eol);
    const view = markdownTokens(source, 200, json, jsonc);
    expect(validTokens(source, view.tokens)).toBe(true);
    expect(view.text("comment")).toEqual(comment.map((line) => line + eol));
    expect(view.text("property")).toEqual([property, '"enabled"']);
    expect(view.text("string")).toEqual([value]);
    expect(view.text("literal")).toEqual(["true"]);
    expect(view.text("code")).toContain(object + eol);
    expect(view.text("heading")).toEqual([" 結果"]);
    const from = source.lastIndexOf(property);
    expect(view.tokens).toContainEqual({ from, to: from + property.length, kind: "property" });
  },
);

it("uses SQLite's original newline semantics when mapping fenced SQL onto Markdown", () => {
  const source = "> ~~~sql\r\n> -- note 🐈\r> SELECT 4;\n> SELECT 7;\r\n> ~~~";
  const view = markdownTokens(source, 200, sql);
  expect(view.text("comment")).toEqual(["-- note 🐈\r", "SELECT 4;"]);
  expect(view.text("keyword")).toEqual(["SELECT"]);
  expect(view.text("number")).toEqual(["7"]);
  expect(view.text("marker").filter((text) => text === ">")).toHaveLength(5);
});

it("colors a fence after a UTF-8 signature at its original source positions", () => {
  const source = "\uFEFF~~~CSS\r\n.x { color: #acf }\r\n~~~";
  const view = markdownTokens(source, 200, css);
  expect(view.tokens[0]).toMatchObject({ from: 1 });
  const property = view.tokens.find((t) => t.kind === "property");
  expect(property).toEqual({
    kind: "property",
    from: source.indexOf("color"),
    to: source.indexOf(":"),
  });
  expect(
    view.tokens.filter((t) => t.kind === "literal").map((t) => source.slice(t.from, t.to)),
  ).toEqual(["#acf"]);
});

it.each([
  ["block", ["  <div>", "  本文🐈", "  </div>"], "<div>\r\n本文🐈\r\n</div>"],
  ["inline", ["  注記 <span", '  title="🐈"> 終'], '<span\r\ntitle="🐈">'],
] as const)(
  "colors only the original HTML fragments of a list item's %s, not its indentation",
  (_name, lines, expected) => {
    const source = "- 本文\r\n\r\n" + lines.join("\r\n");
    const view = markdownTokens(source, 100);
    const tags = view.tokens.filter((token) => token.kind === "tag");
    expect(tags.map(({ from, to }) => source.slice(from, to)).join("")).toBe(expected);
  },
);

it.each([
  ["emphasis", "*", "*"],
  ["strong", "**", "**"],
  ["strike", "~~", "~~"],
  ["code", "\x60", "\x60"],
  ["link", "[", "](guide.md)"],
  ["link", "![", "](figure.png)"],
] as const)("leaves the next line's container prefix uncolored in %s", (kind, open, close) => {
  for (const [first, next] of [
    ["- ", "  "],
    ["> ", ">\t"],
    ["> - ", ">   "],
  ]) {
    const source = first + open + "最初🐈\r\n" + next + "次の行" + close;
    const view = markdownTokens(source, 100);
    expect(
      view.tokens
        .filter((token) => token.kind === kind)
        .map(({ from, to }) => source.slice(from, to)),
    ).toEqual(["最初🐈\r\n", "次の行", ...(kind === "link" ? [close.slice(1)] : [])]);
  }
});

it.each(["\n", "\r", "\r\n"])(
  "projects a fence's embedded multiline token across its original line endings (%j)",
  (eol) => {
    const source = [
      "\uFEFF> - Intro",
      ">",
      ">    ~~~ts",
      ">    /* 猫🐈",
      ">   \t  注記 */",
      ">    const 値 = 42;",
    ].join(eol);
    const view = markdownTokens(source, 100, typescript);
    expect(view.text("comment")).toEqual(["/* 猫🐈" + eol, "\t  注記 */"]);
    expect(view.text("keyword")).toEqual(["const"]);
    expect(view.text("number")).toEqual(["42"]);
    expect(view.text("marker")).toEqual([">", "-", ">", ">", "~~~ts", ">", ">", ">"]);
    expect(view.tokens.at(-1)?.to).toBe(source.length);
  },
);

it("projects the regexp after an interface in a nested TSX fence through mixed line endings", () => {
  const firstComment = "/* 改行\r\n";
  const secondComment = "\t  注記𐐨 */";
  const name = "設定𐐨";
  const pattern = "/後𐐨/u";
  const source =
    "> - 仕様🐈\r\n>\n>    ~~~TSX sample\r" +
    ">    const title = '前🐈' " +
    firstComment +
    ">   " +
    secondComment +
    ` interface ${name} /* 名前 */ { key: string } /* 後 */ ${pattern}.test(title);\n` +
    '>    const element = <Label text="値𐐨" />;\r>    ~~~~~\r\n# 次𐐨';
  const view = markdownTokens(source, 150, tsx);
  expect(validTokens(source, view.tokens)).toBe(true);
  for (const [snippet, kind] of [
    [firstComment, "comment"],
    [secondComment, "comment"],
    [name, "type"],
    [pattern, "regexp"],
    ["Label", "tag"],
    ['"値𐐨"', "string"],
    [" 次𐐨", "heading"],
  ] as const) {
    const from = source.indexOf(snippet);
    expect(view.tokens).toContainEqual({ from, to: from + snippet.length, kind });
  }
  expect(view.text("regexp")).toEqual([pattern]);
  expect(view.text("marker")).toEqual([
    ">",
    "-",
    ">",
    ">",
    "~~~TSX sample",
    ">",
    ">",
    ">",
    ">",
    "~~~~~",
    "#",
  ]);
});

it("keeps an over-budget CSV fence plain without consuming the next TypeScript fence's colors", () => {
  const fields = Array.from({ length: 41 }, (_, i) => `欄${i}`).join(",");
  const source = ["**読み方🐈**", "~~~csv", fields, "~~~", "~~~ts", "const 値 = 42;", "~~~"].join(
    "\r\n",
  );
  const registry = createRegistry([markdownLanguage, csv, typescript]);
  const read = (maxTokens: number) =>
    tokenize(registry, markdownLanguage, source, { maxTokens, maxEmbeddedDepth: 1 });
  const full = read(500);
  const bounded = read(24);
  if (full.status !== "ok" || bounded.status !== "ok") throw new Error("expected rendered ranges");
  expect(full.tokens.filter(({ kind }) => kind === "delimiter")).toHaveLength(40);
  expect(bounded.tokens.some(({ kind }) => kind === "delimiter")).toBe(false);
  expect(bounded.tokens).toContainEqual({
    kind: "code",
    from: source.indexOf(fields),
    to: source.indexOf(fields) + fields.length + "\r\n".length,
  });
  expect(bounded.tokens.filter(({ kind }) => kind === "keyword")).toEqual([
    { kind: "keyword", from: source.indexOf("const"), to: source.indexOf("const") + 5 },
  ]);
  const needed = displayIntervals(source, bounded.tokens);
  expect(read(needed)).toEqual(bounded);
  expect(read(needed - 1)).toEqual({ status: "plain", reason: "limit" });
  expect(read(500)).toEqual(full);
});

it("applies embedded depth and language selection independently across sibling fences", () => {
  const source = [
    "> ~~~md",
    "> # 文書内の例🐈",
    "> ~~~",
    "> ~~~unregistered",
    "> const example = 1;",
    "> ~~~",
    "> ~~~TS example",
    "> const 答え = 42;",
    "> ~~~",
  ].join("\r\n");
  const registry = createRegistry([markdownLanguage, typescript]);
  const read = (maxEmbeddedDepth: number) =>
    tokenize(registry, markdownLanguage, source, { maxTokens: 200, maxEmbeddedDepth });
  const noEmbedded = read(0);
  const allowed = read(1);
  if (noEmbedded.status !== "ok" || allowed.status !== "ok") throw new Error("expected ranges");
  expect(noEmbedded.tokens.some(({ kind }) => kind === "keyword")).toBe(false);
  const from = source.indexOf("const 答え");
  expect(allowed.tokens.filter(({ kind }) => kind === "keyword")).toEqual([
    { kind: "keyword", from, to: from + 5 },
  ]);
  expect(allowed.tokens.some(({ kind }) => kind === "heading")).toBe(false);
  expect(allowed.tokens.filter(({ kind }) => kind === "marker")).toEqual(
    noEmbedded.tokens.filter(({ kind }) => kind === "marker"),
  );
});

it("colors the task at its own source position without promoting checkbox-shaped table text", () => {
  const source = [
    "\uFEFF> -",
    ">   [ ] **見積🐈**",
    ">",
    ">   | 名称 | 状態 |",
    ">   | --- | --- |",
    ">   | [X] | ~~暫定~~ |",
  ].join("\r\n");
  const view = markdownTokens(source, 100);
  for (const [fragment, kind] of [
    ["[ ]", "marker"],
    ["見積🐈", "strong"],
    ["| --- | --- |", "marker"],
    ["暫定", "strike"],
  ] as const) {
    const from = source.indexOf(fragment);
    expect(view.tokens).toContainEqual({ from, to: from + fragment.length, kind });
  }
  const literal = source.indexOf("[X]");
  expect(view.tokens.some(({ from, to }) => from < literal + 3 && to > literal)).toBe(false);
});

it("leaves GFM URL suffix punctuation and an explicit link's quote prefix outside link color", () => {
  const automatic = "https://example.invalid/工程🐈(一覧)";
  const literal = "plan\\(v2\\).md?x=1&amp;y=2";
  const suffix = ")&copy;!";
  const source = ["﻿> 参照 (" + automatic + suffix, "> [日程\\]](" + literal, '>  "予定" )'].join(
    "\r\n",
  );
  const view = markdownTokens(source, 100);
  expect(view.tokens.map(({ kind, from, to }) => [kind, source.slice(from, to)])).toEqual([
    ["marker", ">"],
    ["link", automatic],
    ["marker", ">"],
    ["marker", "["],
    ["link", "日程\\]"],
    ["marker", "]"],
    ["link", "(" + literal + "\r\n"],
    ["marker", ">"],
    ["link", '"予定" )'],
  ]);
});

it("keeps pasted brackets and entity text separate from two real fences and their source colors", () => {
  const literal = "\\[メモ\\] / &#96;&#96;&#96;json";
  const continuation = "&#91;次&#93; &lbrack;ok&rbrack;";
  const source = [
    "> - [記録&#93;](guide.md)",
    ">   例: " + literal + " / `&lbrack;`",
    ">   ~~~&#x6a;son snapshot",
    '>   {"steps": ["&lbrack;", "[]", "𠮷"]}',
    ">   ~~~~~",
    ">   " + continuation,
    ">   ```ts",
    ">   const raw = '[]';",
    ">   ```",
  ].join("\r\n");
  const view = markdownTokens(source, 200, json, typescript);
  expect(validTokens(source, view.tokens)).toBe(true);
  expect(view.text("link")).toEqual(["記録&#93;", "(guide.md)"]);
  expect(view.text("property")).toEqual(['"steps"']);
  expect(view.text("string")).toEqual(['"&lbrack;"', '"[]"', '"𠮷"', "'[]'"]);
  expect(view.text("keyword")).toEqual(["const"]);
  expect(view.text("marker").filter((text) => text.length > 1)).toEqual([
    "~~~&#x6a;son snapshot",
    "~~~~~",
    "```ts",
    "```",
  ]);
  expect(view.text("marker").filter((text) => text === ">")).toHaveLength(9);
  for (const prose of [literal, continuation]) {
    const from = source.indexOf(prose);
    expect(view.tokens.some((token) => token.from < from + prose.length && token.to > from)).toBe(
      false,
    );
  }
});

it.each([
  ["> - ", ">   "],
  [">\t", ">\t"],
  ["- ", "  "],
] as const)(
  "leaves the container prefix outside a multiline Setext heading (%j, %j)",
  (first, next) => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const source = [first + "最初🐈", next + "次の行𐐨", next + "===   "].join(eol);
      const view = markdownTokens(source, 100);
      expect(validTokens(source, view.tokens)).toBe(true);
      expect(view.text("heading")).toEqual(["最初🐈" + eol, "次の行𐐨" + eol]);
      expect(view.text("marker")).toContain("===");
    }
  },
);

it("keeps a contiguous Setext heading in a single range, excluding the underline padding", () => {
  const text = "最初🐈\r\n次の行𐐨\r\n";
  const source = text + "  --- \r\n";
  const view = markdownTokens(source, 100);
  expect(view.tokens).toEqual([
    { kind: "heading", from: 0, to: text.length },
    { kind: "marker", from: text.length + 2, to: text.length + 5 },
  ]);
});
