import { expect, it } from "vite-plus/test";
import {
  MarkdownLimitError,
  originalCodeText,
  originalCodeWithMap,
  originalRanges,
  parseMarkdown,
  type CodeBlock,
} from "../src/index.ts";
import { renderSpecHtml } from "./spec/render.ts";

it("decides a hard break from the two characters directly before the line ending", () => {
  const source = "> 葉\t  \r\n> 草  \t\r\n> 花\t \r\n> 木";
  for (const dialect of ["commonmark", "gfm"] as const) {
    const document = parseMarkdown(source, { dialect });
    const quote = document.children[0];
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
      throw new Error("quoted paragraph missing");
    const breaks = quote.children[0].children.filter(
      (n) => n.kind === "hardBreak" || n.kind === "softBreak",
    );
    expect(breaks.map((n) => n.kind)).toEqual(["hardBreak", "softBreak", "softBreak"]);
    expect(breaks.map((n) => source.slice(n.range.from, n.range.to))).toEqual([
      "\t  \r\n",
      "  \t\r\n",
      "\t \r\n",
    ]);
    expect(renderSpecHtml(document)).toContain("葉<br />\n草\n花\n木");
  }
});

it("maps fence marks and code body past a partially expanded quote tab", () => {
  const source = ">\t~~~js\r\n>\tconst id = 42;\r\n>\t~~~";
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
    throw new Error("quoted fence missing");
  const block = quote.children[0];
  expect(block.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
    "~~~",
    "js",
    "~~~",
  ]);
  expect(
    originalRanges(block.sourceMap, 0, block.value.length)
      .map(({ from, to }) => source.slice(from, to))
      .join(""),
  ).toBe("const id = 42;\r\n");
});

it("maps the original code value after mixed line endings, partial tabs and virtual EOF", () => {
  const source = "> ~~~csv\r\n>\t猫🐈,犬\r> A,B\n> C,D\r\n> 最後,行";
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
    throw new Error("quoted fence missing");
  const block = quote.children[0];
  expect(block.value).toBe("  猫🐈,犬\nA,B\nC,D\n最後,行\n");
  const { value, sourceMap } = originalCodeWithMap(block, source);
  expect(value).toBe("  猫🐈,犬\rA,B\nC,D\r\n最後,行");
  expect(value).toBe(originalCodeText(block, source));
  const original = (from: number, to: number) =>
    originalRanges(sourceMap, from, to).map((range) => source.slice(range.from, range.to));
  expect(original(0, 2)).toEqual(["\t"]);
  expect(original(value.indexOf("🐈"), value.indexOf("🐈") + 2)).toEqual(["🐈"]);
  expect(original(value.indexOf("\r\n"), value.indexOf("\r\n") + 2)).toEqual(["\r\n"]);
  expect(original(value.indexOf("最後"), value.length + 1)).toEqual(["最後,行"]);
});

it.each(["\n", "\r\n"])("excludes list indentation from blank fenced code lines (%j)", (eol) => {
  const source = [
    "- note",
    "",
    "  ~~~csv",
    '  "東京😀',
    " ",
    "  ",
    "",
    "    ",
    "\t",
    "  \t",
    '  続き",欄',
    "  ~~~",
    "",
  ].join(eol);
  const expectedLines = ['"東京😀', "", "", "", "  ", "  ", "\t", '続き",欄', ""];
  for (const dialect of ["commonmark", "gfm"] as const) {
    const [list] = parseMarkdown(source, { dialect }).children;
    if (list?.kind !== "list") throw new Error("list missing");
    const code = list.children[0]?.children[1];
    if (code?.kind !== "codeBlock") throw new Error("list fence missing");
    expect(code.value).toBe(expectedLines.join("\n"));
    const original = originalCodeWithMap(code, source);
    expect(original.value).toBe(expectedLines.join(eol));
    expect(originalCodeText(code, source)).toBe(original.value);
    expect(code.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
      "~~~",
      "csv",
      "~~~",
    ]);
    expect(
      originalRanges(original.sourceMap, 0, original.value.length).map(({ from, to }) =>
        source.slice(from, to),
      ),
    ).toEqual(['"東京😀', eol, eol, eol, eol, "  ", eol, "\t", eol, "\t", eol, '続き",欄', eol]);
  }
});

it("recognizes block markers at a short logical tab indent inside quotes", () => {
  const match = (source: string, dialect: "commonmark" | "gfm") => {
    const quoted = parseMarkdown(source, { dialect }).children[0];
    if (quoted.kind !== "blockQuote") throw new Error("quote missing");
    return quoted.children;
  };
  for (const dialect of ["commonmark", "gfm"] as const) {
    const cases = [
      ["> \t# Title\r\n", "heading", ["#"]],
      ["> Title\r\n> \t===\r\n", "heading", ["==="]],
      ["> \t2. Item\r\n", "list", ["2."]],
      ["> \t~~~text\r\n> \tvalue\r\n> \t~~~\r\n", "codeBlock", ["~~~", "text", "~~~"]],
      ["> \t> Nested\r\n", "blockQuote", [">"]],
    ] as const;
    for (const [source, kind, markers] of cases) {
      const [block] = match(source, dialect);
      expect(block.kind).toBe(kind);
      const marks = block.kind === "list" ? block.children[0].marks : block.marks;
      expect(marks.map(({ range }) => source.slice(range.from, range.to))).toEqual(markers);
      if (block.kind === "blockQuote") expect(marks[0].range.from).toBe(source.lastIndexOf(">"));
      if (block.kind === "codeBlock") {
        expect(block.value).toBe("value\n");
        expect(
          originalRanges(block.sourceMap, 0, block.value.length)
            .map(({ from, to }) => source.slice(from, to))
            .join(""),
        ).toBe("value\r\n");
      }
    }
    expect(match("> \t2. Item\r\n>\r\n>     outside item\r\n", dialect)).toMatchObject([
      { kind: "list", start: 2, children: [{ children: [{ kind: "paragraph" }] }] },
      { kind: "codeBlock", form: "indented", value: "outside item\n" },
    ]);
    expect(match("> \t~~~\n> \tvalue\n> \t~~~\n> after\ncontinues\n", dialect)).toMatchObject([
      { kind: "codeBlock", value: "value\n" },
      {
        kind: "paragraph",
        children: [{ value: "after" }, { kind: "softBreak" }, { value: "continues" }],
      },
    ]);
  }
});

it.each(["commonmark", "gfm"] as const)(
  "keeps Setext body fragments separate from quote prefixes and its underline in %s",
  (dialect) => {
    const source = ">\t最初🐈\r\n>\t次の行𐐨\r\n>\t---   ";
    const [quote] = parseMarkdown(source, { dialect }).children;
    const heading = quote.kind === "blockQuote" && quote.children[0];
    if (!heading || heading.kind !== "heading") throw new Error("Setext heading missing");
    expect(heading).toMatchObject({ form: "setext", level: 2 });
    const content = (range: { from: number; to: number }) => source.slice(range.from, range.to);
    expect(heading.sourceRanges?.map(content)).toEqual(["最初🐈\r\n", "次の行𐐨\r\n"]);
    expect(heading.marks.map(({ range }) => content(range))).toEqual(["---"]);
    expect(heading.range.to).toBe(source.length);
  },
);

