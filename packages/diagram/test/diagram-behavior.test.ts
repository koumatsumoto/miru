import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { renderDiagramPng } from "../src/browser.ts";
import { parseDiagram } from "../src/index.ts";

const palette = Object.freeze({
  bg: "#ffffff",
  canvas: "#f5f3ee",
  fg: "#252520",
  muted: "#6f6a62",
  accent: "#8d5500",
  selected: "#ffdd8c",
});
const pngPrefix = "data:image/png;base64,";
const mockPng = pngPrefix + "iVBORw0KGgo=";

const directions = [
  ["LR", "LR", 1, 0],
  ["RL", "RL", -1, 0],
  ["TB", "TB", 0, 1],
  ["TD", "TB", 0, 1],
  ["BT", "BT", 0, -1],
] as const;
const participantsSource =
  'sequenceDiagram\nactor person as "依頼; チーム"\nparticipant Api\nApi->>Db: read\nparticipant person\nparticipant Api as 管理\nDb-->>person: yes';
const messagesSource = "sequenceDiagram; A->>B: request; B-->>B: self; B->>A:";
const labelsSource =
  "sequenceDiagram\nA->>B: 項目#35;1#59;確認; " +
  'B-->>A: "#59; \\"見出し\\" \\\\ tail"\nA->>A: wrap: first<br/>last';
const sequenceLabels = ["項目#1;確認", '#59; "見出し" \\ tail', "wrap: first<br/>last"];
const flowSource = 'graph LR\r\nA["原文"] -->|確認| B\r\n';

function flow(source: string) {
  const result = parseDiagram(source);
  if (result.kind !== "flow") throw new Error("Expected a flowchart");
  return result;
}

function sequence(source: string) {
  const result = parseDiagram(source);
  if (result.kind !== "sequence") throw new Error("Expected a sequence diagram");
  return result;
}

