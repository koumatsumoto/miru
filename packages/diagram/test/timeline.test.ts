import { expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import type { Timeline } from "../src/timeline.ts";

function timeline(body: string, direction: Timeline["direction"] = "LR") {
  const diagram = parseDiagram(`timeline ${direction}\n${body}`);
  if (diagram.kind !== "timeline") throw new Error("Expected a timeline");
  return diagram;
}

it("keeps the supplied direction and orders sections and periods as written, not as dates", () => {
  const body =
    "title 取り組みの記録\r\n" +
    "2028春 : 草案\r\nSection 調査\r" +
    "2024冬\n2021秋 : 読み合わせ\n" +
    "section 調査\n2024冬 : 判断";
  const expected = [
    { label: null, periods: [{ label: "2028春", events: ["草案"] }] },
    {
      label: "調査",
      periods: [
        { label: "2024冬", events: [] },
        { label: "2021秋", events: ["読み合わせ"] },
      ],
    },
    { label: "調査", periods: [{ label: "2024冬", events: ["判断"] }] },
  ];
  for (const direction of ["LR", "TD"] as const)
    expect(timeline(body, direction)).toEqual({
      kind: "timeline",
      direction,
      title: "取り組みの記録",
      sections: expected,
    });
});

it("reads direction without changing the case of authored labels", () => {
  const body = "\ntitle Scope\nSection ReadMe\nDayOne : ShipIt";
  for (const [direction, spellings] of [
    ["LR", ["LR", "lr", "lR", "Lr"]],
    ["TD", ["TD", "td", "tD", "Td"]],
  ] as const) {
    for (const spelling of spellings)
      expect(parseDiagram("timeline " + spelling + body)).toEqual({
        kind: "timeline",
        direction,
        title: "Scope",
        sections: [{ label: "ReadMe", periods: [{ label: "DayOne", events: ["ShipIt"] }] }],
      });
  }
  for (const header of ["TIMELINE TD", "timeline TB", "timeline rl", "timeline td extra"])
    expect(() => parseDiagram(header + body)).toThrow("1行目");
});

it("adds inline and continued events to the same period in reading order", () => {
  expect(
    timeline(
      "section 配備\n" +
        "観測 : 先頭 : 次へ\n" +
        "    %% 行全体のコメント\n\n" +
        "    : 継続 :\t末尾\n" +
        "終了\n    : 別の時期\n" +
        "section 点検\n記録 : 保管",
    ).sections,
  ).toEqual([
    {
      label: "配備",
      periods: [
        { label: "観測", events: ["先頭", "次へ", "継続", "末尾"] },
        { label: "終了", events: ["別の時期"] },
      ],
    },
    { label: "点検", periods: [{ label: "記録", events: ["保管"] }] },
  ]);
});

it("preserves time, URL colons, semicolons, and markup as literal text", () => {
  expect(
    timeline(
      "title 予定; #週次\n" +
        "section 08:00; 朝の確認\n" +
        '09:30 JST : [記録](https://reports.invalid:8443/dir;a?at=09:30) : <b>style</b>; "click" %% text #タグ\n' +
        " : https://reports.invalid/dir:\n" +
        "10:20 : next; final",
    ),
  ).toEqual({
    kind: "timeline",
    direction: "LR",
    title: "予定; #週次",
    sections: [
      {
        label: "08:00; 朝の確認",
        periods: [
          {
            label: "09:30 JST",
            events: [
              "[記録](https://reports.invalid:8443/dir;a?at=09:30)",
              '<b>style</b>; "click" %% text #タグ',
              "https://reports.invalid/dir:",
            ],
          },
          { label: "10:20", events: ["next; final"] },
        ],
      },
    ],
  });
});

it("ignores hash comments after a period without dropping hashes in events or headings", () => {
  expect(
    parseDiagram(
      "timeline\ntitle Plan #1\nsection Phase #2\n" +
        "Q1 # planning note: deferred\n    : Read #docs\n" +
        "Q2#review only:\nQ3 : Tag #alpha : Next #beta",
    ),
  ).toEqual({
    kind: "timeline",
    direction: "LR",
    title: "Plan #1",
    sections: [
      {
        label: "Phase #2",
        periods: [
          { label: "Q1", events: ["Read #docs"] },
          { label: "Q2", events: [] },
          { label: "Q3", events: ["Tag #alpha", "Next #beta"] },
        ],
      },
    ],
  });
});

it("keeps entity spellings in periods before or without a real comment", () => {
  const source =
    "timeline\nIssue #35;5 : Deploy\n#nbsp;Phase # review: postponed\n" +
    ": Keep #35; in the event\n# ordinary comment: ignore";
  const result = parseDiagram(source);
  if (result.kind !== "timeline") throw new Error("Expected a timeline");
  expect(result.sections[0].periods).toEqual([
    { label: "Issue #35;5", events: ["Deploy"] },
    { label: "#nbsp;Phase", events: ["Keep #35; in the event"] },
  ]);
});

it("does not carry a continuation into another section or invent a period", () => {
  expect(() => timeline(": 孤立したイベント")).toThrow("2行目");
  expect(() => timeline("section 最初\n春 : 計画\nsection 次\n: 所属なし")).toThrow("5行目");
});

it("rejects incomplete statements rather than dropping part of the diagram", () => {
  for (const last of ["section", "title", "翌月 :", "翌月:", "翌月 : : 候補", ":次の候補"])
    expect(() => timeline("今月 : 確認\n" + last)).toThrow("3行目");
  expect(() => timeline("title 計画\n今月 : 確認\ntitle 別の計画")).toThrow("4行目");
  expect(() => timeline("section 配備\n%% no period")).toThrow("描画する項目がありません");
});

it("rejects late configuration, accessibility and appearance commands without yielding a partial model", () => {
  for (const last of [
    "%%{ word: value }%%",
    "---",
    "accTitle: 説明",
    "accDescr { 説明 }",
    'click 記録 href "https://reports.invalid"',
    "classDef important fill:gold",
    "style 記録 stroke:orange",
    "linkStyle 0 stroke:blue",
    "class overview important;",
    "direction TD",
  ])
    expect(() => timeline("今日 : 確認\n" + last)).toThrow("3行目");
});

it("bounds sections, periods and events together even when many events occupy one row", () => {
  const limit = "section 観測\n春" + " : 記録".repeat(198);
  expect(timeline(limit).sections[0].periods[0].events.length).toEqual(198);
  expect(() => timeline(limit + " : 追加")).toThrow("200件");
});

it("retains Unicode separators within headings on one physical source row", () => {
  expect(
    parseDiagram(
      "timeline\ntitle Forecast\u2028by sector\nsection US\u2029and Japan\nNov : review",
    ),
  ).toEqual({
    kind: "timeline",
    direction: "LR",
    title: "Forecast\u2028by sector",
    sections: [{ label: "US\u2029and Japan", periods: [{ label: "Nov", events: ["review"] }] }],
  });
});
