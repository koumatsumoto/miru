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

  it.each(["<!-->", "<!--->", "<!-- 🐈 --!>", "<!-- ordinary -->"])(
    "resumes coloring tags and attributes after the HTML comment %s",
    (comment) => {
      expectHighlighted(html, comment + '<p title="&amp;">次</p>', {
        comment: [comment],
        tag: ["p", "p"],
        attribute: ["title"],
        literal: ["&amp;"],
      });
    },
  );

  it("does not shorten an unfinished comment at a lookalike delimiter in its body", () => {
    const comment = "<!-- 🐈 > -> -!> --!!> <note> &amp;\r\n-->";
    expectHighlighted(html, comment + "<p/>", { comment: [comment], tag: ["p"], literal: [] });
    const unfinished = "<!-- 🐈 -> <p/>";
    expectHighlighted(html, unfinished, { comment: [unfinished], tag: [] });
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

  it("distinguishes the real closing tag from longer names in raw text and RCDATA", () => {
    expectHighlighted(
      html,
      "<title>概要🐈 </title-note> &amp;</TiTlE>\r\n" +
        '<script type="application/json">{"note":"</script-note> <label> &amp;"}</ScRiPt>' +
        '<style>.label::before { content: "虫 </stylesheet> &amp;"; }</STYLE>' +
        '<p title="後続 &lt; 🐈">本文</p>',
      {
        tag: ["title", "TiTlE", "script", "ScRiPt", "style", "STYLE", "p", "p"],
        attribute: ["type", "title"],
        literal: ["&amp;", "&lt;"],
        string: ['"application/json"', '"後続 ', ' 🐈"'],
      },
    );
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

  it("keeps XML comments opaque until their XML closing delimiter, even in edited text", () => {
    for (const short of ["<!-->", "<!--->", "<!-- 🐈 --!>"]) {
      const comment = short + "<note/> &amp; -->";
      expectHighlighted(xml, comment + "<next/>", {
        comment: [comment],
        tag: ["next"],
        literal: [],
      });
    }
  });

  it("keeps bare angle brackets inside an XML processing instruction", () => {
    const instruction = "<?note 閾値 > 4 &amp; ?>";
    expectHighlighted(xml, instruction + '<item label="𐐨 &amp;" />', {
      keyword: [instruction],
      tag: ["item"],
      literal: ["&amp;"],
    });
  });

  it("does not close an XML internal subset at brackets inside its quoted or opaque parts", () => {
    const subset =
      "<!DOCTYPE note [\r\n" +
      '<!ENTITY label "猫🐈 ]> &amp;">\r\n' +
      "<!-- ]> <heading/> -->\r\n" +
      "<?memo ]> <heading/> ?>\r\n" +
      "<!ELEMENT note (#PCDATA)>\r\n" +
      "]>";
    expectHighlighted(xml, subset + '<note label="𐐨 &label;">&label;</note>', {
      keyword: [subset],
      tag: ["note", "note"],
      attribute: ["label"],
      literal: ["&label;", "&label;"],
      string: ['"𐐨 ', '"'],
      comment: [],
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
  it("recognizes escaped hex colors by value but keeps the spelling of colors and ID selectors", () => {
    const colors = [
      String.raw`#\66 00`,
      String.raw`#\000041bCd`,
      String.raw`#12\33 456`,
      String.raw`#010203\66 f`,
    ];
    const selector = colors[0];
    const source =
      selector +
      " { color: " +
      colors.join("; color: ") +
      String.raw`; --not-colors: #\ff 00 #\g00 #\66 0000; content: "#\66 00"; }`;
    expectHighlighted(css, source, {
      literal: colors,
      attribute: [selector],
      string: [String.raw`"#\66 00"`],
    });
  });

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

  it("marks complete Unicode ranges in a font descriptor without splitting them into dimensions", () => {
    const rule = String.raw`@F\6f NT-FACE`;
    const descriptor = String.raw`UNICODE-\72 ANGE`;
    const comment = "/* 範囲🐈 */";
    const source = [
      rule + " {",
      '  font-family: "見本";',
      '  src: local("見本");',
      `  ${descriptor} ${comment}: U+26, u+4E00-9FFF, U+1F4??, U+10FFFF /* 末尾 */;`,
      "  font-weight: 400;",
      "}",
      '@supports (color: #def) { .sample { --other: U+34; color: #ABC; content: "U+26" } }',
    ].join("\r\n");
    expectHighlighted(css, source, {
      keyword: [rule, "@supports"],
      property: ["font-family", "src", descriptor, "font-weight", "--other", "color", "content"],
      literal: ["U+26", "u+4E00-9FFF", "U+1F4??", "U+10FFFF", "#ABC"],
      comment: [comment, "/* 末尾 */"],
      number: ["400", "+34"],
      string: ['"見本"', '"見本"', '"U+26"'],
    });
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

  it.each([
    ["media", "(width > 2px)", "(pointer: fine)"],
    ["supports", "(display: grid)", "(color: red)"],
    ["container", "(width > 2px)", "(height > 3px)"],
  ] as const)(
    "marks declarations and keeps selectors in nested @%s groups",
    (rule, prelude, inside) => {
      const source =
        ".panel { @" +
        rule +
        " " +
        prelude +
        " { color: #abc; --tone: #08f; " +
        "p:hover { margin: 1rem; } & > strong { padding: 2px; } " +
        "@" +
        rule +
        " " +
        inside +
        " { background: var(--tone); } } }";
      const of = annotated(source, css);
      expect(of("keyword")).toEqual(["@" + rule, "@" + rule]);
      expect(of("property")).toEqual(["color", "--tone", "margin", "padding", "background"]);
      expect(of("literal")).toEqual(["#abc", "#08f"]);
      expect(of("tag")).toEqual(["p", "hover", "strong"]);
    },
  );

  it("keeps braces and semicolons in custom property values out of the surrounding rule list", () => {
    const source =
      '.theme { --tokens: { main: #abc; next: { shade: #def; label: "}; 🐈" } } tail; ' +
      "color: var(--tokens); & .child { padding: 1px; } }";
    expectHighlighted(css, source, {
      property: ["--tokens", "color", "padding"],
      attribute: [".theme", ".child"],
      literal: ["#abc", "#def"],
      string: ['"}; 🐈"'],
      tag: [],
    });
  });

  it("keeps a partly written custom value in value context through EOF", () => {
    const source = String.raw`.theme { \2d -tokens: prefix { label: fn([#abc]); /* } */ nested: { raw: #def`;
    expectHighlighted(css, source, {
      property: [String.raw`\2d -tokens`],
      literal: ["#abc", "#def"],
      function: ["fn"],
      comment: ["/* } */"],
      tag: [],
    });
  });

  it("retains ordinary declarations through quoted braces and incomplete strings", () => {
    const source =
      '.panel { @media (pointer: fine) { p:where([data-mark="{;"]) { padding: 1rem; } ' +
      '--metadata: var(--preset, "{;"); content: "途中\r\n; color: #abc; } }';
    const of = annotated(source, css);
    expect(of("property")).toEqual(["padding", "--metadata", "content", "color"]);
    expect(of("string")).toEqual(['"{;"', '"{;"', '"途中']);
    expect(of("literal")).toEqual(["#abc"]);
  });

  it.each(["url", "URL", "u\\72l", "\\75 rl"])(
    "keeps local %s arguments opaque before a nested selector",
    (url) => {
      const source =
        '@font-face { font-family: "Stars"; src: local("Stars"); font-display: swap; }\r\n' +
        ".panel { @media (width > 2px) { background-image: " +
        url +
        "(/icons/*star.svg); " +
        "p:nth-child(2 /* note */) { margin: 1rem; } } }";
      const of = annotated(source, css);
      expect(of("property")).toEqual([
        "font-family",
        "src",
        "font-display",
        "background-image",
        "margin",
      ]);
      expect(of("comment")).toEqual(["/* note */"]);
      expect(of("string")).toEqual(['"Stars"', '"Stars"', "/icons/*star.svg"]);
      expect(of("tag")).toEqual(["p"]);
    },
  );

  it.each([
    ["layer", " theme"],
    ["scope", " (.theme)"],
    ["starting-style", ""],
  ] as const)("recognizes direct declarations only within a style-nested @%s", (at, prelude) => {
    const nested = ".panel { @" + at + prelude + " { color: #abc; p:hover { margin: 2px; } } }";
    const of = annotated(nested, css);
    expect(of("property")).toEqual(["color", "margin"]);
    expect(of("literal")).toEqual(["#abc"]);
    expect(of("tag")).toEqual(["p", "hover"]);

    // An orphan declaration in a top-level group must not promote this block to style context.
    const top = annotated("@" + at + prelude + " { orphan: #bad; p:hover { color: #abc; } }", css);
    expect(top("property")).toEqual(["color"]);
    expect(top("tag")).toEqual(["orphan", "p", "hover"]);
    expect(top("literal")).toEqual(["#abc"]);
  });

  it("carries a style context through mixed groups without changing other at-rules", () => {
    const of = annotated(
      ".panel { @layer theme { @scope (&) { @starting-style { opacity: 0; } color: #eef; } } " +
        "@unknown { backdrop: #bad; } outline: #def; }",
      css,
    );
    expect(of("property")).toEqual(["opacity", "color", "outline"]);
    expect(of("literal")).toEqual(["#eef", "#def"]);
  });

  it("keeps the available declarations and original offsets in an unfinished nested group", () => {
    const of = annotated(".panel { @STARTING-STYLE { opacity: .5; /* 途中", css);
    expect(of("property")).toEqual(["opacity"]);
    expect(of("number")).toEqual([".5"]);
    expect(of("comment")).toEqual(["/* 途中"]);
  });

  it("keeps top-level conditional groups as rule lists and preserves descriptors", () => {
    const source =
      "@media (width > 2px) { p:hover { margin: 1rem; } }\r\n" +
      "@supports (display: grid) { p { color: #abc; } }\r\n" +
      '@font-face { font-family: "Example"; src: local(Example); }';
    const of = annotated(source, css);
    expect(of("keyword")).toEqual(["@media", "@supports", "@font-face"]);
    expect(of("property")).toEqual(["margin", "color", "font-family", "src"]);
    expect(of("literal")).toEqual(["#abc"]);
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

  it("reads declarations only inside standard page margin boxes within a page rule", () => {
    const of = annotated(
      '@media print { @page :left { margin: 7mm; @TOP-CENTER { content: "月報"; color: #abc; } @bottom-right { content: counter(page); } @top-centre { stray: #bad; } size: A4 } } @layer screen { @top-center { orphan: #bad; } .report { p:hover { color: #def } } }',
      css,
    );
    expect(of("property")).toEqual(["margin", "content", "color", "content", "size", "color"]);
    expect(of("literal")).toEqual(["#abc", "#def"]);
    expect(of("tag")).toEqual(["stray", "orphan", "p", "hover"]);
  });

  it("returns plain source instead of partial token ranges when the token budget runs out", () => {
    expect(tokenize(registry, html, '<p key="v">'.repeat(10), { ...budget, maxTokens: 2 })).toEqual(
      {
        status: "plain",
        reason: "limit",
      },
    );
  });
});
