import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  tokenize,
  validTokens,
  type Language,
  type TokenKind,
} from "../src/index.ts";
import { css } from "../src/languages/css.ts";
import { html, xml } from "../src/languages/markup.ts";

const registry = createRegistry([html, xml, css]);
const budget = { maxTokens: 1000, maxEmbeddedDepth: 0 };

function marked(source: string, language: Language) {
  const result = tokenize(registry, language, source, budget);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens.map((token) => ({ ...token, text: source.slice(token.from, token.to) }));
}

it("uses the same source scanners for HTML, XML derivatives and CSS names and fences", () => {
  for (const [filename, fence, expected] of [
    ["C:\\Doc\\show.HTML", "html", html],
    ["views/index.htm", "HTM", html],
    ["calendar.xml", "xml", xml],
    ["report.XBRL", "xbrl sample", xml],
    ["schema.xsd", "xsd", xml],
    ["logo.svg", "svg", xml],
    ["assets/app.css", "css", css],
  ] as const) {
    expect(registry.forFilename(filename)).toBe(expected);
    expect(registry.forFence(fence)).toBe(expected);
  }
});

it("marks ordinary HTML attributes, comments and references without interpreting source", () => {
  const source =
    "\uFEFF<!doctype html>\r\n<!-- 注記 --><main hidden aria-label='🌱 > &amp;'>\r\n" +
    "<a href=docs/index.html>&#65;&#x6587;</a></main>";
  const expected = [
    ["<!doctype html>", "keyword"],
    ["<!-- 注記 -->", "comment"],
    ["main", "tag"],
    ["hidden", "attribute"],
    ["aria-label", "attribute"],
    ["'🌱 > ", "string"],
    ["&amp;", "literal"],
    ["href", "attribute"],
    ["docs/index.html", "string"],
    ["&#65;&#x6587;", "literal"],
  ];
  const rendered = marked(source, html);
  for (const [text, kind] of expected)
    expect(rendered).toContainEqual(expect.objectContaining({ text, kind }));
  const start = source.indexOf("aria-label");
  expect(rendered).toContainEqual({
    from: start,
    to: start + "aria-label".length,
    text: "aria-label",
    kind: "attribute",
  });
  expect(rendered[0]).toMatchObject({ from: 1 }); // The original UTF-8 BOM's UTF-16 position is retained.
});

it("keeps HTML script/style payload opaque and recognizes RCDATA without parsing nested tags", () => {
  const source =
    "<SCRIPT>let a = '<minor></scripture>'; // script example\r\n</sCrIpT>" +
    "<style>.card { color:red }</style>" +
    "<textarea>sample <b> &amp; </textarea><article>次</article>";
  const tokens = marked(source, html);
  expect(tokens.filter(({ kind }) => kind === "tag").map(({ text }) => text)).toEqual([
    "SCRIPT",
    "sCrIpT",
    "style",
    "style",
    "textarea",
    "textarea",
    "article",
    "article",
  ]);
  expect(tokens.filter(({ kind }) => kind === "literal").map(({ text }) => text)).toEqual([
    "&amp;",
  ]);
  expect(tokens.some(({ text }) => text.includes("let") || text.includes("color"))).toBe(false);
});

it("marks XML prefixes, declaration boundaries, Unicode names and CDATA as literal source", () => {
  const pi = '<?xml version="1.0"?>';
  const doctype =
    '<!DOCTYPE xbrli:xbrl SYSTEM "schema.dtd" [<!-- ] --> <!ENTITY example "a > b">]>';
  const cdata = "<![CDATA[🧾 <child/> &amp;]]>";
  const source =
    "\uFEFF" +
    pi +
    "\r\n" +
    doctype +
    "\r\n" +
    "<xbrli:xbrl xmlns:xbrli='urn:見本'><日本語𐐨名 unit='USD'/>" +
    "<?next sample?>\r\n" +
    cdata +
    "<label>&#x6587;</label></xbrli:xbrl>";
  const tokens = marked(source, xml);
  for (const text of [pi, doctype, "<?next sample?>"])
    expect(tokens).toContainEqual(expect.objectContaining({ text, kind: "keyword" }));
  expect(tokens).toContainEqual(
    expect.objectContaining({ text: "xmlns:xbrli", kind: "attribute" }),
  );
  expect(tokens).toContainEqual(expect.objectContaining({ text: "日本語𐐨名", kind: "tag" }));
  expect(tokens).toContainEqual(expect.objectContaining({ text: cdata, kind: "string" }));
  expect(tokens.filter(({ kind }) => kind === "literal").map(({ text }) => text)).toEqual([
    "&#x6587;",
  ]);
  expect(tokens.some(({ text }) => text === "child")).toBe(false);
});

