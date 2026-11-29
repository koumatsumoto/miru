import { expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { layoutDiagram } from "../src/layout.ts";

function sequence(statements: string) {
  const diagram = parseDiagram("sequenceDiagram\n" + statements);
  if (diagram.kind !== "sequence") throw new Error("Expected a sequence diagram");
  return diagram;
}

const measure = (value: string) => [...value].length * 8;

it("places left, right, single and shared notes among messages with implicit participants", () => {
  const diagram = sequence(
    "NOTE left OF Reader: 受付#35;1#59;再確認; Reader->>Store: 依頼\r\n" +
      'Note right of Store: "https://example.test:443; <補足> #59;"\r\n' +
      "Note over Store,Reader: 共有\r\n" +
      "Store-->>Reader: 応答; note over Reader: 完了; actor Store as 記録",
  );
  expect(diagram.participants).toEqual([
    { id: "Reader", label: "Reader" },
    { id: "Store", label: "記録" },
  ]);
  expect(diagram.notes).toEqual([
    { from: "Reader", to: "Reader", placement: "left", label: "受付#1;再確認", afterMessages: 0 },
    {
      from: "Store",
      to: "Store",
      placement: "right",
      label: "https://example.test:443; <補足> #59;",
      afterMessages: 1,
    },
    { from: "Store", to: "Reader", placement: "over", label: "共有", afterMessages: 1 },
    { from: "Reader", to: "Reader", placement: "over", label: "完了", afterMessages: 2 },
  ]);
  expect(diagram.messages.map(({ label }) => label)).toEqual(["依頼", "応答"]);
});

it("can draw only a note and creates its participants in order of reference", () => {
  const diagram = sequence("Note over Writer, Editor: 原稿");
  expect(diagram.participants.map(({ id }) => id)).toEqual(["Writer", "Editor"]);
  expect(diagram.messages).toEqual([]);
  expect(layoutDiagram(diagram, measure).boxes.map(({ label }) => label.lines.join(""))).toEqual([
    "Writer",
    "Editor",
    "原稿",
  ]);
});

it.each([
  "Note beside Reader: malformed",
  "Note left Reader: malformed",
  "Note right of Reader, Store: malformed",
  "Note over Reader, Store, Editor: malformed",
  "Note over Reader, : malformed",
  "Note over Reader missing colon",
  'Note over Reader: "unterminated',
])("rejects a malformed note after otherwise valid statements: %s", (statement) => {
  expect(() => sequence("Reader->>Store: 依頼\n" + statement)).toThrow("3行目");
});

it("keeps sequence ordinals off by default and continues counting when they are hidden", () => {
  const { messages } = sequence(
    "Reader->>Store: 準備\n" +
      "autonumber\nReader->>Store: 受付\nNote over Store: メモ\nStore-->>Reader: 応答\n" +
      "autonumber OFF; Reader->>Reader: 確認\n" +
      "autonumber %% 続き\nReader-->>Store: 再送",
  );
  expect(messages.map((message) => [message.number, message.label])).toEqual([
    [undefined, "準備"],
    ["2", "受付"],
    ["3", "応答"],
    [undefined, "確認"],
    ["5", "再送"],
  ]);
  expect(messages[0]).not.toHaveProperty("number");
});

it("sets decimal start and step without rounding drift and uses step one for a lone start", () => {
  const { messages } = sequence(
    "autonumber 10.19 .01; A->>B: 一\n" +
      "Note over B: 番号を消費しない\nB-->>A: 二\nA->>A: 三\n" +
      "autonumber 7\nA->>B: 四\nB-->>A: 五",
  );
  expect(messages.map(({ number }) => number)).toEqual(["10.19", "10.2", "10.21", "7", "8"]);
});

it("leaves the running number and increment unchanged when given zero", () => {
  const { messages } = sequence("autonumber 7 2; A->>B: 一; autonumber 0 0; B-->>A: 二; A->>A: 三");
  expect(messages.map(({ number }) => number)).toEqual(["7", "9", "11"]);
});

it.each([".", ". 1", "-1", "1.001", "1e3", "2 3 4", "off 1", '"1"', "1234567890123456"])(
  "rejects a numbering directive outside the supported decimal range: %s",
  (args) => {
    expect(() => sequence("A->>B: 依頼\nautonumber " + args)).toThrow("3行目");
  },
);

it("still allows note and autonumber names as participants in messages", () => {
  const diagram = sequence("Note->>autonumber: メモ; autonumber-->>Note: 確認");
  expect(diagram.notes).toBeUndefined();
  expect(diagram.messages.map(({ from, to }) => [from, to])).toEqual([
    ["Note", "autonumber"],
    ["autonumber", "Note"],
  ]);
});

it("bounds semicolon-delimited notes independently of the message count", () => {
  const messages = "A->>A: 送信;".repeat(150);
  const notes = "Note over A: 注釈;".repeat(200);
  const diagram = sequence(messages + notes);
  expect(diagram.messages).toHaveLength(150);
  expect(diagram.notes).toHaveLength(200);
  expect(() => sequence(messages + notes + "Note over A: 注釈")).toThrow("200件");
});

it("keeps notes inside the canvas without covering an unrelated adjacent lifeline", () => {
  const wrapped = "日本語と絵文字👩‍💻の長い補足".repeat(5);
  const diagram = sequence(
    "participant A; participant B; participant C; participant D\n" +
      "Note left of A: 左端; A->>B: 依頼\n" +
      "Note right of A: " +
      wrapped +
      "\n" +
      "Note over C,B: 逆順の共有; Note over D: 単独; Note right of D: 右端\n" +
      "B-->>A: 応答",
  );
  const layout = layoutDiagram(diagram, measure);
  const [a, b, c, d, left, between, over, single, right] = layout.boxes;
  const [request, reply] = layout.paths.filter(({ arrow }) => arrow);
  expect(left.x + left.width / 2).toBeLessThan(a.x);
  expect(right.x - right.width / 2).toBeGreaterThan(d.x);
  expect(between.x - between.width / 2).toBeGreaterThan(a.x);
  expect(between.x + between.width / 2).toBeLessThan(b.x);
  expect(between.label.lines.length).toBeGreaterThan(1);
  expect(between.label.lines.join("")).toBe(wrapped);
  expect(over.x - over.width / 2).toBeGreaterThan(a.x);
  expect(over.x - over.width / 2).toBeLessThan(b.x);
  expect(over.x + over.width / 2).toBeGreaterThan(c.x);
  expect(over.x + over.width / 2).toBeLessThan(d.x);
  expect(single.x).toBe(d.x);
  expect(left.y + left.height / 2).toBeLessThan(request.points[0].y);
  expect(between.y - between.height / 2).toBeGreaterThan(request.points[0].y);
  expect(right.y + right.height / 2).toBeLessThan(reply.points[0].y);
  for (const { x, y, width, height } of layout.boxes) {
    expect(x - width / 2).toBeGreaterThan(0);
    expect(x + width / 2).toBeLessThan(layout.width);
    expect(y - height / 2).toBeGreaterThan(0);
    expect(y + height / 2).toBeLessThan(layout.height);
  }
});

it("places ordinals below their arrows, including a self message, separate from captions", () => {
  const layout = layoutDiagram(
    sequence("autonumber\nA->>B: 依頼; B-->>B: 内部; B-->>A: 応答"),
    measure,
  );
  const [a, b, first, second, third] = layout.boxes;
  const arrows = layout.paths.filter(({ arrow }) => arrow);
  expect([first.x, second.x, third.x]).toEqual([a.x, b.x, b.x]);
  expect([first, second, third].map(({ label }) => label.lines.join(""))).toEqual(["1", "2", "3"]);
  expect(arrows.map(({ caption }) => caption?.label.lines.join(""))).toEqual([
    "依頼",
    "内部",
    "応答",
  ]);
  [first, second, third].forEach((badge, i) => {
    expect(badge.y - badge.height / 2).toBeGreaterThan(
      Math.max(...arrows[i].points.map(({ y }) => y)),
    );
    expect(badge.y + badge.height / 2).toBeLessThan(layout.height);
  });
});