it("keeps a root-level tab before a block marker or a potential closing fence as code", () => {
  const options = { dialect: "gfm" } as const;
  const source = "\t# Title\r\n\t2. Item\r\n\t~~~text\r\n\t> Nested\r\n";
  expect(parseMarkdown(source, options).children).toMatchObject([
    { kind: "codeBlock", form: "indented", value: "# Title\n2. Item\n~~~text\n> Nested\n" },
  ]);
  expect(parseMarkdown("~~~\n\t~~~\n~~~\n", options).children).toMatchObject([
    { kind: "codeBlock", form: "fenced", value: "\t~~~\n" },
  ]);
});

it("keeps a code line containing only an ideographic space and continues parsing", () => {
  const source = "    \u3000\n\n# next\n\n\u3000本文\u3000";
  for (const dialect of ["commonmark", "gfm"] as const) {
    const doc = parseMarkdown(source, { dialect, limits: { maxNodes: 20, maxDepth: 4 } });
    expect(doc.children).toMatchObject([
      { kind: "codeBlock", value: "\u3000\n" },
      { kind: "heading", level: 1 },
      { kind: "paragraph", children: [{ kind: "text", value: "\u3000本文\u3000" }] },
    ]);
  }
});

it("records real table pipes and only the reference label across physical lines", () => {
  const source =
    '>\t| a \\| a | b |\r\n>\t| --- | --- |\r\n>\t| c | d |\r\n\r\n[参照\r\n 続き]: url "title"';
  const [quote, definition] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "table")
    throw new Error("quoted table missing");
  const table = quote.children[0];
  const pipes = table.marks.filter((mark) => mark.role === "tablePipe");
  expect(pipes).toHaveLength(9);
  expect(pipes.every(({ range }) => source.slice(range.from, range.to) === "|")).toBe(true);
  expect(pipes.some(({ range }) => range.from === source.indexOf("\\|") + 1)).toBe(false);
  expect(definition).toMatchObject({ kind: "definition", label: "参照 続き" });
  expect(definition.marks.map(({ range }) => source.slice(range.from, range.to)).join("")).toBe(
    "参照\r\n 続き",
  );
});

it("ends a GFM table before a list or indented code, without losing ordinary rows", () => {
  const prefix = "| A | B |\r\n| --- | --- |\r\n| known | row |\r\nshort\r\n";
  for (const [opener, kind] of [
    ["2. Next item", "list"],
    ["-", "list"],
    ["    a = b", "codeBlock"],
    ["\ta = b", "codeBlock"],
  ]) {
    const source = prefix + opener + "\r\n";
    const [table, next] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (table.kind !== "table") throw new Error("table missing");
    expect(table.range).toEqual({ from: 0, to: prefix.length });
    expect(table.rows).toMatchObject([
      [{ children: [{ value: "known" }] }, { children: [{ value: "row" }] }],
      [{ children: [{ value: "short" }] }, { children: [] }],
    ]);
    expect(next).toMatchObject({ kind, range: { from: prefix.length, to: source.length } });
    if (opener.startsWith("2.")) expect(next).toMatchObject({ start: 2 });
    if (kind === "codeBlock") expect(next).toMatchObject({ form: "indented", value: "a = b\n" });
  }
});

it("only allows lazy container continuation in an open paragraph, not a GFM table", () => {
  const options = { dialect: "gfm" } as const;
  for (const [container, tableLines] of [
    ["blockQuote", "> | A | B |\n> | --- | --- |\n> | valid | row |\n"],
    ["list", "- | A | B |\n  | --- | --- |\n  | valid | row |\n"],
    ["blockQuote", "> > | A | B |\n> > | --- | --- |\n> > | valid | row |\n"],
  ]) {
    const [inside, outside] = parseMarkdown(tableLines + "outside\n", options).children;
    expect(inside).toMatchObject({ kind: container, range: { from: 0, to: tableLines.length } });
    expect(outside).toMatchObject({ kind: "paragraph", children: [{ value: "outside" }] });
  }
  expect(parseMarkdown("> | header |\n| --- |", options).children).toMatchObject([
    { kind: "blockQuote", children: [{ kind: "paragraph" }] },
  ]);
  expect(
    parseMarkdown("> | header |\n> | --- |\n> | row |\noutside\n> new quote", options).children.map(
      ({ kind, marks }) => [kind, marks.filter(({ role }) => role === "quoteMarker").length],
    ),
  ).toEqual([
    ["blockQuote", 3],
    ["paragraph", 0],
    ["blockQuote", 1],
  ]);
  expect(renderSpecHtml(parseMarkdown("> first\ncontinues", options))).toBe(
    "<blockquote>\n<p>first\ncontinues</p>\n</blockquote>\n",
  );
  expect(renderSpecHtml(parseMarkdown("- first\ncontinues", options))).toBe(
    "<ul>\n<li>first\ncontinues</li>\n</ul>\n",
  );
});

it("decodes the table's pipe escapes before inline parsing and preserves source marks", () => {
  const escapeTwice = "\\".repeat(2) + "|";
  const code = "`a" + escapeTwice + "b`";
  const raw = '<span title="a\\|b">';
  const source = [
    ">\t| Code | Plain | HTML | Final |",
    ">\t| --- | --- | --- | --- |",
    `>\t| ${code} | text${escapeTwice}value | ${raw}x</span> | after |`,
  ].join("\r\n");
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "table")
    throw new Error("quoted table missing");
  const table = quote.children[0];
  const [codeCell, textCell, htmlCell, lastCell] = table.rows[0];
  const codeNode = codeCell.children[0];
  expect(codeNode).toMatchObject({ kind: "codeSpan", value: "a\\|b" });
  expect(source.slice(codeNode.range.from, codeNode.range.to)).toBe(code);
  expect(codeNode.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual(["`", "`"]);
  expect(textCell.children).toMatchObject([{ kind: "text", value: "text|value" }]);
  expect(lastCell.children).toMatchObject([{ kind: "text", value: "after" }]);
  const rawNode = htmlCell.children[0];
  if (rawNode.kind !== "rawHtml") throw new Error("inline HTML missing");
  expect(rawNode.value).toBe('<span title="a|b">');
  const pipe = rawNode.value.indexOf("|");
  expect(
    originalRanges(rawNode.sourceMap, pipe, pipe + 1)
      .map(({ from, to }) => source.slice(from, to))
      .join(""),
  ).toBe("\\|");
  expect(table.marks.filter(({ role }) => role === "tablePipe")).toHaveLength(15);
});

it("keeps original positions across a wide quoted table with tabs, emoji and empty cells", () => {
  const count = 96;
  const row = (cell: (index: number) => string) =>
    ">\t| " + Array.from({ length: count }, (_, index) => cell(index)).join(" | ") + " |";
  const source = [
    row((index) => `列${index}`),
    row(() => "---"),
    row((index) => (index === 48 ? "\t" : `\t🐈${index}\\|項目\t`)),
  ].join("\r\n");
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "table")
    throw new Error("quoted table missing");
  const table = quote.children[0];
  const [cells] = table.rows;
  expect(cells).toHaveLength(count);
  expect(cells[48].children).toEqual([]);
  for (const index of [0, 47, 49, 95]) {
    const [item] = cells[index].children;
    expect(item).toMatchObject({ kind: "text", value: `🐈${index}|項目` });
    expect(source.slice(item.range.from, item.range.to)).toBe(`🐈${index}\\|項目`);
  }
  const pipes = table.marks.filter(({ role }) => role === "tablePipe");
  expect(pipes).toHaveLength(3 * (count + 1));
  expect(pipes.every(({ range }) => source.slice(range.from, range.to) === "|")).toBe(true);
});

