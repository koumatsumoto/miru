import { expect, it } from "vite-plus/test";
import {
  MarkdownLimitError,
  originalCodeText,
  originalCodeWithMap,
  originalRanges,
  parseMarkdown,
  type Dialect,
} from "../src/index.ts";

const dialects = ["commonmark", "gfm"] as const satisfies readonly Dialect[];

it.each([
  ["commonmark", "text"],
  ["gfm", "delete"],
] as const)("M01 selects the %s dialect explicitly before interpreting text", (dialect, kind) => {
  const doc = parseMarkdown("~~差替前~~", { dialect });
  expect(doc).toMatchObject({
    kind: "document",
    children: [{ kind: "paragraph", children: [{ kind }] }],
  });
});

it.each(dialects)(
  "M02 %s keeps UTF-16 source coordinates behind the BOM and normalizes NUL",
  (dialect) => {
    const source = "\uFEFF# 𐐨\r\n\r\n後\0続";
    const doc = parseMarkdown(source, { dialect });
    expect(doc.range).toEqual({ from: 0, to: source.length });
    expect(doc.children).toMatchObject([
      {
        kind: "heading",
        range: { from: 1, to: 7 },
        children: [{ value: "𐐨", range: { from: 3, to: 5 } }],
      },
      { kind: "paragraph", children: [{ value: "後\uFFFD続" }] },
    ]);
    expect(doc.children[0].marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
      "#",
    ]);
  },
);

it.each([
  ["## 記録", { kind: "heading", form: "atx", level: 2 }],
  ["記録\n---", { kind: "heading", form: "setext", level: 2 }],
  ["---", { kind: "thematicBreak" }],
  ["> 2. 作業", { kind: "blockQuote", children: [{ kind: "list", ordered: true, start: 2 }] }],
  ["    const n = 4", { kind: "codeBlock", form: "indented", info: "" }],
] as const)("M03 recognizes the block boundary of %j in both dialects", (source, block) => {
  for (const dialect of dialects)
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([block]);
});

it.each([
  ["~~~~text\n一\n~~~\n二\n~~~~~", { value: "一\n~~~\n二\n", fence: { marker: "~", length: 4 } }],
  [
    "~~~\n一\n" + String.fromCharCode(96).repeat(3) + "\n~~~",
    { value: "一\n" + String.fromCharCode(96).repeat(3) + "\n" },
  ],
] as const)(
  "M04 only accepts matching closing markers of sufficient length in %j",
  (source, code) => {
    for (const dialect of dialects)
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "codeBlock", form: "fenced", ...code },
      ]);
  },
);
it("M04 stops an unclosed fenced block at its containing quote instead of eating the next heading", () => {
  const source = "> ~~~txt\n> 記録\n# 次";
  for (const dialect of dialects)
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      { kind: "blockQuote", children: [{ kind: "codeBlock", value: "記録\n" }] },
      { kind: "heading", level: 1, children: [{ value: "次" }] },
    ]);
});

