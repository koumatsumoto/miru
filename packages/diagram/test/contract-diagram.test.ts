import { afterEach, expect, it, vi } from "vite-plus/test";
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
// The real PNG decoding, source fallback, and document limit live in tests/browser.py.
function canvasSurface(output = mockPng) {
  let dash: number[] = [];
  let points: Array<[number, number]> = [];
  const strokes: Array<{ dash: number[]; points: Array<[number, number]> }> = [];
  const labels: string[] = [];
  const boxes: number[] = [];
  let arrowheads = 0;
  const addPoint = (x: number, y: number) => points.push([x, y]);
  const ctx = {
    measureText: (text: string) => ({ width: [...text].length * 8 }),
    scale: () => {},
    fillRect: () => {},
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
    stroke: () => {
      if (points.length) strokes.push({ dash, points });
    },
    fill: () => {},
    roundRect: (x: number, _y: number, width: number) => boxes.push(x + width / 2),
    fillText: (label: string) => labels.push(label),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toDataURL: vi.fn(() => output),
  };
  const createElement = vi.fn(() => canvas);
  vi.stubGlobal("document", { createElement });
  return { canvas, createElement, strokes, labels, boxes, arrowheads: () => arrowheads };
}

afterEach(() => vi.unstubAllGlobals());

it("G01 accepts the two diagram headers and the five declared direction spellings", () => {
  const directions = [
    ["LR", "LR", 1, 0],
    ["RL", "RL", -1, 0],
    ["TB", "TB", 0, 1],
    ["TD", "TB", 0, 1],
    ["BT", "BT", 0, -1],
  ] as const;
  for (const header of ["flowchart", "graph"]) {
    for (const [declared, expected, horizontal, vertical] of directions) {
      const source = header + " " + declared + "\nA --> B";
      expect(flow(source).direction).toBe(expected);
      if (header === "graph") {
        const { strokes } = canvasSurface();
        renderDiagramPng(source, palette);
        const { points } = strokes[0];
        const [x, y] = points[0];
        const [endX, endY] = points.at(-1)!;
        expect([Math.sign(endX - x), Math.sign(endY - y)]).toEqual([horizontal, vertical]);
      }
    }
  }
  expect(sequence("sequenceDiagram\nparticipant Reader").messages).toEqual([]);
  for (const header of ["flowchart", "graph XX", "Flowchart LR", "classDiagram"]) {
    expect(() => parseDiagram(header + "\nA")).toThrow("1行目");
  }
});

it("G02 keeps first occurrence order but replaces a repeated explicit node definition", () => {
  const result = flow(
    "graph RL\n2 --> api_v1.dev-east\napi_v1.dev-east[旧]\n2 --> _ok\napi_v1.dev-east(新)",
  );
  expect(result.nodes).toEqual([
    { id: "2", label: "2", shape: "box" },
    { id: "api_v1.dev-east", label: "新", shape: "round" },
    { id: "_ok", label: "_ok", shape: "box" },
  ]);
  for (const id of ["東京", "-start", ".start", "two words"]) {
    expect(() => flow("flowchart LR\n" + id + " --> A")).toThrow("2行目");
    expect(() => sequence("sequenceDiagram\nparticipant " + id)).toThrow("2行目");
  }
});

it("G03 uses only box, round and decision shapes and refuses ambiguous advanced shapes", () => {
  expect(flow('flowchart LR\nA["[箱]"] --> B("-待機-") --> C{判断}; D(-3)').nodes).toMatchObject([
    { id: "A", shape: "box", label: "[箱]" },
    { id: "B", shape: "round", label: "-待機-" },
    { id: "C", shape: "decision", label: "判断" },
    { id: "D", shape: "round", label: "-3" },
  ]);
  for (const body of ["D(-待機-)", "D[|kind:value|text]", "D((円))", "D{{六角}}"]) {
    expect(() => flow("flowchart TB\n" + body)).toThrow("2行目");
  }
});

it("G04 distinguishes arrows and open lines while keeping either form of edge label", () => {
  const result = flow('flowchart LR\nA-->|go|B ---|"左|右"| C -- keep --> D -- wait --- onCall');
  expect(result.edges.map(({ from, to, label, style }) => [from, to, label, style])).toEqual([
    ["A", "B", "go", "arrow"],
    ["B", "C", "左|右", "line"],
    ["C", "D", "keep", "arrow"],
    ["D", "onCall", "wait", "line"],
  ]);
  for (const body of [
    "A---oB",
    "A---xB",
    "A -.-> B",
    "A ----> B",
    "A -- one -->|two| B",
    'A -- "" -->|two| B',
    'A -- "" ---|two| B',
  ]) {
    expect(() => flow("flowchart LR\n" + body)).toThrow("2行目");
  }
  expect(flow('flowchart LR\nA -- "" --> B').edges[0]?.label).toBe("");
});