it.each([
  ["a vertical tab", "\v"],
  ["a form feed", "\f"],
])("treats %s as link whitespace only in GFM, including reference definitions", (_label, space) => {
  const inline = `[inline](${space}guide.md${space}"Guide"${space})`;
  const definition = `[ref]:${space}help.md${space}"Help"${space}`;
  const source = [inline, definition, "[ref]"].join("\r\n\r\n");
  expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
    {
      kind: "paragraph",
      children: [
        {
          kind: "link",
          destination: "guide.md",
          title: "Guide",
          range: { from: 0, to: inline.length },
        },
      ],
    },
    { kind: "definition", destination: "help.md", title: "Help" },
    { kind: "paragraph", children: [{ kind: "link", destination: "help.md", title: "Help" }] },
  ]);
  expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject(
    [inline, definition, "[ref]"].map((value) => ({
      kind: "paragraph",
      children: [{ kind: "text", value }],
    })),
  );
});

it.each(["commonmark", "gfm"] as const)(
  "%s drops continuation indentation from a named link title without moving its source marks",
  (dialect) => {
    const source =
      "> 猫🐈 [案内][GUIDE\r\n> \tREF]\r\n>\r\n" +
      '> [guide\r\n>   ref]: <manual install.md> "  最初 &NewLine;  残す \\"引用\\"\r\n' +
      '>     次の  行  \r\n>   "\r\n';
    const title = '  最初 \n  残す "引用"\n次の  行  \n';
    const [quote] = parseMarkdown(source, { dialect }).children;
    if (quote?.kind !== "blockQuote") throw new Error("Quoted reference missing");
    const [paragraph, definition] = quote.children;
    if (paragraph?.kind !== "paragraph" || definition?.kind !== "definition")
      throw new Error("Missing link or definition block");
    const link = paragraph.children.find((node) => node.kind === "link");
    if (!link) throw new Error("Named link missing");

    expect(link).toMatchObject({ destination: "manual install.md", title });
    expect(definition).toMatchObject({
      label: "guide ref",
      destination: "manual install.md",
      title,
    });
    expect(source.slice(link.range.from, link.range.to)).toBe("[案内][GUIDE\r\n> \tREF]");
    const text = ({ range }: { range: { from: number; to: number } }) =>
      source.slice(range.from, range.to);
    expect(link.marks.filter(({ role }) => role === "linkDestination").map(text)).toEqual([
      "[GUIDE",
      "\r\n",
      "REF]",
    ]);
    expect(definition.marks.map(text)).toEqual(["guide", "\r\n", "  ref"]);
  },
);

it.each(["commonmark", "gfm"] as const)(
  "%s keeps distinct Japanese image references even when their labels look alike",
  (dialect) => {
    const spellings = ["が STRASSE", "か\u3099\tStrasse", "が\u3000strasse"];
    const source = [
      "\uFEFF> 🐈 " + spellings.map((label) => "![" + label + "]").join(" / "),
      "",
      "[が   Straße]: composed.png",
      "[か\u3099 Straße]: combining.png",
      "[が\u3000Straße]: wide-space.png",
      "[が strasse]: later.png",
    ].join("\r\n");
    const [quote] = parseMarkdown(source, { dialect }).children;
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
      throw new Error("quoted images missing");
    const images = quote.children[0].children.flatMap((node) =>
      node.kind === "image" ? [node] : [],
    );
    expect(images.map((image) => image.destination)).toEqual([
      "composed.png",
      "combining.png",
      "wide-space.png",
    ]);
    for (const [index, image] of images.entries()) {
      const label = spellings[index];
      const from = source.indexOf("![" + label + "]") + 2;
      const range = { from, to: from + label.length };
      expect(image.children).toMatchObject([{ kind: "text", value: label, range }]);
      expect(image.marks.filter((mark) => mark.role === "linkLabel")).toEqual([
        { role: "linkLabel", range },
      ]);
    }
  },
);