it("leaves HTML fallback text opaque but keeps the same element names as ordinary XML", () => {
  for (const tag of ["iframe", "xmp", "noembed", "noframes"]) {
    const endTag = tag.toUpperCase();
    const source = `<${tag}>🌿 <card/> &amp; </${tag}-other>\r\n</${endTag}><p/>`;
    const tokens = marked(source, html);
    expect(tokens.filter((t) => t.kind === "tag").map((t) => t.text)).toEqual([tag, endTag, "p"]);
    expect(tokens.some((t) => t.kind === "literal")).toBe(false);
    const xmlSource = `<${tag}><card/> &amp;</${tag}>`;
    expect(
      marked(xmlSource, xml)
        .filter((t) => t.kind === "tag")
        .map((t) => t.text),
    ).toEqual([tag, "card", tag]);
  }
});

it("keeps XML names and entity references whole across non-letter NameChar characters", () => {
  const name = "x:額·期\u203f1";
  const attribute = "\u200c名";
  const reference = "&率·年;";
  const source = `<${name} ${attribute}='${reference}'/>`;
  const tokens = marked(source, xml);
  expect(tokens.filter((t) => t.kind === "tag").map((t) => t.text)).toEqual([name]);
  expect(tokens.filter((t) => t.kind === "attribute").map((t) => t.text)).toEqual([attribute]);
  expect(tokens.filter((t) => t.kind === "literal").map((t) => t.text)).toEqual([reference]);
});

it("reads CSS declarations, units and selectors without decorating strings as structure", () => {
  const source =
    "\uFEFF@media (width >= 640px) { #abc, .b:hover, main:focus {\r\n" +
    '--shade: #abc; margin /* actual comment */ : -1.5rem 25%; content: "🖼 }"; /* note: { */ color: var(--shade) } }\r\n' +
    "@font-face { font-family: '和文'; src: url('font.woff2') }";
  const tokens = marked(source, css);
  const colors = tokens.filter(({ text }) => text === "#abc");
  expect(colors.map(({ kind }) => kind)).toEqual(["attribute", "literal"]);
  expect(tokens.filter(({ kind }) => kind === "property").map(({ text }) => text)).toEqual([
    "--shade",
    "margin",
    "content",
    "color",
    "font-family",
    "src",
  ]);
  for (const [text, kind] of [
    ["@media", "keyword"],
    ["@font-face", "keyword"],
    [".b", "attribute"],
    ["640px", "number"],
    ["-1.5rem", "number"],
    ["25%", "number"],
    ['"🖼 }"', "string"],
    ["/* actual comment */", "comment"],
    ["/* note: { */", "comment"],
    ["var", "function"],
    ["url", "function"],
  ]) {
    expect(tokens).toContainEqual(expect.objectContaining({ text, kind }));
  }
});

it("keeps CSS escapes in the string and resumes after an unescaped newline", () => {
  const continued = "'🖼\\\r\nline'";
  const tokens = marked(".名 { content:" + continued + "; extra: '途中\r\n; padding: 2px }", css);
  for (const text of [continued, "'途中"])
    expect(tokens).toContainEqual(expect.objectContaining({ text, kind: "string" }));
  expect(tokens).toContainEqual(expect.objectContaining({ text: "padding", kind: "property" }));
});

it.each([
  ["LF", "\n", '"', "41"],
  ["CRLF", "\r\n", "'", "000027"],
  ["CR", "\r", '"', "A"],
  ["form feed", "\f", "'", "00000A"],
] as const)(
  "keeps a CSS string across %s consumed by an escaped code point",
  (_label, line, quote, hex) => {
    const value = `${quote}before\\${hex}${line}続く🐈${quote}`;
    const tokens = marked(`.note { content: ${value}; color: #08f; }`, css);
    expect(tokens.filter(({ kind }) => kind === "string").map(({ text }) => text)).toEqual([value]);
    expect(tokens.filter(({ kind }) => kind === "property").map(({ text }) => text)).toEqual([
      "content",
      "color",
    ]);
  },
);

it.each([
  ["one preprocessed newline", "\\41\r\n", "\n"],
  ["one space", "\\41 ", "\n"],
  ["six hex digits", "\\0000417", "\n"],
  ["CSS whitespace only", "\\41\u00a0", "\n"],
] as const)("retains CSS string recovery after %s", (_label, escape, newline) => {
  const fragment = `"first${escape}`;
  const tokens = marked(`.note { content: ${fragment}${newline}; color: #08f; }`, css);
  expect(tokens.filter(({ kind }) => kind === "string").map(({ text }) => text)).toEqual([
    fragment,
  ]);
  expect(tokens.filter(({ kind }) => kind === "property").map(({ text }) => text)).toEqual([
    "content",
    "color",
  ]);
});

