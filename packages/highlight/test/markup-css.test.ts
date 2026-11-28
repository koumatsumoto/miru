import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens, type Language } from "../src/index.ts";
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
  expect(rendered[0].from).toBe(1); // The original UTF-8 BOM's UTF-16 position is retained.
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