it("limits the original reference label to 999 Unicode code points before case folding", () => {
  for (const dialect of ["commonmark", "gfm"] as const) {
    for (const label of ["🐈".repeat(999), "ß".repeat(999)]) {
      const definition = `[${label}]: /details`;
      const source = `${definition}\n\n[${label}] [${label}][] [details][${label}]`;
      const [def, paragraph] = parseMarkdown(source, { dialect }).children;
      expect(def.kind).toBe("definition");
      expect(def.marks.map(({ range }) => source.slice(range.from, range.to)).join("")).toBe(label);
      if (paragraph.kind !== "paragraph") throw new Error("reference paragraph missing");
      expect(paragraph.children.filter(({ kind }) => kind === "link")).toMatchObject([
        { destination: "/details" },
        { destination: "/details" },
        { destination: "/details" },
      ]);
    }
    for (const label of ["🐈".repeat(1000), "a".repeat(998) + "\\]"]) {
      const source = `[${label}]: /details\n\n[${label}]`;
      const doc = parseMarkdown(source, { dialect });
      expect(doc.children.map(({ kind }) => kind)).toEqual(["paragraph", "paragraph"]);
    }
  }
});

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
it("maps decoded multi-code-point text and supplementary characters to their authored emphasis", () => {
  const first = "か\u3099&NotEqualTilde;";
  const second = "𠮷&#x1F408;";
  const rawCode = "`&NotEqualTilde;`";
  const source = "\uFEFF> 例🐈: **" + first + "\r\n> " + second + "** と " + rawCode;
  const original = ({ from, to }: { from: number; to: number }) => source.slice(from, to);

  for (const dialect of ["commonmark", "gfm"] as const) {
    const [quote] = parseMarkdown(source, { dialect }).children;
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
      throw new Error("quoted emphasis missing");
    const [, strong, , code] = quote.children[0].children;
    if (strong.kind !== "strong" || code.kind !== "codeSpan")
      throw new Error("inline blocks missing");
    expect(strong.children).toMatchObject([
      { kind: "text", value: "か\u3099\u2242\u0338" },
      { kind: "softBreak" },
      { kind: "text", value: "𠮷🐈" },
    ]);
    expect(strong.children.map((node) => original(node.range))).toEqual([first, "\r\n", second]);
    expect(strong.sourceRanges?.map(original).join("")).toBe("**" + first + "\r\n" + second + "**");
    expect(strong.marks.map(({ range }) => original(range))).toEqual(["**", "**"]);
    expect(code.value).toBe("&NotEqualTilde;");
    expect(original(code.range)).toBe(rawCode);
  }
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

it("counts actual nodes including the document and merged text", () => {
  const text = "word ".repeat(52_000).trimEnd();
  const options = { dialect: "gfm", limits: { maxNodes: 3, maxDepth: 2 } } as const;
  expect(parseMarkdown(text, options).children).toMatchObject([
    { kind: "paragraph", children: [{ kind: "text", value: text }] },
  ]);
  expect(() => parseMarkdown(text, { ...options, limits: { maxNodes: 2, maxDepth: 2 } })).toThrow(
    MarkdownLimitError,
  );
});

it("keeps hanging indents inside an ongoing paragraph in quotes and list items", () => {
  const options = { dialect: "commonmark" } as const;
  expect(renderSpecHtml(parseMarkdown("> first\n>     second\nlast", options))).toBe(
    "<blockquote>\n<p>first\nsecond\nlast</p>\n</blockquote>\n",
  );
  expect(renderSpecHtml(parseMarkdown("- first\n      second\nlast", options))).toBe(
    "<ul>\n<li>first\nsecond\nlast</li>\n</ul>\n",
  );
});

it("uses the remaining backticks after an escape as a code span opener", () => {
  const source = "\\\x60\x60cmd\x60";
  const tree = parseMarkdown(source, { dialect: "commonmark" });
  expect(renderSpecHtml(tree)).toBe("<p>\x60<code>cmd</code></p>\n");
  expect(tree.children).toMatchObject([
    {
      kind: "paragraph",
      children: [
        { kind: "text", range: { from: 0, to: 2 } },
        { kind: "codeSpan", range: { from: 2, to: 7 } },
      ],
    },
  ]);
});

it("keeps GFM autolinks inside literal brackets and avoids nesting within links", () => {
  const options = { dialect: "gfm" } as const;
  expect(
    renderSpecHtml(
      parseMarkdown("The [ character is documented at https://docs.example.org", options),
    ),
  ).toBe(
    '<p>The [ character is documented at <a href="https://docs.example.org">https://docs.example.org</a></p>\n',
  );
  expect(renderSpecHtml(parseMarkdown("[visit https://docs.example.org](/docs)", options))).toBe(
    '<p><a href="/docs">visit https://docs.example.org</a></p>\n',
  );
  expect(
    renderSpecHtml(parseMarkdown("[https://docs.example.org/**bold** label](/docs)", options)),
  ).toBe('<p><a href="/docs">https://docs.example.org/<strong>bold</strong> label</a></p>\n');
});

it.each([
  ["https://docs.example.org/v1", "(local.png)", "https://docs.example.org/v1"],
  ["www.example.org/dir\\[x\\]", "[図]", "www.example.org/dir[x]"],
  ["https://docs.example.org/**old** label", "(local.png)", "https://docs.example.org/old label"],
  [
    "参考 [https://docs.example.org/**旧章**] を使う",
    "(local.png)",
    "参考 [https://docs.example.org/旧章] を使う",
  ],
])("keeps the local image when its label contains %s", (label, target, alt) => {
  const authored = "![" + label + "]" + target;
  const source = "図🐈 " + authored + " / 終\r\n\r\n[図]: local.png";
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const paragraph = doc.children[0];
  if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
  const image = paragraph.children[1];
  if (image.kind !== "image") throw new Error("local image missing");
  expect(image.destination).toBe("local.png");
  expect(source.slice(image.range.from, image.range.to)).toBe(authored);
  expect(image.marks.map(({ role, range }) => [role, source.slice(range.from, range.to)])).toEqual([
    ["linkDelimiter", "!["],
    ["linkLabel", label],
    ["linkDelimiter", "]"],
    ["linkDestination", target],
  ]);
  expect(renderSpecHtml(doc)).toBe('<p>図🐈 <img src="local.png" alt="' + alt + '" /> / 終</p>\n');
});

it("keeps an unresolved image literal without consuming the following text or link", () => {
  const source = "![see https://docs.example.org/v1] absent; https://reader.example.org/a[1]";
  const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
  expect(
    paragraph.children.map((node) => [node.kind, source.slice(node.range.from, node.range.to)]),
  ).toEqual([
    ["text", "![see "],
    ["link", "https://docs.example.org/v1"],
    ["text", "] absent; "],
    ["link", "https://reader.example.org/a[1]"],
  ]);
});

it.each([
  ["\\[日🐈\\]", "[日🐈]"],
  ["\\]", "]"],
  ["\\\\[day]", "\\[day]"],
  ["\\\\\\[day\\]", "\\[day]"],
] as const)("keeps escaped brackets in a GFM link's URL-like label (%s)", (raw, value) => {
  const label = "https://docs.example.invalid/guide" + raw;
  const markup = "[" + label + " now](#guide)";
  const source = "確認 " + markup + "。";
  const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
  const links = paragraph.children.filter((node) => node.kind === "link");
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({
    destination: "#guide",
    children: [{ kind: "text", value: "https://docs.example.invalid/guide" + value + " now" }],
  });
  expect(source.slice(links[0].range.from, links[0].range.to)).toBe(markup);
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

it("keeps an equals-only opening line as a lazily continued paragraph", () => {
  for (const dialect of ["commonmark", "gfm"] as const) {
    const source = "> \t===\r\n🌱 beyond";
    const doc = parseMarkdown(source, { dialect });
    const [quote] = doc.children;
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
      throw new Error("quoted paragraph missing");
    expect(renderSpecHtml(doc)).toBe("<blockquote>\n<p>===\n🌱 beyond</p>\n</blockquote>\n");
    expect(quote.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([">"]);
    expect(
      quote.children[0].children.map(({ range }) => source.slice(range.from, range.to)),
    ).toEqual(["===", "\r\n", "🌱 beyond"]);
    expect(renderSpecHtml(parseMarkdown("- =\noutside\n", { dialect }))).toBe(
      "<ul>\n<li>=\noutside</li>\n</ul>\n",
    );
    expect(renderSpecHtml(parseMarkdown("> real\r\n> \t===\r\noutside", { dialect }))).toBe(
      "<blockquote>\n<h1>real</h1>\n</blockquote>\n<p>outside</p>\n",
    );
  }
});

it("normalizes GFM's additional ASCII whitespace without changing CommonMark labels or ranges", () => {
  const source =
    "[\vStraße\fCloud]: /gfm-first\r\n[STRASSE Cloud]: /commonmark\r\n\r\n" +
    "[案内][strasse cloud]\r\n\r\n[Straße\vCloud][]";
  const [first, second, full, collapsed] = parseMarkdown(source, { dialect: "gfm" }).children;
  expect(first).toMatchObject({ kind: "definition", label: "strasse cloud" });
  expect(first.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
    "\vStraße\fCloud",
  ]);
  expect(second).toMatchObject({ kind: "definition", label: "strasse cloud" });
  expect(full).toMatchObject({ children: [{ kind: "link", destination: "/gfm-first" }] });
  expect(collapsed).toMatchObject({ children: [{ kind: "link", destination: "/gfm-first" }] });
  const commonmark = parseMarkdown(source, { dialect: "commonmark" }).children;
  expect(commonmark[0]).toMatchObject({ kind: "definition", label: "\vstrasse\fcloud" });
  expect(commonmark[2]).toMatchObject({ children: [{ kind: "link", destination: "/commonmark" }] });
  expect(commonmark[3]).toMatchObject({ children: [{ kind: "text", value: "[Straße\vCloud][]" }] });
});

it("preserves the source range of a task marker with a GFM whitespace character", () => {
  const source = "> \t- [\t]\f🌱 later\r\n";
  const [quote] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "list")
    throw new Error("quoted task list missing");
  const [item] = quote.children[0].children;
  expect(item.task).toBe("unchecked");
  expect(item.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual(["-", "[\t]"]);
  expect(item.children[0]).toMatchObject({ children: [{ value: "🌱 later" }] });
});

it("ends a GFM table at a lone structural pipe without consuming the next paragraph", () => {
  const header = "| A | B |\r\n| --- | --- |\r\n";
  const rows = "| |\r\n\\|\r\n";
  const source = header + rows + "  |  \r\nNotes.";
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const [table, paragraph] = doc.children;
  if (table.kind !== "table" || paragraph?.kind !== "paragraph")
    throw new Error("expected a table followed by a paragraph");
  expect(table.rows).toHaveLength(2);
  expect(table.rows[0].map((cell) => cell.children)).toEqual([[], []]);
  expect(table.rows[1][0].children).toMatchObject([{ kind: "text", value: "|" }]);
  expect(table.range.to).toBe(header.length + rows.length);
  expect(paragraph.children.map(({ range }) => source.slice(range.from, range.to))).toEqual([
    "|",
    "  \r\n",
    "Notes.",
  ]);
  expect(renderSpecHtml(parseMarkdown(header + "|\r\nNext", { dialect: "gfm" }))).toBe(
    "<table>\n<thead>\n<tr>\n<th>A</th>\n<th>B</th>\n</tr>\n</thead>\n</table>\n<p>|\nNext</p>\n",
  );
});

it("keeps two adjacent GFM tables separate without turning a setext line into a table delimiter", () => {
  const first = "| 状態 | 備考 |\r\n| --- | --- |\r\n| 準備 | 猫🐈 |\r\n";
  const second = "| 担当 |\r\n| :---: |\r\n| 杏 |\r\n";
  const source = first + second;
  const [status, owner] = parseMarkdown(source, { dialect: "gfm" }).children;
  expect(status).toMatchObject({
    kind: "table",
    range: { from: 0, to: first.length },
    rows: [[{ children: [{ value: "準備" }] }, { children: [{ value: "猫🐈" }] }]],
  });
  expect(owner).toMatchObject({
    kind: "table",
    range: { from: first.length, to: source.length },
    align: ["center"],
    header: [{ children: [{ value: "担当" }] }],
    rows: [[{ children: [{ value: "杏" }] }]],
  });
  const control = "| 状況 |\n| --- |\nordinary row\n---\n";
  expect(parseMarkdown(control, { dialect: "gfm" }).children).toMatchObject([
    { kind: "table", rows: [[{ children: [{ value: "ordinary row" }] }]] },
    { kind: "thematicBreak" },
  ]);
});

it("resolves a GFM reference definition directly after a table without dropping literal rows", () => {
  const intro = "Read the [guide][setup].\r\n\r\n";
  const table =
    "| [案内][setup] |\r\n| --- |\r\n| [手順][setup] |\r\n| [note]: /literal |\r\n[draft]:\r\n";
  const definition = '[setup]: /guide "手順"\r\n';
  const source = intro + table + definition;
  const [paragraph, details, defined] = parseMarkdown(source, { dialect: "gfm" }).children;
  const link = { kind: "link", destination: "/guide", title: "手順" };
  expect(paragraph).toMatchObject({
    kind: "paragraph",
    children: [{ value: "Read the " }, link, { value: "." }],
  });
  expect(details).toMatchObject({
    kind: "table",
    range: { from: intro.length, to: intro.length + table.length },
    header: [{ children: [link] }],
    rows: [
      [{ children: [link] }],
      [{ children: [{ value: "[note]: /literal" }] }],
      [{ children: [{ value: "[draft]:" }] }],
    ],
  });
  expect(defined).toMatchObject({
    kind: "definition",
    label: "setup",
    range: { from: intro.length + table.length, to: source.length },
  });
  expect(defined.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual(["setup"]);
});

it("recognizes a GFM definition destination on the next line, not another table row", () => {
  const table = "| [案内][setup] |\r\n| --- |\r\n| [手順][setup] |\r\n";
  for (const indent of ["", "  "]) {
    const source = table + "[setup]:\r\n" + indent + "/guide\r\n";
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "table",
        range: { from: 0, to: table.length },
        header: [{ children: [{ kind: "link", destination: "/guide" }] }],
      },
      {
        kind: "definition",
        destination: "/guide",
        range: { from: table.length, to: source.length },
      },
    ]);
  }
  const source = "| 状況 |\n| --- |\n[literal]:\n| row |\n[second]:\n---\n";
  expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
    {
      kind: "table",
      rows: [
        [{ children: [{ value: "[literal]:" }] }],
        [{ children: [{ value: "row" }] }],
        [{ children: [{ value: "[second]:" }] }],
      ],
    },
    { kind: "thematicBreak" },
  ]);
});