it("does not read an unquoted CSS URL as a comment or as declaration structure", () => {
  const value = String.raw`icons/🌿/*spring\)cover.png`;
  for (const fn of ["url", "URL", String.raw`u\72l`]) {
    const source = `.card { background: image-set(${fn}(${value}) 2x); /* note */ color: #fff }`;
    const tokens = marked(source, css);
    expect(tokens.filter((t) => t.kind === "comment").map((t) => t.text)).toEqual(["/* note */"]);
    expect(tokens.filter((t) => t.kind === "property").map((t) => t.text)).toEqual([
      "background",
      "color",
    ]);
    expect(tokens).toContainEqual(expect.objectContaining({ kind: "string", text: value }));
  }
  const quoted = marked(".c { background: url(  'a/*b'  ); color: #fff }", css);
  expect(quoted).toContainEqual(expect.objectContaining({ kind: "string", text: "'a/*b'" }));
  const short = marked(".c { background: url(images/*🌿", css);
  expect(short.at(-1)).toMatchObject({ kind: "string", text: "images/*🌿" });
});

it("on truncated sources never uses an embedded scanner, emits invalid ranges or hides text", () => {
  for (const [language, source] of [
    [html, "<style> .x { color: red }\r\n"],
    [html, '<div data-sample="🌱 > &amp;'],
    [xml, "<xbrli:xbrl><!-- 途中 🧾"],
    [xml, "<![CDATA[未完 <child/>"],
    [css, ":root{ content:'🌱 unfinished"],
    [css, ".example{ /* 未完 🧾"],
  ] as const) {
    const slices: string[] = [];
    let end = 0;
    language.scan({
      source,
      emit(from, to) {
        expect(from).toBeGreaterThanOrEqual(end);
        expect(to).toBeGreaterThan(from);
        slices.push(source.slice(end, from), source.slice(from, to));
        end = to;
      },
      embedded() {
        throw new Error("markup cannot embed or execute code");
      },
    });
    slices.push(source.slice(end));
    expect(slices.join("")).toBe(source);
    marked(source, language);
  }
  expect(
    tokenize(registry, html, '<p id="t"></p>'.repeat(50), { ...budget, maxTokens: 10 }),
  ).toEqual({
    status: "plain",
    reason: "limit",
  });
});

it("does not color ampersand text as a named HTML reference when it has XML-only spelling", () => {
  const source = '<p label="&amp; &draft.name; &日本語;">&path-label; &#X41; &lt;</p>';
  expect(
    marked(source, html)
      .filter((t) => t.kind === "literal")
      .map((t) => t.text),
  ).toEqual(["&amp;", "&#X41;", "&lt;"]);
  expect(
    marked(source, xml)
      .filter((t) => t.kind === "literal")
      .map((t) => t.text),
  ).toEqual(["&amp;", "&draft.name;", "&日本語;", "&path-label;", "&lt;"]);
});

it("classifies descriptors of declaration-only CSS at-rules as properties, not selectors", () => {
  const source =
    "@font-palette-values --paper { font-family: Paper; override-colors: 0 #0bf; }\r\n" +
    "@position-try --above { position-area: top; margin-bottom: 12px; }\r\n" +
    "@view-transition { navigation: auto; }\r\n" +
    "@media (width >= 50px) { article:hover { color: #abd; } }";
  const tokens = marked(source, css);
  expect(tokens.filter((t) => t.kind === "property").map((t) => t.text)).toEqual([
    "font-family",
    "override-colors",
    "position-area",
    "margin-bottom",
    "navigation",
    "color",
  ]);
  expect(tokens.filter((t) => t.kind === "literal").map((t) => t.text)).toEqual(["#0bf", "#abd"]);
  expect(tokens.filter((t) => t.kind === "tag").map((t) => t.text)).toContain("article");
});

it("preserves escaped CSS grouping names and Unicode declarations across a nested selector", () => {
  const source = String.raw`.通知𐐨 { @\6d edia (width > 1e1px) {
    --\1F408 /**/: var(--source, "}; <>");
    &:is(.応答🐈, [aria-label="}"]) { width: calc(1e2px + .25rem); color: #affe; }
    opacity: 2.5e-1;
  } }`;
  const tokens = marked(source, css);
  const of = (kind: TokenKind) =>
    tokens.filter((token) => token.kind === kind).map(({ text }) => text);
  expect(of("keyword")).toEqual([String.raw`@\6d edia`]);
  expect(of("property")).toEqual([String.raw`--\1F408 `, "width", "color", "opacity"]);
  expect(of("number")).toEqual(["1e1px", "1e2px", ".25rem", "2.5e-1"]);
  expect(of("literal")).toEqual(["#affe"]);
  expect(of("string")).toEqual(['"}; <>"', '"}"']);
});

