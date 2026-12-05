import { expect, it } from "vite-plus/test";
import { parseMarkdown } from "../src/index.ts";
import { renderSpecHtml } from "./spec/render.ts";

it("opens an explicit GFM pipe table immediately after prose without losing either range", () => {
  const prose = "配信対象の集計です。\r\n金額は円です。\r\n";
  const table = "| 拠点🐈 | 金額 |\r\n| --- | ---: |\r\n| 中央 | **12** |\r\n";
  const source = prose + table;
  const mode = { dialect: "gfm" } as const;
  expect(parseMarkdown(source, mode).children).toMatchObject([
    { kind: "paragraph", range: { from: 0, to: prose.length } },
    {
      kind: "table",
      range: { from: prose.length, to: source.length },
      align: [null, "right"],
      header: [{ children: [{ value: "拠点🐈" }] }, { children: [{ value: "金額" }] }],
      rows: [[{ children: [{ value: "中央" }] }, { children: [{ kind: "strong" }] }]],
    },
  ]);
  expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
    { kind: "paragraph", range: { from: 0, to: source.length } },
  ]);
});

it("keeps a following explicit table inside its block quote and never promotes a lazy header", () => {
  const quoted = "> 配備結果\n> | 状態 | 値 |\n> | --- | --- |\n> | ok | 1 |\n";
  expect(parseMarkdown(quoted, { dialect: "gfm" }).children).toMatchObject([
    { kind: "blockQuote", children: [{ kind: "paragraph" }, { kind: "table" }] },
  ]);
  const lazy = "> 配備結果\n| 状態 | 値 |\n> | --- | --- |\n";
  expect(parseMarkdown(lazy, { dialect: "gfm" }).children).toMatchObject([
    { kind: "blockQuote", children: [{ kind: "paragraph" }] },
  ]);
});

it("recognizes a one-cell table after prose when only the alignment line has structural pipes", () => {
  const prose = "配信結果の記録。\r\n";
  const header = "結果 \x60A\\|B\x60 🐈\r\n";
  const alignment = "| :---: |\r\n";
  const source = prose + header + alignment + "**済\\|未**\r\n";
  const [paragraph, table] = parseMarkdown(source, { dialect: "gfm" }).children;
  expect(paragraph).toMatchObject({
    kind: "paragraph",
    range: { from: 0, to: prose.length },
  });
  if (table?.kind !== "table") throw new Error("Expected one-column table");
  expect(table).toMatchObject({
    align: ["center"],
    range: { from: prose.length, to: source.length },
    header: [
      { children: [{ value: "結果 " }, { kind: "codeSpan", value: "A|B" }, { value: " 🐈" }] },
    ],
    rows: [[{ children: [{ kind: "strong", children: [{ value: "済|未" }] }] }]],
  });
  expect(
    table.marks.filter(({ role }) => role === "tablePipe").map(({ range }) => range.from),
  ).toEqual([
    prose.length + header.length,
    prose.length + header.length + alignment.lastIndexOf("|"),
  ]);
  expect(
    parseMarkdown(source, { dialect: "commonmark" }).children.map((node) => node.kind),
  ).toEqual(["paragraph"]);
});

it("uses a pipe-delimited one-cell alignment inside a quote without promoting a lazy header", () => {
  const source = "> 配信結果\n> 状況\n> | ---: |\n> 完了";
  expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
    {
      kind: "blockQuote",
      children: [{ kind: "paragraph" }, { kind: "table", align: ["right"] }],
    },
  ]);
  const lazy = "> 配信結果\n状況\n> | ---: |\n> 完了";
  expect(parseMarkdown(lazy, { dialect: "gfm" }).children).toMatchObject([
    {
      kind: "blockQuote",
      children: [{ kind: "paragraph" }],
    },
  ]);
});