it("only closes tracked code at the owning quote depth before resuming laziness", () => {
  for (const dialect of ["commonmark", "gfm"] as const) {
    const source =
      "> > ~~~js\r\n> > const x = 1;\r\n> > > ~~~\r\n> > ~~~\r\n> > First\r\nSecond\r\n";
    const doc = parseMarkdown(source, { dialect });
    expect(renderSpecHtml(doc)).toBe(
      '<blockquote>\n<blockquote>\n<pre><code class="language-js">const x = 1;\n&gt; ~~~\n' +
        "</code></pre>\n<p>First\nSecond</p>\n</blockquote>\n</blockquote>\n",
    );
    const [outer] = doc.children;
    if (outer.kind !== "blockQuote" || outer.children[0]?.kind !== "blockQuote")
      throw new Error("expected two quote levels");
    const [code, paragraph] = outer.children[0].children;
    expect(code.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
      "~~~",
      "js",
      "~~~",
    ]);
    expect(paragraph.range.to).toBe(source.length);
    expect(
      renderSpecHtml(parseMarkdown("> > ~~~\n> > Inside\n> Outside\nLater\n", { dialect })),
    ).toBe(
      "<blockquote>\n<blockquote>\n<pre><code>Inside\n</code></pre>\n</blockquote>\n" +
        "<p>Outside\nLater</p>\n</blockquote>\n",
    );
    expect(
      renderSpecHtml(parseMarkdown("> > ~~~\n> > Inside\n> ~~~\n> Code\nOutside\n", { dialect })),
    ).toBe(
      "<blockquote>\n<blockquote>\n<pre><code>Inside\n</code></pre>\n</blockquote>\n" +
        "<pre><code>Code\n</code></pre>\n</blockquote>\n<p>Outside</p>\n",
    );
    expect(
      renderSpecHtml(parseMarkdown("> - ~~~\n>   Code\n>   ~~~\n>   First\nSecond\n", { dialect })),
    ).toBe(
      "<blockquote>\n<ul>\n<li>\n<pre><code>Code\n</code></pre>\nFirst\nSecond</li>\n</ul>\n</blockquote>\n",
    );
  }
});

it("recovers fenced code text with original endings, EOF and split tabs", () => {
  const cases = [
    ["~~~\nx", "x"],
    ["  ~~~\n\tx\n  ~~~", "  x\n"],
    ["> ~~~\r> 猫\r> ~~~", "猫\r"],
    ["> ~~~\r\n> 猫\r\n> ~~~", "猫\r\n"],
  ] as const;
  for (const [source, expected] of cases) {
    const first = parseMarkdown(source, { dialect: "gfm" }).children[0];
    const code = first.kind === "blockQuote" ? first.children[0] : first;
    expect(code.kind).toBe("codeBlock");
    if (code.kind !== "codeBlock") throw new Error("Missing code block");
    expect(originalCodeText(code, source)).toBe(expected);
  }
});