it("reads font feature names as declarations only in their containing feature blocks", () => {
  const source = [
    '@FONT-feature-values "明朝🐈" {',
    "  font-display: swap;",
    "  @stylistic { Formal: 1; formal: 2 }",
    "  @historical-forms { old: 1 }",
    String.raw`  @\73 tyleset { 角𐐨/**/: 1 2 }`,
    "  @character-variant { narrow: 3 2 }",
    "  @swash { flowing: 3 }",
    "  @ornaments { leaf: 1 }",
    "  @annotation { circled: 2 }",
    "  @unknown { untouched: 9 }",
    "}",
    "@styleset { outside: 4 }",
    ".sample { font-variant-alternates: styleset(角𐐨) }",
  ].join("\r\n");
  const tokens = marked(source, css);
  expect(tokens.filter(({ kind }) => kind === "property").map(({ text }) => text)).toEqual([
    "font-display",
    "Formal",
    "formal",
    "old",
    "角𐐨",
    "narrow",
    "flowing",
    "leaf",
    "circled",
    "font-variant-alternates",
  ]);
  expect(tokens.filter(({ kind }) => kind === "function").map(({ text }) => text)).toEqual([
    "styleset",
  ]);
});

it("distinguishes attribute selector names, values and comparison flags from type selectors", () => {
  const source = [
    '@namespace html "urn:html";',
    'article:has([data-状態=準備 I]), [html|lang|=ja], [*|data-\u{10428}="🐈" s], [|hidden] {',
    "  grid-template-columns: [sidebar] 1fr [content] 2fr;",
    "  color: #08f;",
    "}",
  ].join("\r\n");
  const tokens = marked(source, css);
  const of = (kind: TokenKind) => tokens.filter((t) => t.kind === kind).map((t) => t.text);
  expect(of("tag")).toEqual(["article"]);
  expect(of("attribute")).toEqual(["data-状態", "html", "lang", "data-𐐨", "hidden"]);
  expect(of("string")).toEqual(['"urn:html"', "準備", "ja", '"🐈"']);
  expect(of("keyword")).toEqual(["@namespace", "I", "s"]);
  expect(of("property")).toEqual(["grid-template-columns", "color"]);
  expect(of("literal")).toEqual(["#08f"]);
  const local = tokens.find((token) => token.text === "data-𐐨");
  expect(local).toMatchObject({
    from: source.indexOf("data-𐐨"),
    to: source.indexOf("data-𐐨") + "data-𐐨".length,
  });
});

it.each(["@scope", String.raw`@\73 cope`])(
  "recognizes attribute selectors in both root and limit of %s",
  (scope) => {
    const source = [
      scope + ' ([data-役割=editor I]) to ([data-𐐨="🐈" s]) {',
      "  a[data-link] { grid-template-columns: [start] 1fr [end] }",
      "}",
      "@supports (--example: [optional]) { a { color: #08f } }",
    ].join("\r\n");
    const tokens = marked(source, css);
    const of = (kind: TokenKind) =>
      tokens.filter((token) => token.kind === kind).map(({ text }) => text);
    expect(of("attribute")).toEqual(["data-役割", "data-𐐨", "data-link"]);
    expect(of("string")).toEqual(["editor", '"🐈"']);
    expect(of("keyword")).toEqual([scope, "I", "s", "@supports"]);
    expect(of("property")).toEqual(["grid-template-columns", "color"]);
  },
);

it("distinguishes scope boundary type and ID selectors from at-rule values", () => {
  const source = [
    "@scope (main#catalog) to (section#archive) {",
    "  article.card:has(img[data-preview]) { color: #08f; }",
    "}",
    "@supports (--example: #unchanged) { span { color: #123; } }",
  ].join("\n");
  const tokens = marked(source, css);
  const of = (kind: TokenKind) =>
    tokens.filter((token) => token.kind === kind).map(({ text }) => text);
  expect(of("tag")).toEqual(["main", "section", "article", "img", "span"]);
  expect(of("attribute")).toEqual(["#catalog", "#archive", ".card", "data-preview"]);
  expect(of("literal")).toEqual(["#08f", "#123"]);
});

it("keeps CSS attribute escapes and incomplete text in their original ranges", () => {
  const name = String.raw`data-\73 tate`;
  const source = `a[${name} = "unfinished\r\n]\r\n.card { color: #08f }`;
  const tokens = marked(source, css);
  expect(tokens.filter(({ kind }) => kind === "attribute").map(({ text }) => text)).toEqual([
    name,
    ".card",
  ]);
  expect(tokens.filter(({ kind }) => kind === "string").map(({ text }) => text)).toEqual([
    '"unfinished',
  ]);
  expect(tokens.filter(({ kind }) => kind === "property").map(({ text }) => text)).toEqual([
    "color",
  ]);
  expect(marked("a[data-𐐨=準備", css).at(-1)).toEqual({
    kind: "string",
    from: "a[data-𐐨=".length,
    to: "a[data-𐐨=準備".length,
    text: "準備",
  });
});