it.each(["\n", "\r\n"])(
  "keeps a compact pipe row from replacing a reference definition with line ending %j",
  (eol) => {
    const intro = ["Read [案内][guide].", "", ""].join(eol);
    const compactRow = "[guide]:/path\\|suffix|Ready";
    const code = "\x60cat\\|dog\x60";
    const tableText = [
      "| Area | Status |",
      "| :--- | ---: |",
      compactRow,
      "| Tokyo🐈 | " + code + " |",
      "",
    ].join(eol);
    const definition = "[guide]: /actual-guide";
    const source = intro + tableText + eol + definition;
    const doc = parseMarkdown(source, { dialect: "gfm" });
    const [paragraph, table, reference] = doc.children;
    if (table?.kind !== "table") throw new Error("Expected a GFM table");
    const link = { kind: "link", destination: "/actual-guide" };
    expect(paragraph).toMatchObject({ children: [{ value: "Read " }, link, { value: "." }] });
    expect(table).toMatchObject({
      align: ["left", "right"],
      range: { from: intro.length, to: intro.length + tableText.length },
      rows: [
        [{ children: [link, { value: ":/path|suffix" }] }, { children: [{ value: "Ready" }] }],
        [
          { children: [{ value: "Tokyo🐈" }] },
          { children: [{ kind: "codeSpan", value: "cat|dog" }] },
        ],
      ],
    });
    expect(reference).toMatchObject({
      kind: "definition",
      destination: "/actual-guide",
      range: { from: source.indexOf(definition), to: source.length },
    });
    expect(doc.children).toHaveLength(3);
    const rowOffset = source.indexOf(compactRow);
    expect(
      table.marks
        .filter(
          ({ role, range }) =>
            role === "tablePipe" &&
            range.from >= rowOffset &&
            range.from < rowOffset + compactRow.length,
        )
        .map(({ range }) => source.slice(rowOffset, range.from)),
    ).toEqual(["[guide]:/path\\|suffix"]);
    const { range } = table.rows[1][1].children[0];
    expect(source.slice(range.from, range.to)).toBe(code);
    const html = renderSpecHtml(doc);
    expect(html).toContain('<p>Read <a href="/actual-guide">案内</a>.</p>');
    expect(html).toContain(
      '<td align="left"><a href="/actual-guide">guide</a>:/path|suffix</td>\n<td align="right">Ready</td>',
    );
    expect(html).toContain('<td align="right"><code>cat|dog</code></td>');
  },
);

it("treats only escaped pipes in a standalone definition after a GFM table as literal", () => {
  const source = [
    "Read [guide].",
    "",
    "| Area | Status |",
    "| --- | --- |",
    "| Tokyo | Ready |",
    "[guide]: /actual\\|guide",
  ].join("\n");
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const target = "/actual|guide";
  expect(doc.children).toMatchObject([
    {
      kind: "paragraph",
      children: [{ value: "Read " }, { kind: "link", destination: target }, { value: "." }],
    },
    {
      kind: "table",
      rows: [[{ children: [{ value: "Tokyo" }] }, { children: [{ value: "Ready" }] }]],
    },
    { kind: "definition", destination: target },
  ]);
  expect(renderSpecHtml(doc)).toContain('<p>Read <a href="/actual%7Cguide">guide</a>.</p>');
});

it("treats a trailing pipe as a one-column row only inside a GFM table", () => {
  const prefix = "Read [guide].\n\n| Area |\n| ---: |\n";
  const row = "[guide]: /path|";
  const suffix = "\n\n[guide]: /actual\n";
  const inside = renderSpecHtml(parseMarkdown(prefix + row + suffix, { dialect: "gfm" }));
  expect(inside).toContain('<p>Read <a href="/actual">guide</a>.</p>');
  expect(inside).toContain('<td align="right"><a href="/actual">guide</a>: /path</td>');
  const outside = renderSpecHtml(parseMarkdown(prefix + "\n" + row + suffix, { dialect: "gfm" }));
  expect(outside).toContain('<p>Read <a href="/path%7C">guide</a>.</p>');
  expect(outside).not.toContain("<tbody>");
});

it("keeps an unescaped pipe in a definition-shaped label as a cell separator", () => {
  const source = "| Area | Status |\n| --- | --- |\n[release|candidate]:\n /actual\n";
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const table = doc.children[0];
  if (table?.kind !== "table") throw new Error("Expected a GFM table");
  expect(table.rows[0]).toMatchObject([
    { children: [{ value: "[release" }] },
    { children: [{ value: "candidate]:" }] },
  ]);
  expect(doc.children.map(({ kind }) => kind)).not.toContain("definition");
});

it("keeps an escaped pipe in the next-line destination of a real GFM definition", () => {
  const source = "Read [guide].\n\n| Area |\n| ---: |\n| Tokyo |\n[guide]:\n /actual\\|guide\n";
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const target = "/actual|guide";
  expect(doc.children).toMatchObject([
    {
      kind: "paragraph",
      children: [{ value: "Read " }, { kind: "link", destination: target }, { value: "." }],
    },
    { kind: "table", rows: [[{ children: [{ value: "Tokyo" }] }]] },
    { kind: "definition", destination: target },
  ]);
  expect(renderSpecHtml(doc)).toContain('<p>Read <a href="/actual%7Cguide">guide</a>.</p>');
});

it("keeps a list marker in a would-be alignment row instead of turning prose into a table", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const dialect of ["gfm", "commonmark"] as const) {
      for (const indent of ["", "  "]) {
        const source = ["品名 | 金額", indent + "- | ---:", "東京 | 10"].join(eol);
        const doc = parseMarkdown(source, { dialect });
        expect(doc.children.map(({ kind }) => kind)).toEqual(["paragraph", "list"]);
        expect(renderSpecHtml(doc)).toBe(
          "<p>品名 | 金額</p>\n<ul>\n<li>| ---:\n東京 | 10</li>\n</ul>\n",
        );
      }
    }
  }
});