it("keeps an actual ASCII DEL literal out of URI autolinks but accepts the encoded spelling", () => {
  const bad = "<https://example.invalid/a\u007fb>";
  const escaped = "<https://example.invalid/a%7Fb>";
  const nonAscii = "<https://example.invalid/花>";
  const source = bad + " " + escaped + " " + nonAscii;
  for (const dialect of ["commonmark", "gfm"] as const) {
    const paragraph = parseMarkdown(source, { dialect }).children[0];
    if (paragraph.kind !== "paragraph") throw new Error("line missing");
    const links = paragraph.children.filter((node) => node.kind === "link");
    expect(links.map((node) => source.slice(node.range.from, node.range.to))).toEqual([
      escaped,
      nonAscii,
    ]);
    expect(paragraph.children[0]).toMatchObject({ kind: "text", value: bad + " " });
  }
});

it.each([
  ["*foo***bar*", "<em>foo</em>*<em>bar</em>", [0, 4, 6, 10]],
  ["a*foo *bar**", "a*foo <em>bar</em>*", [6, 10]],
  ["_one:___!two_", "<em>one:</em>_<em>!two</em>", [0, 5, 7, 12]],
] as const)(
  "pairs %s using the original delimiter runs and marks only consumed characters",
  (source, html, offsets) => {
    for (const dialect of ["commonmark", "gfm"] as const) {
      const document = parseMarkdown(source, { dialect });
      expect(renderSpecHtml(document)).toBe("<p>" + html + "</p>\n");
      const paragraph = document.children[0];
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      const marks = paragraph.children.flatMap((node) => node.marks);
      expect(marks).toEqual(
        offsets.map((from) => ({ role: "emphasisDelimiter", range: { from, to: from + 1 } })),
      );
    }
  },
);

it.each([
  ["an emoji before emphasis", "🚧_準備中_", "🚧<em>準備中</em>", "_準備中_", "emphasis"],
  [
    "a currency sign after strong emphasis",
    "__合計__￥",
    "<strong>合計</strong>￥",
    "__合計__",
    "strong",
  ],
] as const)("treats %s as punctuation only in CommonMark", (_name, source, html, marked, kind) => {
  const gfm = parseMarkdown(source, { dialect: "gfm" });
  expect(gfm.children).toMatchObject([
    {
      kind: "paragraph",
      children: [{ kind: "text", value: source, range: { from: 0, to: source.length }, marks: [] }],
    },
  ]);

  const commonmark = parseMarkdown(source, { dialect: "commonmark" });
  const from = source.indexOf(marked);
  const paragraph = commonmark.children[0];
  if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
  const style = paragraph.children.find((node) => node.kind === kind);
  expect(style?.range).toEqual({ from, to: from + marked.length });
  const delimiter = kind === "emphasis" ? "_" : "__";
  expect(style?.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
    delimiter,
    delimiter,
  ]);
  expect(renderSpecHtml(commonmark)).toBe("<p>" + html + "</p>\n");
});

it.each([
  ["asterisks", "経路*🚧*", "経路<em>🚧</em>"],
  ["tildes", "最新~~✨~~", "最新<del>✨</del>"],
] as const)("uses GFM's symbol rule with %s next to a letter", (_name, source, html) => {
  expect(renderSpecHtml(parseMarkdown(source, { dialect: "gfm" }))).toBe("<p>" + html + "</p>\n");
  expect(renderSpecHtml(parseMarkdown(source, { dialect: "commonmark" }))).toBe(
    "<p>" + source + "</p>\n",
  );
});

it("keeps ASCII and Japanese punctuation and spaced symbols valid before underscores", () => {
  const source = "$_合計_$ 「_例_」 🚧 _準備中_";
  const expected = "<p>$<em>合計</em>$ 「<em>例</em>」 🚧 <em>準備中</em></p>\n";
  for (const dialect of ["commonmark", "gfm"] as const)
    expect(renderSpecHtml(parseMarkdown(source, { dialect }))).toBe(expected);
});

it("rejects NaN limits instead of silently parsing with that bound disabled", () => {
  for (const dialect of ["commonmark", "gfm"] as const) {
    const empty = parseMarkdown("", { dialect });
    for (const limits of [
      { maxNodes: NaN, maxDepth: 0 },
      { maxNodes: 1, maxDepth: NaN },
    ]) {
      expect(() => parseMarkdown("", { dialect, limits })).toThrow(MarkdownLimitError);
    }
    expect(parseMarkdown("", { dialect, limits: { maxNodes: 1, maxDepth: 0 } })).toEqual(empty);
    expect(() => parseMarkdown("", { dialect, limits: { maxNodes: 0, maxDepth: 0 } })).toThrow(
      MarkdownLimitError,
    );
    const source = "> test";
    expect(
      parseMarkdown(source, { dialect, limits: { maxNodes: Infinity, maxDepth: Infinity } }),
    ).toEqual(parseMarkdown(source, { dialect }));
  }
});

it.each(["\u2028", "\u2029"])(
  "keeps the Unicode separator %j inside fenced code metadata",
  (separator) => {
    for (const dialect of ["commonmark", "gfm"] as const) {
      for (const fence of ["~~~", "```"]) {
        const info = "ts" + separator + "例🐈";
        const source = "> " + fence + info + "\r\n> *literal*\r\n> " + fence;
        const [outer] = parseMarkdown(source, { dialect }).children;
        if (outer.kind !== "blockQuote") throw new Error("quote missing");
        const [code] = outer.children;
        if (code.kind !== "codeBlock" || outer.children.length !== 1)
          throw new Error("expected one fenced block");
        expect(code.info).toBe(info);
        expect(originalCodeText(code, source)).toBe("*literal*\r\n");
        expect(code.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
          fence,
          info,
          fence,
        ]);
      }
    }
  },
);

it("projects each row of a long mixed-ending code fence without inventing a source character at EOF", () => {
  const start = "\uFEFF> - 実行例\r\n>\r\n>    ~~~ts\r\n";
  const rows = Array.from({ length: 360 }, (_, i) => ({
    rawBody: "const 例" + i + ' = "🐈e\u0301";',
    eol: i === 359 ? "" : ["\n", "\r", "\r\n"][i % 3],
  }));
  const source = start + rows.map(({ rawBody, eol }) => ">   \t" + rawBody + eol).join("");
  const [quote] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "list")
    throw new Error("nested fence missing");
  const code = quote.children[0].children[0]?.children[1];
  if (code?.kind !== "codeBlock") throw new Error("nested fence missing");
  const recovered = originalCodeWithMap(code, source);
  let originalOffset = start.length;
  let valueOffset = 0;
  let normalizedOffset = 0;
  const parts: string[] = [];
  for (const { rawBody, eol } of rows) {
    const tabFrom = originalOffset + ">   ".length;
    const value = "   " + rawBody;
    parts.push(value + eol);
    const emojiFrom = "   ".length + rawBody.indexOf("🐈");
    expect(originalRanges(recovered.sourceMap, valueOffset + 1, valueOffset + 2)).toEqual([
      { from: tabFrom, to: tabFrom + 1 },
    ]);
    expect(
      originalRanges(
        recovered.sourceMap,
        valueOffset + emojiFrom,
        valueOffset + emojiFrom + "🐈e\u0301".length,
      ),
    ).toEqual([
      {
        from: tabFrom + 1 + rawBody.indexOf("🐈"),
        to: tabFrom + 1 + rawBody.indexOf("🐈") + "🐈e\u0301".length,
      },
    ]);
    const lineBreakOffset = tabFrom + 1 + rawBody.length;
    expect(
      originalRanges(
        code.sourceMap,
        normalizedOffset + value.length,
        normalizedOffset + value.length + 1,
      ),
    ).toEqual(eol ? [{ from: lineBreakOffset, to: lineBreakOffset + eol.length }] : []);
    valueOffset += value.length + eol.length;
    normalizedOffset += value.length + 1;
    originalOffset = lineBreakOffset + eol.length;
  }
  expect(recovered.value).toBe(parts.join(""));
  expect(recovered.sourceMap.at(-1)?.valueTo).toBe(recovered.value.length);
  expect(normalizedOffset).toBe(code.value.length);
  expect(originalOffset).toBe(source.length);
});

