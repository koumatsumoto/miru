import { expect, it } from "vite-plus/test";
import { parseMarkdown } from "../src/index.ts";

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