// Exercise the public browser entry without requiring a real Canvas in Node.
// Real PNG decoding and source fallback are covered in tests/browser-node/preview.test.mjs.
function canvasSurface(output = mockPng) {
  let dash: number[] = [];
  let points: Array<[number, number]> = [];
  const strokes: Array<{ dash: number[]; points: Array<[number, number]>; width: number }> = [];
  const labels: string[] = [];
  const boxes: number[] = [];
  const frames: Array<[number, number, number, number]> = [];
  const corners: number[] = [];
  const circles: number[] = [];
  const circleCenters: Array<[number, number]> = [];
  const ellipses: Array<[number, number]> = [];
  const fills: string[] = [];
  const rectangleFills: string[] = [];
  let arrowheads = 0;
  const addPoint = (x: number, y: number) => points.push([x, y]);
  const ctx = {
    lineWidth: 0,
    fillStyle: "",
    measureText: vi.fn((text: string) => ({ width: [...text].length * 8 })),
    scale: () => {},
    fillRect() {
      rectangleFills.push(this.fillStyle);
    },
    strokeRect: (x: number, y: number, width: number, height: number) =>
      frames.push([x, y, width, height]),
    setLineDash(next: number[]) {
      dash = [...next];
    },
    beginPath() {
      points = [];
    },
    moveTo: addPoint,
    lineTo: addPoint,
    closePath: () => {
      if (points.length === 3) arrowheads++;
    },
    stroke() {
      if (points.length) strokes.push({ dash, points, width: this.lineWidth });
    },
    fill() {
      fills.push(this.fillStyle);
    },
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    arc(x: number, y: number, radius: number) {
      circleCenters.push([x, y]);
      circles.push(radius);
    },
    ellipse: (_x: number, _y: number, rx: number, ry: number) => ellipses.push([rx, ry]),
    roundRect(x: number, _y: number, width: number, _height: number, corner: number) {
      boxes.push(x + width / 2);
      corners.push(corner);
    },
    fillText(label: string) {
      labels.push(label);
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toDataURL: vi.fn(() => output),
  };
  const createElement = vi.fn(() => canvas);
  vi.stubGlobal("document", { createElement });
  return {
    canvas,
    createElement,
    strokes,
    labels,
    boxes,
    frames,
    corners,
    circles,
    circleCenters,
    ellipses,
    fills,
    rectangleFills,
    arrowheads: () => arrowheads,
    measureText: ctx.measureText,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("parseDiagram", () => {
  describe("flowcharts", () => {
    it.each(directions)("accepts %s in graph and flowchart headers", (declared, expected) => {
      for (const header of ["flowchart", "graph"]) {
        const source = header + " " + declared + "\nA --> B";
        expect(flow(source).direction).toBe(expected);
      }
    });

    it("keeps first occurrence order but replaces a repeated explicit node definition", () => {
      const result = flow(
        "graph RL\n2 --> api_v1.dev-east\napi_v1.dev-east[旧]\n2 --> _ok\napi_v1.dev-east(新)",
      );
      expect(result.nodes).toEqual([
        { id: "2", label: "2", shape: "box" },
        { id: "api_v1.dev-east", label: "新", shape: "round" },
        { id: "_ok", label: "_ok", shape: "box" },
      ]);
    });

    it("parses box, rounded and decision shapes with quoted or plain labels", () => {
      expect(
        flow('flowchart LR\nA["[箱]"] --> B("-待機-") --> C{判断}; D(-3)').nodes,
      ).toMatchObject([
        { id: "A", shape: "box", label: "[箱]" },
        { id: "B", shape: "round", label: "-待機-" },
        { id: "C", shape: "decision", label: "判断" },
        { id: "D", shape: "round", label: "-3" },
      ]);
    });

    it.each(["D(-待機-)", "D[|kind:value|text]", "D(((二重円)))", "D{{六角}}"])(
      "rejects unsupported node shape %s",
      (shape) => {
        expect(() => flow("flowchart TB\n" + shape)).toThrow("2行目");
      },
    );

    it("distinguishes arrows from open lines and accepts either form of edge label", () => {
      const result = flow(
        'flowchart LR\nA-->|go|B ---|"左|右"| C -- keep --> D -- wait --- onCall',
      );
      expect(result.edges.map(({ from, to, label, style }) => [from, to, label, style])).toEqual([
        ["A", "B", "go", "arrow"],
        ["B", "C", "左|右", "line"],
        ["C", "D", "keep", "arrow"],
        ["D", "onCall", "wait", "line"],
      ]);
    });

    it.each(["A---oB", "A---xB", "A-.-oB", "A ----> B"])(
      "rejects unsupported edge marker or length in %s",
      (edge) => {
        expect(() => flow("flowchart LR\n" + edge)).toThrow("2行目");
      },
    );

    it.each(["A -- one -->|two| B", 'A -- "" -->|two| B', 'A -- "" ---|two| B'])(
      "rejects duplicate edge labels in %s, including empty first labels",
      (edge) => {
        expect(() => flow("flowchart LR\n" + edge)).toThrow("2行目");
      },
    );

    it("accepts an explicitly empty middle edge label on its own", () => {
      expect(flow('flowchart LR\nA -- "" --> B').edges[0]?.label).toBe("");
    });

    it("expands grouped chains and keeps explicit parallel edges without duplicating a group ID", () => {
      const result = flow("graph LR; A & B --> X & Y --> Z; A & A --> X; Z --> Z; Z --> A");
      expect(result.nodes.map(({ id }) => id)).toEqual(["A", "B", "X", "Y", "Z"]);
      expect(result.edges.map(({ from, to }) => from + ":" + to)).toEqual([
        "A:X",
        "A:Y",
        "B:X",
        "B:Y",
        "X:Z",
        "Y:Z",
        "A:X",
        "Z:Z",
        "Z:A",
      ]);
    });

    it("allows subgraph and end as node IDs with labels or edges", () => {
      const plain = flow("graph LR; subgraph[表示名] --> end; A --> subgraph");
      expect(plain.nodes.map(({ id }) => id)).toEqual(["subgraph", "end", "A"]);
      expect(plain.edges.map(({ from, to }) => [from, to])).toEqual([
        ["subgraph", "end"],
        ["A", "subgraph"],
      ]);
    });
  });

  describe("sequence diagrams", () => {
    it("accepts a participant declaration without any messages", () => {
      expect(sequence("sequenceDiagram\nparticipant Reader").messages).toEqual([]);
    });

    it("retains declaration order and aliases across later declarations", () => {
      expect(sequence(participantsSource).participants).toEqual([
        { id: "person", label: "依頼; チーム" },
        { id: "Api", label: "管理" },
        { id: "Db", label: "Db" },
      ]);
    });

    it("parses solid and dashed arrows in order, including reverse and self-messages", () => {
      expect(sequence(messagesSource).messages).toEqual([
        { from: "A", to: "B", label: "request", style: "solid" },
        { from: "B", to: "B", label: "self", style: "dashed" },
        { from: "B", to: "A", label: "", style: "solid" },
      ]);
    });

    it.each(["->", "-->", "<<->>", "<<-->>", "-x", "--x", "-)", "--)"])(
      "rejects unsupported arrow %s",
      (arrow) => {
        expect(() => sequence("sequenceDiagram\nA" + arrow + "B: plain")).toThrow("2行目");
      },
    );

    it("decodes hash and semicolon escapes only in unquoted messages", () => {
      const messages = sequence(labelsSource).messages.map(({ label }) => label);
      expect(messages).toEqual(sequenceLabels);
    });
  });

  describe("source handling and bounds", () => {
    it.each(["flowchart", "graph XX", "Flowchart LR", "gantt"])(
      "rejects unsupported or incomplete header %s on the first row",
      (header) => {
        expect(() => parseDiagram(header + "\nA")).toThrow("1行目");
      },
    );

    it.each(["東京", "-start", ".start", "two words"])(
      "rejects malformed node and participant ID %s",
      (id) => {
        expect(() => flow("flowchart LR\n" + id + " --> A")).toThrow("2行目");
        expect(() => sequence("sequenceDiagram\nparticipant " + id)).toThrow("2行目");
      },
    );

    it("reads a leading BOM, mixed line endings, comments and semicolon separators", () => {
      const source = "\uFEFF%% comment\rgraph TD;\r\n\tA[開始]; B[終わり] %% after\nA --> B\r";
      const result = flow(source);
      expect(result.nodes.map(({ label }) => label)).toEqual(["開始", "終わり"]);
      expect(result.edges).toHaveLength(1);
    });

    it("reports physical row numbers across a leading BOM and mixed line endings", () => {
      expect(() => flow("\uFEFFgraph TB\rA --> B\r\nC -->\n")).toThrow("3行目");
    });

    it("distinguishes blank input from a diagram without drawable items", () => {
      expect(() => parseDiagram("%% only\n")).toThrow("内容が空");
      expect(() => flow("graph LR\n%% no nodes")).toThrow("描画する項目");
    });

    it("allows at most 12,000 UTF-16 code units, counting emoji as two units", () => {
      const prefix = "graph LR\nA[";
      const label = "🌾".repeat(Math.floor((12_000 - prefix.length - 1) / 2));
      const framed = prefix + label + "x".repeat(12_000 - prefix.length - label.length - 1) + "]";
      expect(framed).toHaveLength(12_000);
      expect(flow(framed).nodes[0].label.startsWith("🌾")).toBe(true);
      expect(() => parseDiagram(framed + " ")).toThrow("12,000");
    });

    it("allows at most 200 physical rows, including comments", () => {
      const rows = "graph TB\r\n" + "%% comment\r\n".repeat(198) + "A\r\n";
      expect(flow(rows).nodes).toHaveLength(1);
      expect(() => parseDiagram(rows + "\r\n")).toThrow("200行");
    });

    const ids = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, i) => prefix + String(i));

    it("allows at most 200 distinct flowchart nodes", () => {
      expect(flow("graph LR;" + ids(200, "N").join(";")).nodes).toHaveLength(200);
      expect(() => flow("graph LR;" + ids(201, "N").join(";"))).toThrow("200件");
    });

    it("allows at most 200 sequence participants", () => {
      const parties = (count: number) =>
        "sequenceDiagram;" +
        ids(count, "P")
          .map((id) => "participant " + id)
          .join(";");
      expect(sequence(parties(200)).participants).toHaveLength(200);
      expect(() => sequence(parties(201))).toThrow("200件");
    });

    it("counts group expansion toward the 150-edge limit", () => {
      const group = (right: number) =>
        "flowchart TB\n" + ids(10, "A").join(" & ") + " --> " + ids(right, "B").join(" & ");
      expect(flow(group(15)).edges).toHaveLength(150);
      expect(() => flow(group(16))).toThrow("150件");
    });

    it("allows at most 150 sequence messages", () => {
      const messages = (count: number) => "sequenceDiagram;" + "A->>B: mark;".repeat(count);
      expect(sequence(messages(150)).messages).toHaveLength(150);
      expect(() => sequence(messages(151))).toThrow("150件");
    });

    it("runs without a DOM and returns fresh nodes and edges on every parse", () => {
      vi.stubGlobal("document", undefined);
      const original = flow(flowSource);
      const firstRead = flow(flowSource);
      firstRead.nodes[0].label = "edited";
      firstRead.edges.pop();
      expect(flow(flowSource)).toEqual(original);
    });
  });
});

describe("renderDiagramPng", () => {
  it("renders a wide sequence without stretching unrelated participants for one long message", () => {
    const { boxes, labels } = canvasSurface();
    const participants = Array.from({ length: 72 }, (_, i) => "participant P" + i);
    const caption = "confirm each individual item before dispatch";
    const source = ["sequenceDiagram", ...participants, "P34->>P35: " + caption].join("\n");
    expect(renderDiagramPng(source, palette)).toEqual({ kind: "sequence", png: mockPng });
    expect(boxes).toHaveLength(participants.length);
    expect(labels).toContain("P71");
    expect(labels.filter((part) => !/^P\d+$/u.test(part)).join("")).toBe(caption);
    expect(boxes[35] - boxes[34]).toBeGreaterThan(boxes[2] - boxes[1]);
    expect(boxes[71] - boxes[70]).toBe(boxes[2] - boxes[1]);
  });

  describe("pie charts", () => {
    it.each([
      ["more categories than colors", [1, 2, 3, 4, 5, 6, 7, 8]],
      ["only two positive categories with zeros between", [1, 0, 0, 0, 0, 0, 0, 1]],
    ])("distinguishes touching wedges with %s and matches their legend colors", (_name, values) => {
      const { fills, rectangleFills, frames } = canvasSurface();
      const rows = values.map((value, index) => '"Category ' + (index + 1) + '": ' + value);
      expect(renderDiagramPng(["pie", ...rows].join("\n"), palette).kind).toBe("pie");
      const swatches = rectangleFills.slice(1);
      expect(frames).toHaveLength(values.filter((value) => value === 0).length);
      expect(fills).toEqual(swatches);
      for (const [index, color] of fills.entries())
        expect(color).not.toBe(fills[(index + 1) % fills.length]);
    });

    it("uses an unfilled legend square only for zeros, not for a very small positive share", () => {
      const { fills, rectangleFills, frames, labels } = canvasSurface();
      const source = 'pie\n"未割当": 0\n"少量": 0.01\n"契約済": 200\n"取消": 0';
      expect(renderDiagramPng(source, palette)).toEqual({ kind: "pie", png: mockPng });
      expect(fills).toHaveLength(2);
      expect(rectangleFills.slice(1)).toEqual(fills);
      expect(frames).toHaveLength(2);
      expect(frames[0][0]).toBe(frames[1][0]);
      expect(frames[0][1]).toBeLessThan(frames[1][1]);
      expect(labels).toEqual(["未割当 · 0%", "少量 · <0.01%", "契約済 · >99.99%", "取消 · 0%"]);
    });

    it("gives equally sized visible wedges distinct colors even with empty categories", () => {
      const { fills, rectangleFills, labels } = canvasSurface();
      const values = [1, 0, 0, 0, 0, 0, 0, 1, 1, 1];
      const rows = values.map(
        (value, index) => '"Inventory category ' + (index + 1) + '": ' + value,
      );
      expect(renderDiagramPng(["pie", ...rows].join("\n"), palette).kind).toBe("pie");
      expect(new Set(fills).size).toBe(4);
      expect(fills).toEqual(rectangleFills.slice(1));
      expect(labels.filter((label) => label.endsWith("· 25%"))).toHaveLength(4);
    });
  });

  describe("entity relationship diagrams", () => {
    it("draws entity headers and attribute details into a local PNG", () => {
      const { boxes, labels } = canvasSurface();
      const source = [
        "erDiagram",
        "direction LR",
        'Project["企画"] { uuid id PK }',
        'Note["記録"] { text? body "本文" }',
        "Project ||--o{ Note : owns",
      ].join("\n");
      expect(renderDiagramPng(source, palette)).toEqual({ kind: "er", png: mockPng });
      expect(boxes).toHaveLength(2);
      expect(labels).toEqual(["owns", "企画", "PK uuid id", "記録", "text? body · 本文"]);
    });

    it.each(directions.filter(([direction]) => direction !== "TD"))(
      "draws the optional circle at the authored first end of a %s edge",
      (direction, _mapped, dx, dy) => {
        const { arrowheads, circleCenters, strokes } = canvasSurface();
        renderDiagramPng("erDiagram\ndirection " + direction + "\nA |o..|{ B : has", palette);
        const [relation, one, many] = strokes;
        const [from, to] = relation.points;
        const [circle] = circleCenters;
        expect(relation.dash).not.toEqual([]);
        expect(one.dash).toEqual([]);
        expect(many.dash).toEqual([]);
        expect(circleCenters).toHaveLength(1);
        expect(Math.sign(circle[0] - from[0])).toBe(dx);
        expect(Math.sign(circle[1] - from[1])).toBe(dy);
        expect(Math.hypot(circle[0] - from[0], circle[1] - from[1])).toBeLessThan(
          Math.hypot(circle[0] - to[0], circle[1] - to[1]),
        );
        expect(many.points.length).toBeGreaterThan(one.points.length);
        expect(arrowheads()).toBe(0);
      },
    );
  });

  it("draws aggregation and composition with open and filled diamonds at the authored ends", () => {
    const { fills, strokes } = canvasSurface();
    const source = "classDiagram\ndirection RL\nCatalog o--* Entry : contains";
    expect(renderDiagramPng(source, palette)).toEqual({ kind: "class", png: mockPng });
    expect(strokes.filter(({ points }) => points.length === 4)).toHaveLength(2);
    expect(fills.slice(0, 2)).toEqual([palette.bg, palette.accent]);
  });

  describe("layout and labels", () => {
    it.each(directions)(
      "draws edges along the declared %s direction",
      (declared, _expected, horizontal, vertical) => {
        const source = "graph " + declared + "\nA --> B";
        const { strokes } = canvasSurface();
        renderDiagramPng(source, palette);
        const { points } = strokes[0];
        const [x, y] = points[0];
        const [endX, endY] = points.at(-1)!;
        expect([Math.sign(endX - x), Math.sign(endY - y)]).toEqual([horizontal, vertical]);
      },
    );

    it("draws a sequence branch, its alternative, and active spans without losing an arrow", () => {
      const { arrowheads, labels, boxes } = canvasSurface();
      const source =
        "sequenceDiagram; alt 準備; Reader->>+Store: 要求; else 応答; Store-->>-Reader: 返却; end";
      expect(renderDiagramPng(source, palette)).toEqual({ kind: "sequence", png: mockPng });
      expect(labels).toEqual(expect.arrayContaining(["alt 準備", "else 応答", "要求", "返却"]));
      expect(arrowheads()).toBe(2);
      expect(boxes).toHaveLength(3);
    });

    it("keeps a message arrow and caption visible across an unrelated active participant", () => {
      const { canvas, strokes } = canvasSurface();
      const context = canvas.getContext();
      const order: string[] = [];
      const { roundRect, fillText, stroke } = context;
      context.roundRect = (...args) => {
        if (args[2] < 20) order.push("activation");
        roundRect(...args);
      };
      context.stroke = function () {
        const before = strokes.length;
        stroke.call(this);
        const points = strokes.at(-1)?.points;
        if (strokes.length > before && points?.length === 2 && points[0][1] === points[1][1])
          order.push("arrow");
      };
      context.fillText = (label) => {
        if (label === "spans three actors") order.push("caption");
        fillText(label);
      };
      renderDiagramPng(
        "sequenceDiagram; participant A; participant B; participant C; " +
          "activate B; ".repeat(5) +
          "A->>C: spans three actors; " +
          "deactivate B; ".repeat(5),
        palette,
      );
      expect(order).toEqual([...Array(5).fill("activation"), "arrow", "caption"]);
    });

    it("draws an active interval even with no messages", () => {
      const { boxes } = canvasSurface();
      expect(
        renderDiagramPng("sequenceDiagram; participant A; activate A; deactivate A", palette).kind,
      ).toBe("sequence");
      expect(boxes).toHaveLength(2);
    });

    it("draws sequence ordinals and notes without replacing message text", () => {
      const { arrowheads, labels } = canvasSurface();
      const source = "sequenceDiagram; autonumber; Reader->>Store: 要求; Note over Store: 注釈";
      expect(renderDiagramPng(source, palette)).toEqual({ kind: "sequence", png: mockPng });
      expect(labels).toEqual(expect.arrayContaining(["1", "要求", "注釈"]));
      expect(arrowheads()).toBe(1);
    });

    it("reuses text measurements inside one diagram but draws every label", () => {
      const { labels, measureText } = canvasSurface();
      const source = "sequenceDiagram\nA->>B: repeat\nB->>A: repeat";
      renderDiagramPng(source, palette);
      expect(labels.filter((label) => label === "repeat")).toHaveLength(2);
      expect(measureText.mock.calls.filter(([value]) => value === "repeat")).toHaveLength(1);

      renderDiagramPng(source, palette);
      expect(labels.filter((label) => label === "repeat")).toHaveLength(4);
      expect(measureText.mock.calls.filter(([value]) => value === "repeat")).toHaveLength(2);
    });

    it("keeps drawing labels after the per-diagram text width cache fills", () => {
      const { labels, measureText } = canvasSurface();
      const caption = Array.from({ length: 100 }, (_, i) => "item-" + i).join(" ");
      const source = [
        "sequenceDiagram",
        "A->>B: early",
        "A->>B: " + caption,
        "A->>B: late",
        "A->>B: late",
        "A->>B: early",
      ].join("\n");
      renderDiagramPng(source, palette);
      const measured = measureText.mock.calls.map(([text]) => text);
      expect(new Set(measured).size).toBeGreaterThan(256);
      expect(measured.filter((text) => text === "early")).toHaveLength(1);
      expect(measured.filter((text) => text === "late")).toHaveLength(2);
      expect(labels.filter((text) => text === "late")).toHaveLength(2);
    });

    it("draws actors and participants as the same box in declaration order", () => {
      const { boxes, labels } = canvasSurface();
      expect(renderDiagramPng(participantsSource, palette).kind).toBe("sequence");
      expect(boxes).toHaveLength(3);
      expect(boxes[0]).toBeLessThan(boxes[1]);
      expect(boxes[1]).toBeLessThan(boxes[2]);
      expect(labels.slice(-3)).toEqual(["依頼; チーム", "管理", "Db"]);
    });

    it("draws reverse and self-messages with the expected direction and dash pattern", () => {
      const { strokes, arrowheads } = canvasSurface();
      renderDiagramPng(messagesSource, palette);
      expect(arrowheads()).toBe(3);
      const messages = strokes.slice(2);
      expect(messages.map(({ points, dash }) => [points.length, dash.length > 0])).toEqual([
        [2, false],
        [4, true],
        [2, false],
      ]);
      expect(messages[0].points[0][0]).toBeLessThan(messages[0].points[1][0]);
      expect(messages[2].points[0][0]).toBeGreaterThan(messages[2].points[1][0]);
    });

    it("passes decoded messages and literal wrap and line-break markers to Canvas", () => {
      const { labels } = canvasSurface();
      renderDiagramPng(labelsSource, palette);
      expect(labels).toEqual(expect.arrayContaining(sequenceLabels));
    });

    it("draws distinct database, subroutine, stadium and circle shapes with literal labels", () => {
      const { labels, corners, circles, ellipses, strokes } = canvasSurface();
      const source =
        'flowchart TB\nStore[("/local/records (write)")]\nStep[[検証]]\nStart([開始])\nEnd((完了))\nWait(待機)';
      expect(renderDiagramPng(source, palette).kind).toBe("flow");
      expect(labels).toEqual(["/local/records (write)", "検証", "開始", "完了", "待機"]);
      expect(ellipses.length).toBeGreaterThan(1);
      expect(ellipses.every(([rx, ry]) => rx > ry && ry > 0)).toBe(true);
      expect(circles).toHaveLength(1);
      const [subroutine, stadium, round] = corners;
      expect(stadium).toBeGreaterThan(round);
      expect(round).toBeGreaterThan(subroutine);
      expect(strokes[0].points).toHaveLength(4); // The subroutine's two inner vertical rules.
    });

    it("draws a dotted arrow, a thick line, and a normal arrow without carrying their style over", () => {
      const { strokes, labels, arrowheads } = canvasSurface();
      const source = "flowchart LR\nQueue -.延期.-> Wait ===|保留| Store --> Done";
      renderDiagramPng(source, palette);
      const [dotted, thick, solid] = strokes;
      expect(dotted.dash.length).toBeGreaterThan(0);
      expect(thick.dash).toEqual([]);
      expect(solid.dash).toEqual([]);
      expect(thick.width).toBeGreaterThan(solid.width);
      expect(dotted.width).toBe(solid.width);
      expect(arrowheads()).toBe(2);
      expect(labels).toEqual(expect.arrayContaining(["延期", "保留"]));
    });

    it("returns the flowchart PNG and labels without changing the source or palette", () => {
      const { labels } = canvasSurface();
      expect(renderDiagramPng(flowSource, palette)).toEqual({ kind: "flow", png: mockPng });
      expect(labels).toEqual(["確認", "原文", "B"]);
      expect(flowSource.endsWith("\r\n")).toBe(true);
      expect(palette.selected).toBe("#ffdd8c");
    });

    it("draws named and anonymous subgraph outlines as frames, not substitute nodes", () => {
      const { frames, labels, boxes, arrowheads } = canvasSurface();
      const source =
        "flowchart TB; Before --> Scope; subgraph Scope [処理]; subgraph; Read --> Write; end; end";
      expect(renderDiagramPng(source, palette)).toEqual({ kind: "flow", png: mockPng });
      expect(frames).toHaveLength(2);
      expect(labels).toEqual(expect.arrayContaining(["処理", "Before", "Read", "Write"]));
      expect(labels).not.toContain("Scope");
      expect(boxes).toHaveLength(3);
      expect(arrowheads()).toBe(2);
    });

    it.each([
      ["an unclosed named subgraph", "graph LR\nA --> B\nsubgraph Outer\nA"],
      ["an extra subgraph end", "flowchart LR;subgraph;A;end;end"],
      [
        "an unsupported setting after a subgraph",
        "graph TB\r\n subgraph Scope\r\n A\r\nend\r\nScope@{view: collapsed}",
      ],
      ["a style command", "graph LR\nA\nstyle A fill:red"],
      [
        "a shape configuration after supported rows",
        "flowchart LR\nStart([開始]) -.-> Db[(台帳)]\nDb@{shape: icon}",
      ],
      [
        "an unknown edge after supported rows",
        "flowchart LR\nStart([開始]) ==> Db[(台帳)]\nDb -.-> extra;extra-.-xEnd",
      ],
      ["an incomplete sequence note", "sequenceDiagram\nA->>B: hi\nNote over B,: note"],
      [
        "a link after supported sequence statements",
        "sequenceDiagram\nautonumber\nA->>B: hi\nNote right of B: note\nlink B: Reference",
      ],
      ["an inactive sender termination", "sequenceDiagram\nA->>B: hi\nB-->>-A: reply"],
      ["a sequence loop without its end", "sequenceDiagram\nloop retry\nA->>B: hi"],
      ["a click command", "graph LR\nA --> B\nclick B info"],
      ["state diagram metadata", "stateDiagram-v2\nStart --> Finish\naccTitle: Publishing flow"],
      ["an init directive", '%%{init: {"theme":"base"}}%%\nflowchart LR\nA'],
      ["front matter", "---\ntitle: local example\n---\nflowchart LR\nA"],
      ["an unterminated quoted label", 'graph LR\nA["unterminated]'],
    ])("rejects %s before creating a Canvas", (_name, source) => {
      const { createElement } = canvasSurface();
      expect(() => renderDiagramPng(source, palette)).toThrow();
      expect(createElement).not.toHaveBeenCalled();
    });
  });

  describe("PNG output", () => {
    it("scales a large diagram to the bitmap limits and requests PNG encoding", () => {
      const source =
        "sequenceDiagram;" +
        Array.from({ length: 22 }, (_, i) => "participant P" + i).join(";") +
        ";" +
        "P0->>P21: howdy;".repeat(90);
      const { canvas } = canvasSurface();
      const result = renderDiagramPng(source, palette);
      expect(result).toEqual({ kind: "sequence", png: mockPng });
      expect(canvas.width * canvas.height).toBeGreaterThan(3_900_000);
      expect(canvas.width * canvas.height).toBeLessThanOrEqual(4_000_000);
      expect(Math.max(canvas.width, canvas.height)).toBeLessThanOrEqual(4_096);
      expect(canvas.toDataURL).toHaveBeenCalledWith("image/png");
    });

    it.each([
      ["flow", "graph LR\n" + Array.from({ length: 151 }, (_, i) => "N" + i).join(" --> ")],
      [
        "sequence",
        "sequenceDiagram;" + Array.from({ length: 150 }, (_, i) => "participant P" + i).join(";"),
      ],
    ])("stops before encoding when the %s diagram cannot fit", (_kind, source) => {
      const tooWide = canvasSurface();
      expect(() => renderDiagramPng(source, palette)).toThrow("寸法");
      expect([tooWide.canvas.width, tooWide.canvas.height]).toEqual([1, 1]);
      expect(tooWide.canvas.toDataURL).not.toHaveBeenCalled();
    });

    it.each([
      ["flow", 15, 20],
      ["state", 25, 40],
    ] as const)(
      "distinguishes a long, valid %s heading from a diagram that cannot be rasterized",
      (kind, fittingGroups, oversizedGroups) => {
        const heading =
          "各地域の出荷手順と担当者ごとの確認事項" +
          "第三区画の進捗が確定したら共同倉庫と配送担当に一覧を共有する。".repeat(4);
        const caption = "返品と代替品の確定後に管理者へ通知";
        function source(count: number) {
          const flow = kind === "flow";
          const diagrams = Array.from({ length: count }, (_, i) => [
            flow ? `subgraph Group${i}[${heading}]` : `state "${heading}" as Group${i} {`,
            flow
              ? `Recv${i}[受付] -->|${caption}| Ship${i}[出荷]`
              : `Recv${i} --> Ship${i}: ${caption}`,
            flow ? "end" : "}",
          ]).flat();
          const links = Array.from({ length: count - 1 }, (_, i) =>
            flow
              ? `Group${i} -->|${caption}| Group${i + 1}`
              : `Group${i} --> Group${i + 1}: ${caption}`,
          );
          return [flow ? "flowchart LR" : "stateDiagram-v2", ...diagrams, ...links].join("\n");
        }

        const { canvas, frames, labels } = canvasSurface();
        expect(renderDiagramPng(source(fittingGroups), palette)).toEqual({ kind, png: mockPng });
        expect(frames).toHaveLength(fittingGroups);
        const firstCaption = labels.indexOf(caption);
        expect(labels.slice(0, firstCaption).join("")).toBe(heading.repeat(fittingGroups));
        expect(labels.filter((line) => line === caption)).toHaveLength(2 * fittingGroups - 1);
        expect(Math.max(canvas.width, canvas.height)).toBeLessThanOrEqual(4_096);

        const tooLarge = source(oversizedGroups);
        expect(parseDiagram(tooLarge).kind).toBe(kind);
        const limited = canvasSurface();
        expect(() => renderDiagramPng(tooLarge, palette)).toThrow("図の寸法");
        expect([limited.canvas.width, limited.canvas.height]).toEqual([1, 1]);
        expect(limited.canvas.toDataURL).not.toHaveBeenCalled();

        const comment = tooLarge + "\n%% ";
        const atSourceLimit = comment + "追".repeat(12_000 - comment.length);
        expect(parseDiagram(atSourceLimit).kind).toBe(kind);
        const rejected = canvasSurface();
        expect(() => renderDiagramPng(atSourceLimit + "追", palette)).toThrow("12,000文字");
        expect(rejected.createElement).not.toHaveBeenCalled();
      },
    );

    const input = "graph LR\nA --> B";
    const largestPng = () => pngPrefix + "A".repeat(2 * 1024 ** 2 - pngPrefix.length);

    it("accepts a PNG data URL at the 2,097,152-character limit", () => {
      canvasSurface(largestPng());
      expect(renderDiagramPng(input, palette).png).toHaveLength(2 * 1024 ** 2);
    });

    it("rejects a PNG data URL one character above the limit", () => {
      canvasSurface(largestPng() + "A");
      expect(() => renderDiagramPng(input, palette)).toThrow("図の画像");
    });

    it.each(["data:,", "data:image/svg+xml,example"])(
      "rejects invalid PNG encoder output %s",
      (output) => {
        canvasSurface(output);
        expect(() => renderDiagramPng(input, palette)).toThrow("図の画像");
      },
    );
  });
});