it("maps an unescaped GFM table pipe back to both authored code units in an inline tag", () => {
  const tag = '<mark data-label="猫🐈\\|花">';
  const source = "| 更新 | 章 |\r\n| --- | --- |\r\n| 確認 " + tag + " | 次 |";
  const [table] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (table.kind !== "table") throw new Error("table missing");
  const node = table.rows[0][0].children.find((n) => n.kind === "rawHtml");
  if (!node) throw new Error("inline tag missing");
  expect(node.value).toBe('<mark data-label="猫🐈|花">');
  const pipeFrom = source.indexOf("\\|");
  const inValue = node.value.indexOf("|");
  expect(originalRanges(node.sourceMap, inValue, inValue + 1)).toEqual([
    { from: pipeFrom, to: pipeFrom + 2 },
  ]);
  expect(source.slice(node.range.from, node.range.to)).toBe(tag);
  expect(originalRanges(node.sourceMap, inValue, inValue)).toEqual([]);
});

it.each(["\n", "\r\n", "\r"])(
  "recognizes a task on a quoted list item's first paragraph even when its marker was on the previous line (%j)",
  (eol) => {
    const source = [
      "> -",
      ">   [X] 配送🐈",
      ">",
      ">   | 状態 |",
      ">   | --- |",
      ">   | [ ] 保留 |",
    ].join(eol);
    const [quote] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "list")
      throw new Error("expected a quoted list");
    const [item] = quote.children[0].children;
    expect(item.task).toBe("checked");
    expect(item.marks.map(({ role, range }) => [role, source.slice(range.from, range.to)])).toEqual(
      [
        ["listMarker", "-"],
        ["taskMarker", "[X]"],
      ],
    );
    const label = "配送🐈";
    expect(item.children).toMatchObject([
      {
        kind: "paragraph",
        children: [
          {
            value: label,
            range: { from: source.indexOf(label), to: source.indexOf(label) + label.length },
          },
        ],
      },
      { kind: "table", rows: [[{ children: [{ value: "[ ] 保留" }] }]] },
    ]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "blockQuote", children: [{ kind: "list", children: [{ task: null }] }] },
    ]);
  },
);

it("does not promote a task-shaped second paragraph when the list item begins with text or another block", () => {
  for (const first of ["first", "# first", "> first", "| A |\n  | --- |"]) {
    const [list] = parseMarkdown("- " + first + "\n\n  [x] 次へ", { dialect: "gfm" }).children;
    if (list.kind !== "list") throw new Error("expected a list");
    expect(list.children[0].task).toBeNull();
    expect(list.children[0].children.at(-1)).toMatchObject({
      kind: "paragraph",
      children: [{ value: "[x] 次へ" }],
    });
  }
});

it("does not split a GFM bare URL at Unicode characters that are not Markdown whitespace", () => {
  const head = "www.example.invalid/か\u3099";
  const tail = "𠮷";
  for (const separator of ["\uFEFF", "\u2028", "\u3000"]) {
    const url = head + separator + tail;
    const source = "本文" + separator + head + "\t" + url + " 次";
    const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    const from = source.indexOf("\t") + 1;
    const range = { from, to: from + url.length };
    expect(paragraph.children).toMatchObject([
      { kind: "text", value: source.slice(0, from) },
      {
        kind: "link",
        destination: "http://" + url,
        range,
        children: [{ kind: "text", value: url, range }],
        marks: [{ role: "linkLabel", range }],
      },
      { kind: "text", value: " 次" },
    ]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "paragraph", children: [{ kind: "text", value: source }] },
    ]);
  }
});

it("ends a GFM bare URL before surplus parentheses and entity-shaped suffixes without changing their source", () => {
  const url = "www.example.invalid/比較(表🐈)";
  const prefix = "\uFEFF> 参照 (";
  const suffix = ")&copy;!";
  const source = prefix + url + suffix;
  const quote = parseMarkdown(source, { dialect: "gfm" }).children[0];
  if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
    throw new Error("quoted text missing");
  const range = { from: prefix.length, to: prefix.length + url.length };
  expect(quote.children[0].children).toMatchObject([
    { kind: "text", value: "参照 (" },
    {
      kind: "link",
      range,
      destination: "http://" + url,
      title: null,
      marks: [{ role: "linkLabel", range }],
      children: [{ kind: "text", value: url, range }],
    },
    { kind: "text", value: ")©!", range: { from: range.to, to: source.length } },
  ]);
  for (const options of [
    { dialect: "commonmark" },
    { dialect: "gfm", extendedAutolinks: false },
  ] as const) {
    expect(parseMarkdown(source, options).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          { kind: "paragraph", children: [{ kind: "text", value: "参照 (" + url + ")©!" }] },
        ],
      },
    ]);
  }
});

it.each(["\n", "\r\n", "\r"])(
  "decodes an explicit link's escaped URL and title while marks describe only authored text (%j)",
  (eol) => {
    const label = "\\[案内🐈\\]";
    const url = "guide\\(draft\\).md?key=one&amp;v=%E6%9C%AC";
    const title = '"前半\\"引用\\""';
    const source = ["\uFEFF> [" + label + "](" + url, ">  " + title, "> )"].join(eol);
    for (const dialect of ["commonmark", "gfm"] as const) {
      const quote = parseMarkdown(source, { dialect }).children[0];
      if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "paragraph")
        throw new Error("quoted link missing");
      const [link] = quote.children[0].children;
      if (link.kind !== "link") throw new Error("link missing");
      expect(link).toMatchObject({
        destination: "guide(draft).md?key=one&v=%E6%9C%AC",
        title: '前半"引用"',
        children: [{ kind: "text", value: "[案内🐈]" }],
      });
      expect(
        link.marks.map(({ role, range }) => [role, source.slice(range.from, range.to)]),
      ).toEqual([
        ["linkDelimiter", "["],
        ["linkLabel", label],
        ["linkDelimiter", "]"],
        ...["(" + url, eol, title, eol, ")"].map((part) => ["linkDestination", part]),
      ]);
    }
  },
);

