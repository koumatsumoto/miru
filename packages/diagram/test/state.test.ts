import { expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";

function parseState(body: string) {
  const result = parseDiagram("stateDiagram-v2\n" + body);
  if (result.kind !== "state") throw new Error("Expected a state diagram");
  return result;
}

it("keeps the same state and transition model for the original Mermaid header", () => {
  const source =
    "Ready --> Review; Review --> [*]\n" +
    'state "確認" as Review {\n[*] --> Check; Check --> [*]\n}';
  expect(parseDiagram("stateDiagram\n" + source)).toEqual(parseState(source));
});

it("keeps implicit state identities when aliases and descriptions are defined later", () => {
  const diagram = parseState(
    "Draft --> Check: 申請\r\n" +
      'state "確認中" as Check; Check : entry / 通知\n' +
      "Draft: 下書き; Check --> Draft: 差し戻す",
  );
  expect(diagram).toEqual({
    kind: "state",
    nodes: [
      { id: "Draft", kind: "state", label: "下書き" },
      { id: "Check", kind: "state", label: "確認中\nentry / 通知" },
    ],
    edges: [
      { from: "Draft", to: "Check", label: "申請" },
      { from: "Check", to: "Draft", label: "差し戻す" },
    ],
  });
});

it("reads aliases and transition text as literal labels with URLs, colons, and separators", () => {
  const diagram = parseState(
    'state "https://example.test:443; <注記> %% 原文" as Portal\n' +
      'Portal-->Complete: "完了; 次の段階"\n' +
      "Complete --> Portal: 12:30に再開#59;手動 %% コメント",
  );
  expect(diagram.nodes[0].label).toBe("https://example.test:443; <注記> %% 原文");
  expect(diagram.edges.map(({ label }) => label)).toEqual(["完了; 次の段階", "12:30に再開;手動"]);
});

it("connects Unicode state identifiers without requiring romanized aliases", () => {
  const diagram = parseState(
    'state "受付中" as 受付; 受付-->工程２: 確認\n' +
      'state "処理の流れ" as 工程２ {\n' +
      "[*] --> 𠮷田; 𠮷田 --> Cafe\u0301; Cafe\u0301 --> [*]\n" +
      "}\n工程２ --> 完了",
  );
  expect(diagram.nodes.filter(({ kind }) => kind === "state" || kind === "compound")).toEqual([
    { id: "受付", kind: "state", label: "受付中" },
    { id: "工程２", kind: "compound", label: "処理の流れ" },
    { id: "𠮷田", kind: "state", label: "𠮷田", parent: "工程２" },
    { id: "Cafe\u0301", kind: "state", label: "Cafe\u0301", parent: "工程２" },
    { id: "完了", kind: "state", label: "完了" },
  ]);
  expect(diagram.edges).toMatchObject([
    { from: "受付", to: "工程２", label: "確認" },
    { to: "𠮷田" },
    { from: "𠮷田", to: "Cafe\u0301" },
    { from: "Cafe\u0301" },
    { from: "工程２", to: "完了" },
  ]);
});

it("does not treat Unicode punctuation, styles or whitespace as part of a state ID", () => {
  for (const line of [
    "受付。 --> 工程",
    "受付 工程 --> 完了",
    "受付:::strong",
    "受付 --> 別の区画/下書き",
  ])
    expect(() => parseState("準備\n" + line), line).toThrow(/3行目/u);
});

it("distinguishes initial and final markers in each scope and never collides with a named state", () => {
  const diagram = parseState(
    "[*] --> root_start; root_start --> [*]; root_start --> Review\n" +
      "state Review {\n" +
      "[*] --> Inner; Inner --> [*]; [*] --> Extra; Extra --> [*]\n" +
      "}\nReview --> [*]",
  );
  const markers = diagram.nodes.filter(({ kind }) => kind === "initial" || kind === "final");
  expect(markers.map(({ kind, parent }) => [kind, parent])).toEqual([
    ["initial", undefined],
    ["final", undefined],
    ["initial", "Review"],
    ["final", "Review"],
  ]);
  expect(new Set(diagram.nodes.map(({ id }) => id)).size).toBe(diagram.nodes.length);
  const [initial, final, reviewInitial, reviewFinal] = markers;
  expect(diagram.edges.map(({ from, to }) => [from, to])).toEqual([
    [initial.id, "root_start"],
    ["root_start", final.id],
    ["root_start", "Review"],
    [reviewInitial.id, "Inner"],
    ["Inner", reviewFinal.id],
    [reviewInitial.id, "Extra"],
    ["Extra", reviewFinal.id],
    ["Review", final.id],
  ]);
});

it("can transition directly from an initial marker to a distinct final marker", () => {
  const { nodes, edges } = parseState("[*] --> [*]: 何もしない");
  expect(nodes.map(({ kind }) => kind)).toEqual(["initial", "final"]);
  expect(edges).toEqual([{ from: nodes[0].id, to: nodes[1].id, label: "何もしない" }]);
  expect(nodes[0].id).not.toBe(nodes[1].id);
});

it("allows transitions to compound containers and among states in the same parent", () => {
  const diagram = parseState(
    "Order --> Review; Review --> Publish\n" +
      'state "レビュー室" as Review {\n' +
      "Waiting --> Verdict\n" +
      "Verdict: 判定区画\n" +
      "state Verdict {\n" +
      "[*] --> Approve; Approve --> [*]\n" +
      "}\n" +
      "Waiting: 受付\n" +
      "}\n" +
      'state "公開処理" as Publish {\nWork --> [*]\n}',
  );
  expect(diagram.nodes).toEqual(
    expect.arrayContaining([
      { id: "Review", kind: "compound", label: "レビュー室" },
      { id: "Publish", kind: "compound", label: "公開処理" },
      { id: "Verdict", kind: "compound", label: "判定区画", parent: "Review" },
      { id: "Waiting", kind: "state", label: "受付", parent: "Review" },
      { id: "Approve", kind: "state", label: "Approve", parent: "Verdict" },
      { id: "Work", kind: "state", label: "Work", parent: "Publish" },
    ]),
  );
  expect(diagram.edges.slice(0, 3)).toEqual([
    { from: "Order", to: "Review", label: "" },
    { from: "Review", to: "Publish", label: "" },
    { from: "Waiting", to: "Verdict", label: "" },
  ]);
});

it("accepts empty compound declarations and semicolon-separated states", () => {
  const diagram = parseState("state Soon {}; state Working {; Input --> Output; }; Soon-->Working");
  expect(diagram.nodes.map(({ id, kind, parent }) => [id, kind, parent])).toEqual([
    ["Soon", "compound", undefined],
    ["Working", "compound", undefined],
    ["Input", "state", "Working"],
    ["Output", "state", "Working"],
  ]);
});

it("rejects a forward reference outside a compound instead of making a phantom root state", () => {
  expect(() => parseState("Ready --> Private\r\nstate Review {\rPrivate\r}")).toThrow(
    /別の区画.*2行目/u,
  );
});

it("rejects a direct transition from one compound interior to the inside of another", () => {
  expect(() =>
    parseState("state First {\nOnlyFirst --> OnlySecond\n}\nstate Second {\nOnlySecond\n}"),
  ).toThrow(/別の区画.*3行目/u);
});

it("fails when the same name would declare nodes in different scopes", () => {
  expect(() => parseState("Shared\nstate Folder {\nShared\n}")).toThrow(/状態ID.*4行目/u);
});

it("does not silently merge two bodies or drop a second compound heading", () => {
  expect(() => parseState("state Review {}\nstate Review {}")).toThrow(/区画が重複.*3行目/u);
  expect(() => parseState('state "最初" as Review {}\nReview: 二つ目')).toThrow(/見出し.*3行目/u);
});

it.each([
  ["}\nAnother", /閉じる複合状態.*2行目/u],
  ["state Review {\nA --> B", /閉じかっこ.*2行目/u],
  ['state "未閉じ\nA --> B', /構文.*2行目/u],
  ['state "別名" Review', /構文.*2行目/u],
  ["[*]", /構文.*2行目/u],
])("reports the source row for incomplete or ambiguous state syntax: %s", (source, error) => {
  expect(() => parseState(source)).toThrow(error);
});

it.each([
  "state Choice <<choice>>",
  "state Fork <<fork>>",
  "state Join <<join>>",
  "state History <<history>>",
  "A --> [H]",
  "state Concurrent {; A; --; B; }",
  "note right of Ready : outside this subset",
  "Ready:::strong",
  "Ready --> Running:::strong",
  "style Ready fill:red",
  "click Ready href https://example.test",
  "direction LR",
])("rejects the whole input instead of drawing a partial diagram for %s", (source) => {
  expect(() => parseState("Ready --> Running\n" + source)).toThrow("3行目");
});

it.each([
  "accTitle: 公開フロー",
  "accDescr : 下書きを公開する手順",
  "ACCDESCR: 下書きを公開する手順",
])("falls back at the original row instead of turning %s into a state", (metadata) => {
  const source = ["\uFEFF%% reading", "stateDiagram-v2", "Draft --> Published", metadata].join(
    "\r\n",
  );
  expect(() => parseDiagram(source)).toThrow(/対応していないMermaid構文.*4行目/u);
});

it("keeps similarly named states and reserved words used as literal transition labels", () => {
  const diagram = parseState(
    "state accTitle\n" +
      'Draft --> accTitle: "accDescr: 作業の説明"\n' +
      "accTitle --> accTitleDraft\n" +
      "accTitleDraft: 下書き",
  );
  expect(diagram.nodes.map(({ id, label }) => [id, label])).toEqual([
    ["accTitle", "accTitle"],
    ["Draft", "Draft"],
    ["accTitleDraft", "下書き"],
  ]);
  expect(diagram.edges.map(({ label }) => label)).toEqual(["accDescr: 作業の説明", ""]);
});

it("rejects an initialization directive even after plain state labels", () => {
  expect(() => parseState("A --> B: 繰り返す %%{init: {}}%%")).toThrow("初期化指示");
});

it("sets independent state and transition limits on semicolon-separated bodies", () => {
  const nodes = (count: number) => Array.from({ length: count }, (_, i) => "State" + i).join(";");
  expect(parseState(nodes(200)).nodes).toHaveLength(200);
  expect(() => parseState(nodes(201))).toThrow("200件");
  expect(parseState("A --> B;".repeat(150)).edges).toHaveLength(150);
  expect(() => parseState("A --> B;".repeat(151))).toThrow("150件");
});

it.each(["{}", "{ }", "{; }", "{\n}"])(
  "counts the innermost empty state in the nesting limit regardless of brace spacing: %s",
  (emptyBody) => {
    const nested = (depth: number) =>
      Array.from({ length: depth - 1 }, (_, i) => "state Scope" + i + " {;").join("") +
      "state Leaf " +
      emptyBody +
      ";" +
      "};".repeat(depth - 1);
    expect(parseState(nested(16)).nodes).toHaveLength(16);
    expect(() => parseState(nested(17))).toThrow(/16段.*2行目/u);
  },
);