it("still accepts a single dash in a GFM alignment cell when it is not a list marker", () => {
  for (const alignment of ["-| ---:", "| - | ---:", ":- | ---:"]) {
    const source = ["| 地域\\|区分 | 金額", alignment, "| 東京 | 10"].join("\n");
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "table",
        header: [{ children: [{ value: "地域|区分" }] }, { children: [{ value: "金額" }] }],
        rows: [[{ children: [{ value: "東京" }] }, { children: [{ value: "10" }] }]],
      },
    ]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children[0]?.kind).toBe("paragraph");
  }
});

it.each(["\n", "\r\n", "\r"])(
  "keeps a wrapped reference directly after a quoted list's table with line ending %j",
  (eol) => {
    const source = [
      "[仕事][手順 表]",
      "",
      "> - 向け先",
      ">",
      ">   | 作業 | 版 |",
      ">   | --- | :-: |",
      ">   | [問い合わせ][手順 表] | `猫🐈\\|栞` |",
      ">   [手順",
      ">   表]:",
      '>   /manual "案内"',
    ].join(eol);
    const [before, quote] = parseMarkdown(source, { dialect: "gfm" }).children;
    expect(before).toMatchObject({
      children: [{ kind: "link", destination: "/manual", title: "案内" }],
    });
    if (quote.kind !== "blockQuote" || quote.children[0]?.kind !== "list")
      throw new Error("Expected a quoted list");
    const [, table, definition] = quote.children[0].children[0].children;
    if (table?.kind !== "table" || definition?.kind !== "definition")
      throw new Error("Expected a table followed by a definition");
    expect(table).toMatchObject({
      align: [null, "center"],
      rows: [
        [
          { children: [{ kind: "link", destination: "/manual" }] },
          { children: [{ kind: "codeSpan", value: "猫🐈|栞" }] },
        ],
      ],
    });
    const code = table.rows[0][1].children[0];
    expect(source.slice(code.range.from, code.range.to)).toBe("`猫🐈\\|栞`");
    expect(definition).toMatchObject({ label: "手順 表", destination: "/manual", title: "案内" });
    expect(definition.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
      "手順",
      eol,
      "表",
    ]);
  },
);

it("preserves structural table rows and leaves an unfinished wrapped reference literal", () => {
  const source = [
    "| 作業 | 版 |",
    "| --- | --- |",
    "[段階",
    "概要]: /manual | 既存",
    "[未定",
    "次の行",
  ].join("\n");
  expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
    {
      kind: "table",
      rows: [
        [{ children: [{ value: "[段階" }] }, { children: [] }],
        [{ children: [{ value: "概要]: /manual" }] }, { children: [{ value: "既存" }] }],
        [{ children: [{ value: "[未定" }] }, { children: [] }],
        [{ children: [{ value: "次の行" }] }, { children: [] }],
      ],
    },
  ]);
});

it("keeps unpiped pasted rows in their table and separates the next explicit table", () => {
  const first = [
    "| Step | Status |",
    "| --- | ---: |",
    "| Deploy | Waiting |",
    "**Build**",
    "---:",
    "Review \\| merge",
    ":-:",
    "",
  ].join("\r\n");
  const next = "| Owner |\r\n| :-: |\r\n| Dev |";
  const source = first + next;
  const doc = parseMarkdown(source, { dialect: "gfm" });
  const [table, owner] = doc.children;
  if (table.kind !== "table" || owner?.kind !== "table") throw new Error("Expected two tables");
  expect(table.range).toEqual({ from: 0, to: first.length });
  expect(table.rows).toMatchObject([
    [{ children: [{ value: "Deploy" }] }, { children: [{ value: "Waiting" }] }],
    [{ children: [{ kind: "strong", children: [{ value: "Build" }] }] }, { children: [] }],
    [{ children: [{ value: "---:" }] }, { children: [] }],
    [{ children: [{ value: "Review | merge" }] }, { children: [] }],
    [{ children: [{ value: ":-:" }] }, { children: [] }],
  ]);
  const sourceText = ({ from, to }: { from: number; to: number }) => source.slice(from, to);
  expect(sourceText(table.rows[1][0].children[0].range)).toBe("**Build**");
  expect(sourceText(table.rows[3][0].children[0].range)).toBe("Review \\| merge");
  expect(
    table.marks
      .filter(({ role }) => role === "tableDelimiter")
      .map(({ range }) => sourceText(range)),
  ).toEqual(["| --- | ---: |"]);
  expect(table.marks.filter(({ role }) => role === "tablePipe")).toHaveLength(9);
  expect(owner.range).toEqual({ from: first.length, to: source.length });
  expect(renderSpecHtml(doc)).toContain('<td>---:</td>\n<td align="right"></td>');
  expect(renderSpecHtml(doc)).toContain('<td>Review | merge</td>\n<td align="right"></td>');

  const standalone = "**Build**\r\n---:\r\nReview";
  expect(parseMarkdown(standalone, { dialect: "gfm" }).children).toMatchObject([
    { kind: "table", align: ["right"] },
  ]);
  expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
    { kind: "paragraph" },
  ]);
});