it.each(dialects)(
  "M05 %s separates normalized code from its exact source and projection",
  (dialect) => {
    const source = "> ~~~csv\r\n>\t猫🐈,犬\r> A,B\r\n> 最後";
    const [quote] = parseMarkdown(source, { dialect }).children;
    if (quote?.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
      throw new Error("quoted fence not found");
    const code = quote.children[0];
    expect(code.value).toBe("  猫🐈,犬\nA,B\n最後\n");
    const raw = originalCodeWithMap(code, source);
    expect(raw.value).toBe("  猫🐈,犬\rA,B\r\n最後");
    expect(originalCodeText(code, source)).toBe(raw.value);
    const emoji = raw.value.indexOf("🐈");
    const newline = raw.value.indexOf("\r\n");
    for (const [from, to, expected] of [
      [0, 2, "\t"],
      [emoji, emoji + 2, "🐈"],
      [newline, newline + 2, "\r\n"],
    ] as const) {
      const pieces = originalRanges(raw.sourceMap, from, to);
      expect(pieces.map(({ from, to }) => source.slice(from, to)).join("")).toBe(expected);
    }
  },
);

it.each(dialects)(
  "M06 %s keeps code spans literal and applies emphasis, escapes and entities to text",
  (dialect) => {
    const tick = String.fromCharCode(96);
    const src = "**強** _弱_ " + tick + "&amp;" + tick + " \\* &amp;";
    const [paragraph] = parseMarkdown(src, { dialect }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children.filter((node) => node.kind !== "text")).toMatchObject([
      { kind: "strong", children: [{ value: "強" }] },
      { kind: "emphasis", children: [{ value: "弱" }] },
      { kind: "codeSpan", value: "&amp;" },
    ]);
    expect(paragraph.children.at(-1)).toMatchObject({ kind: "text", value: " * &" });
  },
);

it.each([
  ["\t  \r\n", "hardBreak"],
  ["  \t\r\n", "softBreak"],
  ["\\\n", "hardBreak"],
  ["\r", "softBreak"],
] as const)(
  "M07 classifies %j paragraph endings and keeps their original ranges",
  (ending, kind) => {
    const source = "葉" + ending + "次";
    for (const dialect of dialects) {
      const [paragraph] = parseMarkdown(source, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      expect(paragraph.children[1]).toMatchObject({
        kind,
        range: { from: 1, to: 1 + ending.length },
      });
    }
  },
);

it.each(dialects)(
  "M08 %s resolves references by case folding and rejects DEL auto-link syntax",
  (dialect) => {
    const bad = "<https://example.invalid/a\u007fb>";
    const good = "<https://example.invalid/a%7Fb>";
    const input =
      "[呼称][Äbec] ![図](fig.png) " + bad + " " + good + '\n\n[äBEC]: ./notes "見出し"';
    const [paragraph] = parseMarkdown(input, { dialect }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children.filter((n) => n.kind === "link")).toMatchObject([
      { destination: "./notes", title: "見出し", children: [{ value: "呼称" }] },
      { destination: "https://example.invalid/a%7Fb" },
    ]);
    expect(paragraph.children.find((n) => n.kind === "image")).toMatchObject({
      kind: "image",
      destination: "fig.png",
      children: [{ value: "図" }],
    });
    expect(
      paragraph.children.find((n) => n.kind === "text" && n.value.includes(bad)),
    ).toMatchObject({
      kind: "text",
      value: " " + bad + " ",
    });
  },
);

it("M09 parses explicit GFM tables after prose, respecting escaped pipes and absent cells", () => {
  const source =
    "在庫の集計。\r\n| 名 | 値 |\r\n| --- | :---: |\r\n| A\\|B | **12** |\r\n| C |\r\n";
  const gfm = parseMarkdown(source, { dialect: "gfm" });
  expect(gfm.children).toMatchObject([
    { kind: "paragraph", children: [{ value: "在庫の集計。" }] },
    {
      kind: "table",
      align: [null, "center"],
      rows: [
        [{ children: [{ value: "A|B" }] }, { children: [{ kind: "strong" }] }],
        [{ children: [{ value: "C" }] }, { children: [] }],
      ],
    },
  ]);
  expect(
    parseMarkdown(source, { dialect: "commonmark" }).children.every((n) => n.kind !== "table"),
  ).toBe(true);
});

it("M10 recognizes GFM tasks and one/two tildes but not triples", () => {
  const spec = "- [X] 済\r\n- [ ] 未\r\n\r\n~旧~ ~~修正~~ ~~~保持~~~";
  const [list, paragraph] = parseMarkdown(spec, { dialect: "gfm" }).children;
  expect(list).toMatchObject({
    kind: "list",
    children: [{ task: "checked" }, { task: "unchecked" }],
  });
  if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
  expect(paragraph.children.filter((i) => i.kind === "delete")).toHaveLength(2);
  expect(paragraph.children.at(-1)).toMatchObject({ kind: "text", value: " ~~~保持~~~" });
});

it.each([
  ["default", undefined, undefined, true, true],
  ["only autolinks disabled", false, undefined, false, true],
  ["only tag filter disabled", undefined, false, true, false],
  ["both disabled", false, false, false, false],
] as const)(
  "M11 %s: controls autolinks independently from tag filter metadata",
  (_scenario, autolink, filter, linkExpected, filterExpected) => {
    const source = "資料 <textarea>注記</textarea> https://example.invalid/info";
    const [paragraph] = parseMarkdown(source, {
      dialect: "gfm",
      extendedAutolinks: autolink,
      tagFilter: filter,
    }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children.some((i) => i.kind === "link")).toBe(linkExpected);
    const tag = paragraph.children.find((i) => i.kind === "rawHtml");
    expect(tag?.value).toBe("<textarea>");
    expect(tag?.filteredValue).toBe(filterExpected ? "&lt;textarea>" : undefined);
  },
);

it("M12 enforces requested node limits with a typed error, not a partial document", () => {
  expect(() =>
    parseMarkdown("# Report", { dialect: "gfm", limits: { maxNodes: 1, maxDepth: 4 } }),
  ).toThrow(MarkdownLimitError);
});

it("M12 applies depth independently from node count and accepts the same input below the cap", () => {
  const source = "> > > Three nested quotes";
  expect(() =>
    parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 100, maxDepth: 1 } }),
  ).toThrow(MarkdownLimitError);
  expect(
    parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 100, maxDepth: 8 } }).children[0]
      ?.kind,
  ).toBe("blockQuote");
});

it("M13 keeps a language hint while leaving unknown fence content literal and recoverable", () => {
  const raw = "一つの &amp; と * 印\r\n";
  const source = "~~~unknown &amp;\r\n" + raw + "~~~";
  const [block] = parseMarkdown(source, { dialect: "gfm" }).children;
  if (block.kind !== "codeBlock") throw new Error("fence missing");
  expect(block.info).toBe("unknown &");
  expect(block.value).toBe("一つの &amp; と * 印\n");
  expect(originalCodeText(block, source)).toBe(raw);
});
