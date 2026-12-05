import { expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { layoutDiagram } from "../src/layout.ts";

function sequence(statements: string) {
  const diagram = parseDiagram("sequenceDiagram\n" + statements);
  if (diagram.kind !== "sequence") throw new Error("Expected a sequence diagram");
  return diagram;
}

const measure = (value: string) => [...value].length * 8;

it("ignores keyword case in participant declarations without merging case-distinct actors", () => {
  const diagram = sequence(
    'PARTICIPANT Api AS "Reader; 受付"; AcToR api aS writerAPI\r\n' +
      "Api->>api: read; api-->>Api: reply; PARTICIPANT Api",
  );
  expect(diagram.participants).toEqual([
    { id: "Api", label: "Reader; 受付" },
    { id: "api", label: "writerAPI" },
  ]);
  expect(diagram.messages.map(({ from, to }) => [from, to])).toEqual([
    ["Api", "api"],
    ["api", "Api"],
  ]);
  for (const malformed of ["ActorName Api", "Actor Api ASAP other", "Actor Api AS"])
    expect(() => sequence(malformed)).toThrow("2行目");
});

it("keeps escaped punctuation in an actor alias without consuming the next statement", () => {
  const diagram = sequence(
    "actor Queue as Queue#35;2#59; ready; participant Ui as 表示 %% note\r\n" +
      'participant Audit as "Audit #59; log"; Queue->>Ui: deliver; Ui-->>Audit: record',
  );
  expect(diagram.participants).toEqual([
    { id: "Queue", label: "Queue#2; ready" },
    { id: "Ui", label: "表示" },
    { id: "Audit", label: "Audit #59; log" },
  ]);
  expect(diagram.messages.map(({ from, to }) => [from, to])).toEqual([
    ["Queue", "Ui"],
    ["Ui", "Audit"],
  ]);
});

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
  expect(diagram.annotations).toEqual([
    {
      kind: "note",
      from: "Reader",
      to: "Reader",
      placement: "left",
      label: "受付#1;再確認",
      afterMessages: 0,
    },
    {
      kind: "note",
      from: "Store",
      to: "Store",
      placement: "right",
      label: "https://example.test:443; <補足> #59;",
      afterMessages: 1,
    },
    {
      kind: "note",
      from: "Store",
      to: "Reader",
      placement: "over",
      label: "共有",
      afterMessages: 1,
    },
    {
      kind: "note",
      from: "Reader",
      to: "Reader",
      placement: "over",
      label: "完了",
      afterMessages: 2,
    },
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

it("keeps unnumbered messages after the last representable ordinal and allows an explicit reset", () => {
  const reachingLimit = "autonumber 90071992547409.91 .01\r\nA->>B: 最後の番号";
  const hidden = reachingLimit + "\rautonumber off\nB-->>A: 番号なし";
  const { messages } = sequence(hidden + "\nautonumber 1 .01\nA->>B: 番号を再設定");
  expect(messages.map(({ number, label }) => [number, label])).toEqual([
    ["90071992547409.91", "最後の番号"],
    [undefined, "番号なし"],
    ["1", "番号を再設定"],
  ]);
  expect(messages[1]).not.toHaveProperty("number");
  for (const resume of ["autonumber", "autonumber 0 .01"])
    expect(() => sequence(hidden + "\n" + resume + "\nA->>B: 上限超過")).toThrow(
      /連番が上限を超えています.*7行目/u,
    );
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
  expect(diagram.annotations).toBeUndefined();
  expect(diagram.messages.map(({ from, to }) => [from, to])).toEqual([
    ["Note", "autonumber"],
    ["autonumber", "Note"],
  ]);
});

it("counts physical rows, participants, messages and notes independently", () => {
  const participants = Array.from({ length: 200 }, (_, i) => "participant P" + i + ";").join("");
  const message = "P0->>P1: 送信;";
  const note = "Note over P0: 注釈;";
  // Pack the operations into one row. The header and comments fill the remaining rows.
  const body = "%%\n".repeat(198) + participants + message.repeat(150) + note.repeat(200);
  const diagram = sequence(body);
  expect(diagram.participants).toHaveLength(200);
  expect(diagram.messages).toHaveLength(150);
  expect(diagram.annotations).toHaveLength(200);
  expect(() => sequence(body + "participant Another")).toThrow(/項目は200件/u);
  expect(() => sequence(body + message)).toThrow(/メッセージは150件/u);
  expect(() => sequence(body + note)).toThrow(/注釈・活性・区画は200件.*200行目/u);
  expect(() => sequence(body + "\n%%")).toThrow(/200行まで/u);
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

it("opens the receiver for plus, closes the sender for minus, and keeps one stack per actor", () => {
  const diagram = sequence(
    "activate Cache; Reader->>+Cache: 別の活性へ\n" +
      "Cache-->>-Reader: 受信者ではなく送信者が終了\n" +
      "Note over Cache: 続き; deactivate Cache; actor Cache as 記録",
  );
  expect(diagram.participants.map(({ id }) => id)).toEqual(["Reader", "Cache"]);
  expect(diagram.annotations).toEqual([
    { kind: "activation", actor: "Cache", change: "start", depth: 1, afterMessages: 0 },
    {
      kind: "activation",
      actor: "Cache",
      change: "start",
      depth: 2,
      afterMessages: 1,
      inline: true,
    },
    {
      kind: "activation",
      actor: "Cache",
      change: "end",
      depth: 2,
      afterMessages: 2,
      inline: true,
    },
    {
      kind: "note",
      from: "Cache",
      to: "Cache",
      placement: "over",
      label: "続き",
      afterMessages: 2,
    },
    { kind: "activation", actor: "Cache", change: "end", depth: 1, afterMessages: 2 },
  ]);
  expect(diagram.messages.map(({ from, to }) => [from, to])).toEqual([
    ["Reader", "Cache"],
    ["Cache", "Reader"],
  ]);
});

it("independently deactivates two senders when both receive nested calls", () => {
  const { annotations } = sequence("A->>+B: 開始; B->>+C: 引き継ぎ; B-->>-A: 返却; C-->>-B: 完了");
  expect(
    annotations?.map((event) => event.kind === "activation" && [event.actor, event.change]),
  ).toEqual([
    ["B", "start"],
    ["C", "start"],
    ["B", "end"],
    ["C", "end"],
  ]);
});

it.each([
  ["A->>+B: 開始\nA-->>-B: 送信者が非活性", "非活性"],
  ["A->>B: 開始\ndeactivate B", "非活性"],
  ["A->>B: 開始\nactivate Ghost", "参加者"],
  ["A->>B: 開始\nactivate A, B", "構文"],
  ["A->>B: 開始\nA->>+-B: 余分な演算子", "構文"],
])("reports the physical row and reason for a malformed activation: %s", (statements, reason) => {
  expect(() => sequence(statements)).toThrow(new RegExp(reason + ".*3行目", "u"));
});

it("draws stacked activations with arrow endpoints touching the correct bars", () => {
  const diagram = sequence(
    "activate A; A->>+B: 呼び出し\nA->>+B: 入れ子\nB-->>-A: 内側の完了\n" +
      "B-->>-A: 外側の完了\nA->>A: 活性が続く",
  );
  const layout = layoutDiagram(diagram, measure);
  const [a, b, aOpen, outer, inner] = layout.boxes;
  const [aLife] = layout.paths;
  const [call, nested, innerReply, outerReply] = layout.paths.filter(({ arrow }) => arrow);
  const top = ({ y, height }: { y: number; height: number }) => y - height / 2;
  const bottom = ({ y, height }: { y: number; height: number }) => y + height / 2;
  expect(aOpen.x).toBe(a.x);
  expect(outer.x).toBe(b.x);
  expect(inner.x).toBeGreaterThan(outer.x);
  expect(bottom(aOpen)).toBe(aLife.points.at(-1)?.y);
  expect(top(outer)).toBe(call.points.at(-1)?.y);
  expect(top(inner)).toBe(nested.points.at(-1)?.y);
  expect(bottom(inner)).toBe(innerReply.points[0].y);
  expect(bottom(outer)).toBe(outerReply.points[0].y);
  expect(top(inner)).toBeGreaterThan(top(outer));
  expect(bottom(inner)).toBeLessThan(bottom(outer));
  expect(call.points[0].x).toBe(aOpen.x + aOpen.width / 2);
  expect(call.points.at(-1)?.x).toBe(outer.x - outer.width / 2);
  expect(innerReply.points[0].x).toBe(outer.x - outer.width / 2);
  expect(innerReply.points.at(-1)?.x).toBe(aOpen.x + aOpen.width / 2);
});

it("starts a self activation on receipt and ends it when the returning self arrow completes", () => {
  const layout = layoutDiagram(sequence("A->>+A: 開く; A-->>-A: 閉じる; A->>A: 元に戻る"), measure);
  const [a, active] = layout.boxes;
  const [start, stop, plain] = layout.paths.filter(({ arrow }) => arrow);
  expect(active.y - active.height / 2).toBe(start.points.at(-1)?.y);
  expect(active.y + active.height / 2).toBe(stop.points.at(-1)?.y);
  expect(start.points[0].x).toBe(a.x);
  expect(start.points.at(-1)?.x).toBeGreaterThan(a.x);
  expect(stop.points.at(-1)?.x).toBeGreaterThan(a.x);
  expect(plain.points.at(-1)?.x).toBe(a.x);
});

it("preserves multiple else branches and nested opt and loop frames in the original order", () => {
  const diagram = sequence(
    "autonumber; alt 条件#59;A; opt; A->>B: 依頼; end; else 条件B\n" +
      "loop 再送 %% コメント\nB-->>A: 応答; end; else; Note over A: 完了; end",
  );
  expect(diagram.annotations).toMatchObject([
    { kind: "open", frame: "alt", label: "条件;A", afterMessages: 0 },
    { kind: "open", frame: "opt", label: "", afterMessages: 0 },
    { kind: "end", afterMessages: 1 },
    { kind: "else", label: "条件B", afterMessages: 1 },
    { kind: "open", frame: "loop", label: "再送", afterMessages: 1 },
    { kind: "end", afterMessages: 2 },
    { kind: "else", label: "", afterMessages: 2 },
    { kind: "note", afterMessages: 2 },
    { kind: "end", afterMessages: 2 },
  ]);
  expect(diagram.messages.map(({ number }) => number)).toEqual(["1", "2"]);
  expect(sequence("alt; A->>A: 条件; end").annotations).toHaveLength(2);
});

it.each([
  ["A->>B: 正常\nelse フレームなし", /else.*3行目/u],
  ["A->>B: 正常\nend", /end.*3行目/u],
  ["A->>B: 正常\nopt 未完", /opt.*3行目/u],
  ["alt 条件; loop 別の区画; else 同じ階層ではない; end; end", /else.*2行目/u],
  ["A->>B: 正常\nloop 枠; end 余計なラベル", /構文.*3行目/u],
])("rejects an invalid frame even after valid statements: %s", (statements, error) => {
  expect(() => sequence(statements)).toThrow(error);
});

it("keeps section titles, nested content and branch dividers within the frame bounds", () => {
  const layout = layoutDiagram(
    sequence(
      "participant A; participant B; participant Unrelated\n" +
        "alt 処理\nA->>B: call\nNote right of B: details\n" +
        "else 再試行\nopt 準備\nB-->>B: retry\nend\nend",
    ),
    measure,
  );
  const [a, b, unrelated, note] = layout.boxes;
  const pathFor = (text: string) =>
    layout.paths.find(({ caption }) => caption?.label.lines.join("") === text)!;
  const outer = pathFor("alt 処理").points;
  const inner = pathFor("opt 準備").points;
  const divider = pathFor("else 再試行");
  const [call, retry] = layout.paths.filter(({ arrow }) => arrow);
  expect(outer[0].x).toBeLessThan(a.x);
  expect(outer[1].x).toBeGreaterThan(note.x + note.width / 2);
  expect(outer[1].x).toBeLessThan(unrelated.x);
  expect(inner[0].x).toBeGreaterThan(outer[0].x);
  expect(inner[1].x).toBeLessThan(outer[1].x);
  expect(inner[1].x).toBeGreaterThan(b.x);
  expect(divider.points.map(({ x }) => x)).toEqual([outer[0].x, outer[1].x]);
  expect(outer[0].y).toBeLessThan(call.points[0].y);
  expect(call.points[0].y).toBeLessThan(divider.points[0].y);
  expect(divider.dashed).toBe(true);
  expect(divider.points[0].y).toBeLessThan(inner[0].y);
  expect(inner[0].y).toBeLessThan(retry.points[0].y);
  expect(retry.points.at(-1)?.y).toBeLessThan(inner[2].y);
  expect(inner[2].y).toBeLessThan(outer[2].y);
  expect(outer[0].x).toBeGreaterThan(0);
  expect(outer[1].x).toBeLessThan(layout.width);
  expect(outer[2].y).toBeLessThan(layout.height);
});

it.each([
  ["UI", "UI->>Server: request"],
  ["Server", "Server-->>UI: reply"],
])("keeps a frame outside all active bars of its participating sender %s", (sender, message) => {
  for (const depth of [0, 1, 2, 3, 16]) {
    const diagram = sequence(
      [
        "participant UI; participant Server; participant Audit",
        ...Array.from({ length: depth }, () => "activate " + sender),
        "activate Audit",
        "opt hit",
        message,
        "end",
        "deactivate Audit",
        ...Array.from({ length: depth }, () => "deactivate " + sender),
      ].join("\n"),
    );
    const layout = layoutDiagram(diagram, measure);
    const start = layout.boxes[sender === "UI" ? 0 : 1].x;
    const spans = layout.boxes.filter(({ behindCaptions }) => behindCaptions);
    const audit = spans.at(-1)!;
    const active = spans.slice(0, -1);
    expect(active).toHaveLength(depth);
    const left = depth ? Math.min(...active.map(({ x, width }) => x - width / 2)) : start;
    const right = depth ? Math.max(...active.map(({ x, width }) => x + width / 2)) : start;
    const frame = layout.paths.find(({ caption }) => caption?.label.lines.join("") === "opt hit")!;
    const arrow = layout.paths.find(({ arrow }) => arrow)!;

    expect(frame.points[0].x).toBeLessThan(left);
    expect(frame.points[1].x).toBeGreaterThan(right);
    expect(frame.points[1].x).toBeLessThan(audit.x - audit.width / 2);
    expect(arrow.points[0].x).toBe(sender === "UI" ? right : left);
  }
});

it("limits activation depth and frame depth independently, including semicolon-packed rows", () => {
  const start = "participant A;";
  expect(sequence(start + "activate A;".repeat(16)).annotations).toHaveLength(16);
  expect(() => sequence(start + "activate A;".repeat(17))).toThrow(/16段.*2行目/u);
  expect(sequence(start + "loop;".repeat(16) + "end;".repeat(16)).annotations).toHaveLength(32);
  expect(() => sequence(start + "loop;".repeat(17) + "end;".repeat(17))).toThrow(/16段.*2行目/u);
});