it.each(["\n", "\r\n", "\r"])(
  "keeps authored breaks in a nested reference label without selecting the quote prefixes (%j)",
  (eol) => {
    const source = [
      "\uFEFF> > [*春🐈  ",
      "> >   夏\\",
      "> >  秋",
      "> > 冬*][季節]",
      "",
      "[季節]: ./guide.md",
    ].join(eol);
    const label = ["*春🐈  ", "夏\\", "秋", "冬*"].join(eol);
    const original = ({ from, to }: { from: number; to: number }) => source.slice(from, to);
    for (const dialect of ["commonmark", "gfm"] as const) {
      const doc = parseMarkdown(source, { dialect });
      const [outer] = doc.children;
      const inner = outer.kind === "blockQuote" && outer.children[0];
      const paragraph = inner && inner.kind === "blockQuote" && inner.children[0];
      const link = paragraph && paragraph.kind === "paragraph" && paragraph.children[0];
      const emphasis = link && link.kind === "link" && link.children[0];
      if (!link || link.kind !== "link" || !emphasis || emphasis.kind !== "emphasis")
        throw new Error("missing emphasized reference label");

      expect(renderSpecHtml(doc)).toContain(
        '<a href="./guide.md"><em>春🐈<br />\n夏<br />\n秋\n冬</em></a>',
      );
      expect(
        emphasis.children
          .filter((node) => node.kind === "hardBreak" || node.kind === "softBreak")
          .map((node) => [node.kind, original(node.range)]),
      ).toEqual([
        ["hardBreak", "  " + eol],
        ["hardBreak", "\\" + eol],
        ["softBreak", eol],
      ]);
      expect(emphasis.sourceRanges?.map(original).join("")).toBe(label);
      expect(link.sourceRanges?.map(original).join("")).toBe("[" + label + "][季節]");
      expect(
        link.marks
          .filter((mark) => mark.role === "linkLabel")
          .map((mark) => original(mark.range))
          .join(""),
      ).toBe(label);
    }
  },
);

it.each(["\n", "\r\n", "\r"])(
  "leaves a rejected multiline reference title as prose that later definitions cannot interrupt (%j)",
  (eol) => {
    const release = "[Release]: ./guide.md";
    const visible = ['  "詳細 🐈', '   続き" 続きを読む', "[backup]: ./draft.md"];
    const supplement = ["[補足]: ./notes.md", "  (補足 🐈", "   続き)"];
    const source = [
      "読む [Release] と [backup]。",
      "",
      release,
      ...visible,
      "",
      ...supplement,
      "",
      "[補足]",
    ].join(eol);
    const original = ({ from, to }: { from: number; to: number }) => source.slice(from, to);

    for (const dialect of ["commonmark", "gfm"] as const) {
      const doc = parseMarkdown(source, { dialect });
      expect(doc.children).toMatchObject([
        {
          kind: "paragraph",
          children: [
            { kind: "text", value: "読む " },
            { kind: "link", destination: "./guide.md", title: null },
            { kind: "text", value: " と [backup]。" },
          ],
        },
        { kind: "definition", label: "release", destination: "./guide.md", title: null },
        {
          kind: "paragraph",
          children: [
            { kind: "text", value: '"詳細 🐈' },
            { kind: "softBreak" },
            { kind: "text", value: '続き" 続きを読む' },
            { kind: "softBreak" },
            { kind: "text", value: "[backup]: ./draft.md" },
          ],
        },
        { kind: "definition", label: "補足", destination: "./notes.md", title: "補足 🐈\n続き" },
        {
          kind: "paragraph",
          children: [{ kind: "link", destination: "./notes.md", title: "補足 🐈\n続き" }],
        },
      ]);

      const [, definition, prose, accepted] = doc.children;
      expect(original(definition.range)).toBe(release + eol);
      expect(original(prose.range)).toBe(visible.join(eol) + eol);
      expect(original(accepted.range)).toBe(supplement.join(eol) + eol);
    }
  },
);

it.each(["\n", "\r\n", "\r"])(
  "assigns an unmarked line to the open paragraph, not to a closed nested list (%j)",
  (eol) => {
    const start = ["> - 親🐈", ">   - 子🐈"];
    const tail = "続き";
    const outside = "# 次章";
    for (const dialect of ["commonmark", "gfm"] as const) {
      for (const [rest, quoteBody, owner] of [
        [[], "子🐈", "list"],
        [[">", "> 確認"], "確認", "quote"],
        [[">"], "", "outside"],
      ] as const) {
        const source = ["\uFEFF" + start[0], start[1], ...rest, tail, outside].join(eol);
        const blocks = parseMarkdown(source, { dialect }).children;
        const [quote, next] = blocks;
        const outerList = quote.kind === "blockQuote" && quote.children[0];
        const innerList =
          outerList && outerList.kind === "list" && outerList.children[0].children[1];
        const innerItem = innerList && innerList.kind === "list" && innerList.children[0];
        if (quote.kind !== "blockQuote" || !innerItem) throw new Error("nested list missing");

        const original = ({ from, to }: { from: number; to: number }) => source.slice(from, to);
        expect(original(quote.range)).toBe(
          [...start, ...rest, ...(owner === "outside" ? [] : [tail])].join(eol) + eol,
        );
        expect(quote.marks.map((mark) => original(mark.range))).toEqual(
          [...start, ...rest].map(() => ">"),
        );
        const leaf = innerItem.children[0];
        expect(original(leaf.range)).toBe(
          ["子🐈", ...(owner === "list" ? [tail] : []), ""].join(eol),
        );
        expect(blocks.map((block) => block.kind)).toEqual([
          "blockQuote",
          ...(owner === "outside" ? ["paragraph"] : []),
          "heading",
        ]);
        expect(original(blocks.at(-1)!.range)).toBe(outside);

        const paragraph = owner === "list" ? leaf : owner === "quote" ? quote.children[1] : next;
        if (paragraph.kind !== "paragraph") throw new Error("continuation paragraph missing");
        const from = source.indexOf(tail);
        expect(paragraph.children).toMatchObject([
          ...(quoteBody ? [{ kind: "text", value: quoteBody }, { kind: "softBreak" }] : []),
          { kind: "text", value: tail, range: { from, to: from + tail.length } },
        ]);
      }
    }
  },
);

it.each(["commonmark", "gfm"] as const)(
  "%s keeps a local image path intact while the reference HTML escapes its attribute",
  (dialect) => {
    const destination = "./Owner's 90% [Final] %25.png";
    const open = '<span data-note="A &amp; B">';
    const description = open + "**図🐈**</span>";
    const target = "(<" + destination + ">)";
    const authored = "![" + description + "]" + target;
    const source = "\uFEFF展示 " + authored;
    const doc = parseMarkdown(source, { dialect });
    const [paragraph] = doc.children;
    if (paragraph.kind !== "paragraph") throw new Error("expected paragraph");
    const image = paragraph.children[1];
    if (image.kind !== "image") throw new Error("expected image");

    const original = ({ from, to }: { from: number; to: number }) => source.slice(from, to);
    expect(image.destination).toBe(destination);
    expect(original(image.range)).toBe(authored);
    expect(image.children).toMatchObject([
      { kind: "rawHtml", value: open },
      { kind: "strong", children: [{ kind: "text", value: "図🐈" }] },
      { kind: "rawHtml", value: "</span>" },
    ]);
    expect(image.children.map((node) => original(node.range))).toEqual([
      open,
      "**図🐈**",
      "</span>",
    ]);
    expect(image.marks.find((mark) => mark.role === "linkDestination")?.range).toEqual({
      from: source.length - target.length,
      to: source.length,
    });
    expect(renderSpecHtml(doc)).toBe(
      '<p>展示 <img src="./Owner&#x27;s%2090%%20%5BFinal%5D%20%25.png" ' +
        'alt="&lt;span data-note=&quot;A &amp;amp; B&quot;&gt;図🐈&lt;/span&gt;" /></p>\n',
    );
  },
);