it("G05 expands grouped chains and keeps explicit parallel edges without duplicating a group ID", () => {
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

it("G06 keeps declaration order and aliases, with actors and participants drawn as the same box", () => {
  const source =
    'sequenceDiagram\nactor person as "依頼; チーム"\nparticipant Api\nApi->>Db: read\nparticipant person\nparticipant Api as 管理\nDb-->>person: yes';
  expect(sequence(source).participants).toEqual([
    { id: "person", label: "依頼; チーム" },
    { id: "Api", label: "管理" },
    { id: "Db", label: "Db" },
  ]);
  const { boxes, labels } = canvasSurface();
  expect(renderDiagramPng(source, palette).kind).toBe("sequence");
  expect(boxes).toHaveLength(3);
  expect(boxes[0]).toBeLessThan(boxes[1]);
  expect(boxes[1]).toBeLessThan(boxes[2]);
  expect(labels.slice(-3)).toEqual(["依頼; チーム", "管理", "Db"]);
});

it("G07 preserves message order, reverse flow, self-messages and the two supported arrow styles", () => {
  const source = "sequenceDiagram; A->>B: request; B-->>B: self; B->>A:";
  expect(sequence(source).messages).toEqual([
    { from: "A", to: "B", label: "request", style: "solid" },
    { from: "B", to: "B", label: "self", style: "dashed" },
    { from: "B", to: "A", label: "", style: "solid" },
  ]);
  const { strokes, arrowheads } = canvasSurface();
  renderDiagramPng(source, palette);
  expect(arrowheads()).toBe(3);
  const messages = strokes.slice(2);
  expect(messages.map(({ points, dash }) => [points.length, dash.length > 0])).toEqual([
    [2, false],
    [4, true],
    [2, false],
  ]);
  expect(messages[0].points[0][0]).toBeLessThan(messages[0].points[1][0]);
  expect(messages[2].points[0][0]).toBeGreaterThan(messages[2].points[1][0]);
  for (const arrow of ["->", "-->", "<<->>", "<<-->>", "-x", "--x", "-)", "--)"]) {
    expect(() => sequence("sequenceDiagram\nA" + arrow + "B: plain")).toThrow("2行目");
  }
});

it("G08 reads plain labels, only two numeric escapes in plain messages, and no HTML behavior", () => {
  const source =
    "sequenceDiagram\nA->>B: 項目#35;1#59;確認; " +
    'B-->>A: "#59; \\"見出し\\" \\\\ tail"\nA->>A: wrap: first<br/>last';
  const messages = sequence(source).messages.map(({ label }) => label);
  expect(messages).toEqual(["項目#1;確認", '#59; "見出し" \\ tail', "wrap: first<br/>last"]);
  const { labels } = canvasSurface();
  renderDiagramPng(source, palette);
  expect(labels).toEqual(expect.arrayContaining(messages));
});

it("G09 recognizes physical rows, a leading BOM, comments and semicolon statement separators", () => {
  const source = "\uFEFF%% comment\rgraph TD;\r\n\tA[開始]; B[終わり] %% after\nA --> B\r";
  const result = flow(source);
  expect(result.nodes.map(({ label }) => label)).toEqual(["開始", "終わり"]);
  expect(result.edges).toHaveLength(1);
  expect(() => flow("\uFEFFgraph TB\rA --> B\r\nC -->\n")).toThrow("3行目");
  expect(() => parseDiagram("%% only\n")).toThrow("内容が空");
  expect(() => flow("graph LR\n%% no nodes")).toThrow("描画する項目");
});

it("G10 rejects unsupported commands and malformed diagrams before any browser drawing", () => {
  const unsupported = [
    "graph LR\nA --> B\nsubgraph Outer\nA\nend",
    "flowchart LR;subgraph;A;end",
    "graph TB\r\n subgraph %% unnamed\r\n A\r\nend",
    "graph LR\nA\nstyle A fill:red",
    "sequenceDiagram\nA->>B: hi\nNote right of B: note",
    "sequenceDiagram\nA->>+B: hi",
    "sequenceDiagram\nloop retry\nA->>B: hi\nend",
    "graph LR\nA --> B\nclick B info",
    '%%{init: {"theme":"base"}}%%\nflowchart LR\nA',
    "---\ntitle: local example\n---\nflowchart LR\nA",
    'graph LR\nA["unterminated]',
  ];
  const { createElement } = canvasSurface();
  for (const source of unsupported) {
    expect(() => renderDiagramPng(source, palette)).toThrow();
  }
  expect(createElement).not.toHaveBeenCalled();
  // The bare command is reserved, not the ID when used as a node with an edge or label.
  const plain = flow("graph LR; subgraph[表示名] --> end; A --> subgraph");
  expect(plain.nodes.map(({ id }) => id)).toEqual(["subgraph", "end", "A"]);
  expect(plain.edges.map(({ from, to }) => [from, to])).toEqual([
    ["subgraph", "end"],
    ["A", "subgraph"],
  ]);
});

it("G11 accepts exactly up to 12,000 UTF-16 units and 200 physical rows", () => {
  const prefix = "graph LR\nA[";
  const label = "🌾".repeat(Math.floor((12_000 - prefix.length - 1) / 2));
  const framed = prefix + label + "x".repeat(12_000 - prefix.length - label.length - 1) + "]";
  expect(framed).toHaveLength(12_000);
  expect(flow(framed).nodes[0].label.startsWith("🌾")).toBe(true);
  expect(() => parseDiagram(framed + " ")).toThrow("12,000");
  const rows = "graph TB\r\n" + "%% comment\r\n".repeat(198) + "A\r\n";
  expect(flow(rows).nodes).toHaveLength(1);
  expect(() => parseDiagram(rows + "\r\n")).toThrow("200行");
});

it("G12 limits distinct items and fully expanded edges and messages", () => {
  const ids = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, i) => prefix + String(i));
  expect(flow("graph LR;" + ids(200, "N").join(";")).nodes).toHaveLength(200);
  expect(() => flow("graph LR;" + ids(201, "N").join(";"))).toThrow("200件");
  const parties = (count: number) =>
    "sequenceDiagram;" +
    ids(count, "P")
      .map((id) => "participant " + id)
      .join(";");
  expect(sequence(parties(200)).participants).toHaveLength(200);
  expect(() => sequence(parties(201))).toThrow("200件");
  const group = (right: number) =>
    "flowchart TB\n" + ids(10, "A").join(" & ") + " --> " + ids(right, "B").join(" & ");
  expect(flow(group(15)).edges).toHaveLength(150);
  expect(() => flow(group(16))).toThrow("150件");
  const messages = (count: number) => "sequenceDiagram;" + "A->>B: mark;".repeat(count);
  expect(sequence(messages(150)).messages).toHaveLength(150);
  expect(() => sequence(messages(151))).toThrow("150件");
});

