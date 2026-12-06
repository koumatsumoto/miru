import { expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { diagramLimits } from "../src/limits.ts";

it("parses graph directions and Japanese plain-text shapes in encounter order", () => {
  for (const [direction, expected] of [
    ["LR", "LR"],
    ["RL", "RL"],
    ["TB", "TB"],
    ["BT", "BT"],
    ["TD", "TB"],
  ]) {
    expect(parseDiagram("graph " + direction + "; A[計画] --> B(実行)\r\nB --> C{確認}")).toEqual({
      kind: "flow",
      direction: expected,
      nodes: [
        { id: "A", label: "計画", shape: "box" },
        { id: "B", label: "実行", shape: "round" },
        { id: "C", label: "確認", shape: "decision" },
      ],
      edges: [
        { from: "A", to: "B", label: "", style: "arrow" },
        { from: "B", to: "C", label: "", style: "arrow" },
      ],
    });
  }
});

it("expands branching connectors and retains one node per ID", () => {
  const model = parseDiagram(
    "flowchart LR\n A & B -->|共有| C & D --- E; C --> F\n A(担当者); E[記録]",
  );
  expect(model.kind).toBe("flow");
  if (model.kind !== "flow") throw new Error("Flow expected");
  expect(model.nodes.map(({ id, label, shape }) => [id, label, shape])).toEqual([
    ["A", "担当者", "round"],
    ["B", "B", "box"],
    ["C", "C", "box"],
    ["D", "D", "box"],
    ["E", "記録", "box"],
    ["F", "F", "box"],
  ]);
  expect(model.edges.map(({ from, to, label, style }) => [from, to, label, style])).toEqual([
    ["A", "C", "共有", "arrow"],
    ["A", "D", "共有", "arrow"],
    ["B", "C", "共有", "arrow"],
    ["B", "D", "共有", "arrow"],
    ["C", "E", "", "line"],
    ["D", "E", "", "line"],
    ["C", "F", "", "arrow"],
  ]);
});

it("keeps markup-like text, comments and separators inert inside flow labels", () => {
  const model = parseDiagram(
    "\ufeff%% コメント\rflowchart TB;\r" +
      'A["🐈 <補足>; %%{本文} [原文]"] -- "表示 --> そのまま" --> B[残す; %%]\r' +
      'B ---|"注記; &amp; %%"| C; C["\\\"引用\\\""] %% 行末',
  );
  expect(model).toMatchObject({
    nodes: [
      { id: "A", label: "🐈 <補足>; %%{本文} [原文]" },
      { id: "B", label: "残す; %%" },
      { id: "C", label: '"引用"' },
    ],
    edges: [
      { label: "表示 --> そのまま", style: "arrow" },
      { label: "注記; &amp; %%", style: "line" },
    ],
  });
  expect(
    parseDiagram(
      'flowchart LR\nA--あり-->B; B--"再試行; 確認 %% そのまま"---C; C -- x も表示 --> D',
    ),
  ).toMatchObject({
    edges: [
      { from: "A", to: "B", label: "あり", style: "arrow" },
      { from: "B", to: "C", label: "再試行; 確認 %% そのまま", style: "line" },
      { from: "C", to: "D", label: "x も表示", style: "arrow" },
    ],
  });
});

it("distinguishes attached line markers from node IDs beginning with o or x", () => {
  for (const link of ["A---oB", "A---xB", 'A -- "再確認" ---oB', "A -- 確認 ---xB"]) {
    expect(() => parseDiagram("flowchart LR\n" + link), link).toThrow("2行目");
  }
  expect(parseDiagram('flowchart LR\nA --- oB; oB -- "再確認" --- xB; xB -->oB')).toMatchObject({
    edges: [
      { from: "A", to: "oB", label: "", style: "line" },
      { from: "oB", to: "xB", label: "再確認", style: "line" },
      { from: "xB", to: "oB", label: "", style: "arrow" },
    ],
  });
});

it("keeps sequence aliases, implicit declaration order, self messages and line kinds", () => {
  expect(
    parseDiagram(
      'sequenceDiagram; actor Requester as "依頼者; %%"; participant Team as 作業者\r\n' +
        "Requester->>Team: 確認を依頼\r\n" +
        "Team->>Team: 受付内容を確認\r\n" +
        'Team-->>Guest: "結果; 原文 <注記>"; Guest-->>Requester: 結果を返答\r\n' +
        "participant Guest as 利用者 %% コメント\r\n",
    ),
  ).toEqual({
    kind: "sequence",
    participants: [
      { id: "Requester", label: "依頼者; %%" },
      { id: "Team", label: "作業者" },
      { id: "Guest", label: "利用者" },
    ],
    messages: [
      { from: "Requester", to: "Team", label: "確認を依頼", style: "solid" },
      { from: "Team", to: "Team", label: "受付内容を確認", style: "solid" },
      { from: "Team", to: "Guest", label: "結果; 原文 <注記>", style: "dashed" },
      { from: "Guest", to: "Requester", label: "結果を返答", style: "dashed" },
    ],
  });
  expect(parseDiagram("sequenceDiagram\nB->>A: 本文 %% も表示; C-->>A: 担当")).toMatchObject({
    participants: [{ id: "B" }, { id: "A" }, { id: "C" }],
    messages: [{ label: "本文 %% も表示" }, { label: "担当" }],
  });
});

it("reads encoded separators as sequence message text, not statement boundaries", () => {
  const diagram = parseDiagram(
    "sequenceDiagram\r\n" +
      "Client->>Cache: 値#35;2#59;再読; Cache-->>Client: 完了#59;\r\n" +
      'Client->>Client: "原文 #59; と ;"',
  );
  expect(diagram).toMatchObject({
    messages: [
      { from: "Client", to: "Cache", label: "値#2;再読", style: "solid" },
      { from: "Cache", to: "Client", label: "完了;", style: "dashed" },
      { from: "Client", to: "Client", label: "原文 #59; と ;", style: "solid" },
    ],
  });
});

it("falls back for advanced shapes without losing ordinary quoted or negative labels", () => {
  for (const shape of ["A(-待機-)", "A[|img:icon|表示]", "A( (nested))"]) {
    expect(() => parseDiagram("flowchart LR\n" + shape + " --> B")).toThrow("2行目");
  }
  expect(
    parseDiagram('flowchart LR\nA("-待機-") --> B["|img:icon|表示"]; C(-3); D( -横-)'),
  ).toMatchObject({
    nodes: [
      { id: "A", label: "-待機-", shape: "round" },
      { id: "B", label: "|img:icon|表示", shape: "box" },
      { id: "C", label: "-3", shape: "round" },
      { id: "D", label: "-横-", shape: "round" },
    ],
  });
});

it("does not partially accept unsupported structures or configuration", () => {
  for (const [source, error] of [
    ["", "内容が空"],
    ["%% コメント\n ", "内容が空"],
    ["graph LR", "描画する項目"],
    ["flowchart XX\nA --> B", "1行目"],
    ["gantt\n title 記録", "1行目"],
    ["\ufeff%% コメント\r\n---\r\nconfig: default\r\n---\r\ngraph LR\nA", "frontmatter"],
    ['%% {init: {theme: "default"}}%%\nflowchart LR\nA', "初期化指示"],
    ["graph LR\nA --> B %%{init: {}}%%", "初期化指示"],
    ["flowchart LR\nA{{説明}}", "2行目"],
    ["flowchart LR\nA:::strong", "2行目"],
    ["flowchart LR\nA\nsubgraph part\nB", "3行目"],
    ["flowchart LR\nA --> B\nclick A callback", "3行目"],
    ["flowchart LR\nA --> B\nclassDef important color:red", "3行目"],
    ["flowchart LR\nA[未閉じ", "2行目"],
    ["flowchart LR\nA -->", "2行目"],
    ["flowchart LR\nA --o B; C --> D", "2行目"],
    ["flowchart LR\nA --x B --> C", "2行目"],
    ["flowchart LR\nA -- 仮のラベル; C --> D", "2行目"],
    ["flowchart LR\nA -- 仮のラベル %% C --> D", "2行目"],
    ["sequenceDiagram\nA->>B no colon", "2行目"],
    ["sequenceDiagram\nparticipant A as", "2行目"],
    ["sequenceDiagram\nparticipant A\nNote right A: 注釈", "3行目"],
    ["sequenceDiagram\nA->>B: 送信; Note right of A,B: 注釈", "2行目"],
    ["sequenceDiagram\nparticipant A\nloop 3x", "3行目"],
    ["sequenceDiagram\nA->B: 未対応の矢印", "2行目"],
  ]) {
    expect(() => parseDiagram(source), source).toThrow(error);
  }
});

it("checks input, physical rows, named entities and expanded connections at their boundaries", () => {
  const prefix = 'flowchart LR\nA["';
  const full = prefix + "a".repeat(diagramLimits.sourceCharacters - prefix.length - 2) + '"]';
  expect(parseDiagram(full)).toMatchObject({ kind: "flow" });
  expect(() => parseDiagram(full + " ")).toThrow("12,000文字");
  for (const end of ["\n", "\r", "\r\n"]) {
    const lines = ["flowchart LR", "A", ...Array(diagramLimits.sourceLines - 2).fill("%% 注記")];
    expect(parseDiagram(lines.join(end))).toMatchObject({ kind: "flow" });
    expect(parseDiagram(lines.join(end) + end)).toMatchObject({ kind: "flow" });
    expect(() => parseDiagram(lines.join(end) + end + "%% 201行目")).toThrow("200行");
    expect(() => parseDiagram(lines.join(end) + end + end)).toThrow("200行");
  }
  const ids = Array.from({ length: diagramLimits.sourceLines }, (_, index) => "A" + index);
  expect(parseDiagram("flowchart TB; " + ids.join("; "))).toMatchObject({
    nodes: ids.map((id) => ({ id })),
  });
  expect(() => parseDiagram("flowchart TB; " + ids.join("; ") + "; extra")).toThrow("200件");
  expect(() =>
    parseDiagram(
      "sequenceDiagram; " + ids.map((id) => "participant " + id).join("; ") + "; actor extra",
    ),
  ).toThrow("200件");
  for (const [header, edge] of [
    ["flowchart LR", "A --> B"],
    ["sequenceDiagram", "A->>B: 確認"],
  ]) {
    const source = [header, ...Array(diagramLimits.edges).fill(edge)].join("\n");
    const output = parseDiagram(source);
    if (output.kind !== "flow" && output.kind !== "sequence") throw new Error("Unexpected diagram");
    expect(output.kind === "flow" ? output.edges : output.messages).toHaveLength(
      diagramLimits.edges,
    );
    expect(() => parseDiagram(source + "\n" + edge)).toThrow("150件");
  }
  const group = (prefix: string, size: number) =>
    Array.from({ length: size }, (_, index) => prefix + index).join(" & ");
  expect(
    parseDiagram("flowchart LR; " + group("start", 10) + " --> " + group("end", 15)),
  ).toMatchObject({
    edges: expect.arrayContaining([{ from: "start9", to: "end14", label: "", style: "arrow" }]),
  });
  expect(() =>
    parseDiagram("flowchart LR; " + group("start", 11) + " --> " + group("end", 14)),
  ).toThrow("150件");
});

it("does not swallow a later statement as an unfinished node label", () => {
  for (const text of [
    "A[確認中; B[承認] --> C[公開]",
    "A(確認中; B(承認) --> C[公開]",
    "A{確認中; B{承認} --> C[公開]",
  ]) {
    expect(() => parseDiagram("flowchart LR\n" + text)).toThrow("対応していない");
  }
  expect(parseDiagram('flowchart LR; A["注記 [本文]; OK"] --> B[見直し (済); 手動]')).toMatchObject(
    {
      nodes: [{ label: "注記 [本文]; OK" }, { label: "見直し (済); 手動" }],
    },
  );
});

it.each([
  ['pie showData "pending": 1', '"done": 2', '"bad":'],
  ["classDiagram", "class A", "A -->"],
  ["erDiagram", "Room", "Room ||--o{ Bed :"],
  ["timeline", "phase : intro", "title"],
])("reports the original physical row after a %s header and leading comments", (...body) => {
  expect(() => parseDiagram(["%% reading", "", ...body].join("\r\n"))).toThrow("5行目");
});

it.each([
  ["flowchart LR", "A --> B"],
  ["sequenceDiagram", "A->>B: 報告"],
  ["erDiagram", "A ||--o{ B : contains"],
  ["classDiagram", "class A"],
  ["stateDiagram-v2", "A --> B"],
  ["pie", '"既存": 1'],
  ["timeline", "今日 : 記録"],
])("reports the physical line of an unsupported initialization in %s", (header, statement) => {
  const start = "\uFEFF%% コメント\r\n" + header + "\r" + statement + "\n";
  expect(() => parseDiagram(start + "  %% {init: {}}%%\r\n")).toThrow(/初期化指示.*4行目/u);
  expect(parseDiagram(start + "  %% 普通のコメント\r\n")).toEqual(parseDiagram(start));
});

it("reports where a document starts an unsupported frontmatter block", () => {
  expect(() => parseDiagram('\uFEFF%% 注釈\r\n\r---\ntitle: 内訳\n---\rpie\n"既存": 1')).toThrow(
    /frontmatter.*3行目/u,
  );
});

it.each([
  ["flowchart LR", "N", ";", "", "N200"],
  ["sequenceDiagram", "participant N", ";", "", "participant N200"],
  ["stateDiagram-v2", "N", ";", "", "N200"],
  ["erDiagram", "N", "\n", " ||--o{ M", "N200"],
  ["classDiagram", "N", "\n", " --> M", "N200 --> M0"],
])(
  "identifies the physical row that adds a new item beyond capacity in %s",
  (header, prefix, separator, second, extra) => {
    const filled = Array.from(
      { length: second ? 100 : 200 },
      (_, i) =>
        prefix + i + (second ? second + i + (header === "erDiagram" ? " : contains" : "") : ""),
    );
    const source = "\uFEFF%% コメント\r\n" + header + "\r" + filled.join(separator);
    expect(() => parseDiagram(source)).not.toThrow();
    expect(() => parseDiagram(source + "\r\n" + extra)).toThrow(
      new RegExp("200件.*" + (second ? 103 : 4) + "行目", "u"),
    );
  },
);

it.each([
  ["flowchart LR", "A --> B", ";"],
  ["sequenceDiagram", "A->>B: 通知", ";"],
  ["stateDiagram-v2", "A --> B", ";"],
  ["erDiagram", "A ||--o{ B : contains", "\n"],
  ["classDiagram", "A --> B", "\n"],
])("identifies the row of the first surplus connection in %s", (header, link, separator) => {
  const source = "\uFEFF%% コメント\r\n" + header + "\r" + Array(150).fill(link).join(separator);
  const expected = parseDiagram(source);
  expect(() => parseDiagram(source + "\r\n" + link)).toThrow(
    new RegExp("150件.*" + (separator === ";" ? 4 : 153) + "行目", "u"),
  );
  expect(parseDiagram(source)).toEqual(expected);
});
