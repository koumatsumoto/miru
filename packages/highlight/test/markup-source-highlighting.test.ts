import { describe, expect, it } from "vite-plus/test";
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

function expectHighlighted(
  language: Language,
  source: string,
  expected: Partial<Record<TokenKind, string[]>>,
) {
  const of = annotated(source, language);
  for (const [kind, slices] of Object.entries(expected))
    expect(of(kind as TokenKind)).toEqual(slices);
}

describe("choosing a source scanner", () => {
  it.each([
    ["PAGE.HTM", "HTML preview", html],
    ["file.html", "htm", html],
    ["feed.xml", "xml", xml],
    ["報告.xbrl", "xbrl", xml],
    ["contract.xsd", "xsd", xml],
    ["logo.SVG", "svg", xml],
    ["theme.CSS", "css", css],
  ] as const)("uses the same scanner for %s and a %s fence", (filename, info, language) => {
    expect(registry.forFilename(filename)).toBe(language);
    expect(registry.forFence(info)).toBe(language);
  });

  it("leaves unknown file types plain even if their contents look like markup", () => {
    expect(tokenize(registry, registry.forFilename("note.txt"), "<a/>", budget)).toEqual({
      status: "plain",
      reason: "unknown-language",
    });
  });
});

describe("HTML source", () => {
  it("marks declarations, comments, tags, and quoted or unquoted attributes", () => {
    expectHighlighted(
      html,
      "\uFEFF<!doctype html>\r\n<!-- 注記 --><p aria-label='葉 > 🧭' data-id=form>",
      {
        keyword: ["<!doctype html>"],
        comment: ["<!-- 注記 -->"],
        tag: ["p"],
        attribute: ["aria-label", "data-id"],
        string: ["'葉 > 🧭'", "form"],
      },
    );
  });

  it("marks ASCII-shaped references in attributes and text", () => {
    expectHighlighted(html, "<p title='&amp; &見本;'> &part.label; &#X41; &lt; </p>", {
      literal: ["&amp;", "&#X41;", "&lt;"],
    });
  });

  it("marks HTML processing instructions with either closing delimiter", () => {
    const start = '<?start name="report">';
    const note = "<?_note-2 閾値 < 4 &amp;?>";
    const end = "<?end>";
    expectHighlighted(
      html,
      "\uFEFF<main>\r\n" + start + note + '<p title="🧾 &lt;">&amp;</p>' + end + "</main>",
      {
        keyword: [start + note, end],
        tag: ["main", "p", "p", "main"],
        literal: ["&lt;", "&amp;"],
      },
    );
  });

  it("marks references in textarea text but not nested tags or iframe fallback contents", () => {
    expectHighlighted(html, "<textarea><b> &amp;</TEXTAREA><iframe>例<note/> &amp;</IFRAME><p/>", {
      tag: ["textarea", "TEXTAREA", "iframe", "IFRAME", "p"],
      literal: ["&amp;"],
    });
  });

  it("reads the slash in a non-void tag as written instead of repairing it like a browser", () => {
    expectHighlighted(html, "<textarea/><sample>文字</sample>", {
      tag: ["textarea", "sample", "sample"],
    });
  });
});

describe("XML source", () => {
  it("marks names with prefixes and Unicode continuation characters and accepts lowercase x in references", () => {
    expectHighlighted(
      xml,
      "<報:額·期‿1 xmlns:報='urn:example'>&#x41; &#X42; &明·細;</報:額·期‿1>",
      {
        attribute: ["xmlns:報"],
        tag: ["報:額·期‿1", "報:額·期‿1"],
        literal: ["&#x41;", "&明·細;"],
      },
    );
  });

  it("keeps bare angle brackets inside an XML processing instruction", () => {
    const instruction = "<?note 閾値 > 4 &amp; ?>";
    expectHighlighted(xml, instruction + '<item label="𐐨 &amp;" />', {
      keyword: [instruction],
      tag: ["item"],
      literal: ["&amp;"],
    });
  });

  it("marks processing instructions, DOCTYPE subsets, and CDATA without interpreting their contents", () => {
    expectHighlighted(
      xml,
      "<?xml version='1.0'?>\r\n<!DOCTYPE note [<!ENTITY mark 'a > b'>]><note><![CDATA[ 葉 <i> &amp; ]]></note>",
      {
        keyword: ["<?xml version='1.0'?>", "<!DOCTYPE note [<!ENTITY mark 'a > b'>]>"],
        tag: ["note", "note"],
        string: ["<![CDATA[ 葉 <i> &amp; ]]>"],
        literal: [],
      },
    );
  });
});

describe("CSS source", () => {
  it("distinguishes descriptors, properties, dimensions, and colors from selectors", () => {
    expectHighlighted(
      css,
      "@font-palette-values --paper { font-family: Paper; override-colors: 0 #abc; }\r\n#abc .panel { margin: -1.5rem; color: var(--ink) }",
      {
        property: ["font-family", "override-colors", "margin", "color"],
        literal: ["#abc"],
        attribute: ["#abc", ".panel"],
        number: ["0", "-1.5rem"],
        function: ["var"],
      },
    );
  });

  it("marks declarations in an escaped font-face at-rule while preserving its spelling", () => {
    expectHighlighted(
      css,
      String.raw`@f\6f nt-face { font-family: One; src: local("Example"); } .panel { width: 2rem; }`,
      {
        keyword: [String.raw`@f\6f nt-face`],
        property: ["font-family", "src", "width"],
        function: ["local"],
        string: ['"Example"'],
        attribute: [".panel"],
        number: ["2rem"],
      },
    );
  });

  it("keeps comment-like text and an escaped closing parenthesis inside an unquoted URL", () => {
    expectHighlighted(
      css,
      String.raw`.a { background: url(art/🍃/*name\)a.png); image: url("章.png"); color: #abc; /* after */ }`,
      {
        string: [String.raw`art/🍃/*name\)a.png`, '"章.png"'],
        comment: ["/* after */"],
        property: ["background", "image", "color"],
      },
    );
  });

  it("keeps nested rules readable and marks a property inside a nested selector", () => {
    const of = annotated(
      ".panel { @media (width > 2px) { color: #abc; & > p { margin: 1rem; } } }",
      css,
    );
    expect(of("keyword")).toEqual(["@media"]);
    expect(of("property")).toEqual(expect.arrayContaining(["margin"]));
  });
});

describe("incomplete source and scanner limits", () => {
  it.each([
    ["HTML", html, '<style> .part { content: "𐐨" }'],
    ["XML", xml, "<![CDATA[途中 <part/>"],
    ["CSS", css, '.part { content: "𐐨'],
  ] as const)(
    "preserves incomplete %s source with valid token ranges",
    (_name, language, source) => {
      annotated(source, language);
    },
  );

  it("returns plain source instead of partial token ranges when the token budget runs out", () => {
    expect(tokenize(registry, html, '<p key="v">'.repeat(10), { ...budget, maxTokens: 2 })).toEqual(
      {
        status: "plain",
        reason: "limit",
      },
    );
  });
});