it("G13 parses without a DOM and isolates parsed results and caller inputs", () => {
  vi.stubGlobal("document", undefined);
  const source = 'graph LR\r\nA["原文"] -->|確認| B\r\n';
  const original = flow(source);
  const firstRead = flow(source);
  firstRead.nodes[0].label = "edited";
  firstRead.edges.pop();
  expect(flow(source)).toEqual(original);
  const { labels } = canvasSurface();
  expect(renderDiagramPng(source, palette)).toEqual({ kind: "flow", png: mockPng });
  expect(labels).toEqual(["確認", "原文", "B"]);
  expect(source.endsWith("\r\n")).toBe(true);
  expect(palette.selected).toBe("#ffdd8c");
});

it("G14 scales before allocating the bitmap and rejects unsupported or oversized image output", () => {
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
  const longFlow = "graph LR\n" + Array.from({ length: 151 }, (_, i) => "N" + i).join(" --> ");
  const tooWide = canvasSurface();
  expect(() => renderDiagramPng(longFlow, palette)).toThrow("寸法");
  expect([tooWide.canvas.width, tooWide.canvas.height]).toEqual([1, 1]);
  expect(tooWide.canvas.toDataURL).not.toHaveBeenCalled();
  const input = "graph LR\nA --> B";
  const maxOutput = pngPrefix + "A".repeat(2 * 1024 ** 2 - pngPrefix.length);
  canvasSurface(maxOutput);
  expect(renderDiagramPng(input, palette).png).toHaveLength(2 * 1024 ** 2);
  for (const output of [maxOutput + "A", "data:,", "data:image/svg+xml,example"]) {
    canvasSurface(output);
    expect(() => renderDiagramPng(input, palette)).toThrow("図の画像");
  }
});
