import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  tokenize,
  validTokens,
  type Language,
  type TokenKind,
} from "../src/index.ts";
import { css, html, xml } from "../src/languages/index.ts";

const registry = createRegistry([html, xml, css]);
const budget = { maxTokens: 300, maxEmbeddedDepth: 1 };

function annotated(source: string, language: Language) {
  const result = tokenize(registry, language, source, budget);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  let cursor = 0;
  const pieces = result.tokens.flatMap(({ from, to }) => {
    const pair = [source.slice(cursor, from), source.slice(from, to)];
    cursor = to;
    return pair;
  });
  expect(pieces.join("") + source.slice(cursor)).toBe(source);
  return (kind: TokenKind) =>
    result.tokens.filter((token) => token.kind === kind).map((t) => source.slice(t.from, t.to));
}

it.each([
  ["PAGE.HTM", "HTML preview", html],
  ["file.html", "htm", html],
  ["feed.xml", "xml", xml],
  ["報告.xbrl", "xbrl", xml],
  ["contract.xsd", "xsd", xml],
  ["logo.SVG", "svg", xml],
  ["theme.CSS", "css", css],
] as const)("H01 registers %s and %s on the same source scanner", (filename, info, language) => {
  expect(registry.forFilename(filename)).toBe(language);
  expect(registry.forFence(info)).toBe(language);
});
it("H01 does not infer markup from the contents of unknown file types", () => {
  expect(tokenize(registry, registry.forFilename("note.txt"), "<a/>", budget)).toEqual({
    status: "plain",
    reason: "unknown-language",
  });
});

const examples = [
  {
    id: "H02",
    name: "HTML declarations and attributes",
    language: html,
    source: "\uFEFF<!doctype html>\r\n<!-- 注記 --><p aria-label='葉 > 🧭' data-id=form>",
    expected: {
      keyword: ["<!doctype html>"],
      comment: ["<!-- 注記 -->"],
      tag: ["p"],
      attribute: ["aria-label", "data-id"],
      string: ["'葉 > 🧭'", "form"],
    },
  },
  {
    id: "H03",
    name: "ASCII-shaped HTML references in attribute and text",
    language: html,
    source: "<p title='&amp; &見本;'> &part.label; &#X41; &lt; </p>",
    expected: { literal: ["&amp;", "&#X41;", "&lt;"] },
  },
  {
    id: "H04",
    name: "RCDATA references and opaque HTML fallback text",
    language: html,
    source: "<textarea><b> &amp;</TEXTAREA><iframe>例<note/> &amp;</IFRAME><p/>",
    expected: { tag: ["textarea", "TEXTAREA", "iframe", "IFRAME", "p"], literal: ["&amp;"] },
  },
  {
    id: "H05",
    name: "lexical HTML instead of repairing malformed non-void slash",
    language: html,
    source: "<textarea/><sample>文字</sample>",
    expected: { tag: ["textarea", "sample", "sample"] },
  },
  {
    id: "H06",
    name: "XML names, prefixes, and lowercase x character reference",
    language: xml,
    source: "<報:額·期‿1 xmlns:報='urn:example'>&#x41; &#X42; &明·細;</報:額·期‿1>",
    expected: {
      attribute: ["xmlns:報"],
      tag: ["報:額·期‿1", "報:額·期‿1"],
      literal: ["&#x41;", "&明·細;"],
    },
  },
  {
    id: "H07",
    name: "XML processing instruction, internal subset and CDATA stay lexical",
    language: xml,
    source:
      "<?xml version='1.0'?>\r\n<!DOCTYPE note [<!ENTITY mark 'a > b'>]><note><![CDATA[ 葉 <i> &amp; ]]></note>",
    expected: {
      keyword: ["<?xml version='1.0'?>", "<!DOCTYPE note [<!ENTITY mark 'a > b'>]>"],
      tag: ["note", "note"],
      string: ["<![CDATA[ 葉 <i> &amp; ]]>"],
      literal: [],
    },
  },
  {
    id: "H08",
    name: "CSS descriptors, properties, dimensions and colors versus selectors",
    language: css,
    source:
      "@font-palette-values --paper { font-family: Paper; override-colors: 0 #abc; }\r\n#abc .panel { margin: -1.5rem; color: var(--ink) }",
    expected: {
      property: ["font-family", "override-colors", "margin", "color"],
      literal: ["#abc"],
      attribute: ["#abc", ".panel"],
      number: ["0", "-1.5rem"],
      function: ["var"],
    },
  },
  {
    id: "H09",
    name: "CSS unquoted URL, escaped closer, and quoted alternative",
    language: css,
    source: String.raw`.a { background: url(art/🍃/*name\)a.png); image: url("章.png"); color: #abc; /* after */ }`,
    expected: {
      string: [String.raw`art/🍃/*name\)a.png`, '"章.png"'],
      comment: ["/* after */"],
      property: ["background", "image", "color"],
    },
  },
  {
    id: "H10",
    name: "CSS nesting is still source-readable without requiring complete CSSOM classification",
    language: css,
    source: ".panel { @media (width > 2px) { color: #abc; & > p { margin: 1rem; } } }",
    expected: { keyword: ["@media"], property: ["margin"] },
  },
] satisfies Array<{
  id: string;
  name: string;
  language: Language;
  source: string;
  expected: Partial<Record<TokenKind, string[]>>;
}>;

it.each(examples)("$id $name", ({ id, language, source, expected }) => {
  const of = annotated(source, language);
  for (const [kind, slices] of Object.entries(expected))
    if (id === "H10" && kind === "property")
      expect(of(kind)).toEqual(expect.arrayContaining(slices));
    else expect(of(kind as TokenKind)).toEqual(slices);
});

it.each([
  [html, '<style> .part { content: "𐐨" }'],
  [xml, "<![CDATA[途中 <part/>"],
  [css, '.part { content: "𐐨'],
] as const)("H11 preserves incomplete %s source", (language, source) => {
  annotated(source, language);
});

it("H11 gives up before returning partial ranges when the interval budget is exceeded", () => {
  expect(tokenize(registry, html, '<p key="v">'.repeat(10), { ...budget, maxTokens: 2 })).toEqual({
    status: "plain",
    reason: "limit",
  });
});
