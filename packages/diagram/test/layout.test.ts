import { expect, it } from "vite-plus/test";
import { wrapLabel } from "../src/geometry.ts";
import { parseDiagram, type Diagram } from "../src/index.ts";
import { diagramBitmapSize, layoutDiagram } from "../src/layout.ts";

const measure = (text: string) => Array.from(text).length * 12;
const nodes = [
  { id: "a", label: "開始", shape: "round" },
  { id: "b", label: "進めますか？", shape: "decision" },
  { id: "c", label: "完了", shape: "box" },
] as const;

it("keeps fitting label rows intact and measures each once", () => {
  const lines = ["倉庫の確認", "", "East 👩‍💻"] as const;
  const measured: string[] = [];
  const label = wrapLabel(
    lines.join("\r\n"),
    (text) => {
      measured.push(text);
      return measure(text);
    },
    200,
  );
  expect(label).toEqual({ lines, width: measure(lines[2]), height: 60 });
  expect(measured).toEqual(lines);
});

it("wraps oversized label rows without splitting a grapheme cluster", () => {
  const emoji = "👩‍💻";
  expect(wrapLabel("AB" + emoji + "C", measure, 36)).toEqual({
    lines: ["AB", emoji, "C"],
    width: 36,
    height: 60,
  });
});

it.each(["LR", "RL", "TB", "BT"] as const)("orders and branches a %s diagram", (direction) => {
  const diagram = {
    kind: "flow",
    direction,
    nodes: [...nodes],
    edges: [
      { from: "a", to: "b", label: "はい", style: "arrow" },
      { from: "a", to: "c", label: "保留", style: "line" },
    ],
  } satisfies Diagram;
  const layout = layoutDiagram(diagram, measure);
  const [a, b, c] = layout.boxes;
  const horizontal = direction === "LR" || direction === "RL";
  const primary = horizontal ? "x" : "y";
  const cross = horizontal ? "y" : "x";
  const sign = direction === "LR" || direction === "TB" ? 1 : -1;
  expect((b[primary] - a[primary]) * sign).toBeGreaterThan(0);
  expect(b[primary]).toBe(c[primary]);
  expect(b[cross]).toBeLessThan(c[cross]);
  expect(layout.paths.map((path) => path.arrow)).toEqual([true, false]);
  const first = layout.paths[0];
  expect(first.caption?.label.lines).toEqual(["はい"]);
  const caption = first.caption!;
  const pathY = horizontal ? first.points.at(-1)!.y : first.points[1].y;
  expect(caption.y + caption.label.height / 2).toBeLessThan(pathY);
  if (horizontal)
    expect((caption.x - first.points[2].x) * sign - caption.label.width / 2).toBeGreaterThan(4);
});

it("routes feedback, self and skipped layers outside boxes without losing an edge", () => {
  const diagram = {
    kind: "flow",
    direction: "LR",
    nodes: [...nodes],
    edges: [
      { from: "a", to: "b", label: "", style: "arrow" },
      { from: "b", to: "c", label: "", style: "arrow" },
      { from: "a", to: "c", label: "直接", style: "arrow" },
      { from: "c", to: "a", label: "再試行", style: "arrow" },
      { from: "a", to: "a", label: "確認", style: "arrow" },
    ],
  } satisfies Diagram;
  const layout = layoutDiagram(diagram, measure);
  expect(layout).toEqual(layoutDiagram(diagram, measure));
  const boxTop = Math.min(...layout.boxes.map((box) => box.y - box.height / 2));
  const rails = layout.paths.slice(2).map((path) => Math.min(...path.points.map((p) => p.y)));
  expect(new Set(rails).size).toBe(3);
  expect(rails.every((rail) => rail < boxTop)).toBe(true);
  for (const path of layout.paths) {
    expect(path.arrow).toBe(true);
    expect(path.points.length).toBeGreaterThan(1);
    for (const { x, y } of path.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(layout.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(layout.height);
    }
  }
});

it.each(["LR", "RL", "TB", "BT"] as const)(
  "keeps parallel, fan and loop captions legible inside the %s image",
  (direction) => {
    const diagram = {
      kind: "flow",
      direction,
      nodes: [...nodes],
      edges: [
        { from: "a", to: "b", label: "処理結果の反映をもう一度確認する", style: "arrow" },
        { from: "a", to: "b", label: "同じ接続の別の確認方法", style: "line" },
        { from: "a", to: "c", label: "先に関連情報を取り直す", style: "arrow" },
        { from: "c", to: "b", label: "確認済みならそのまま進める", style: "arrow" },
        { from: "b", to: "a", label: "作業前の状態に戻す", style: "arrow" },
        { from: "b", to: "b", label: "この結果を再計算してから確かめる", style: "arrow" },
      ],
    } satisfies Diagram;
    const layout = layoutDiagram(diagram, measure);
    const captions = layout.paths.map(({ caption }) => caption!);
    expect(layout).toEqual(layoutDiagram(diagram, measure));
    expect(captions.map(({ label }) => label.lines.join(""))).toEqual(
      diagram.edges.map(({ label }) => label),
    );
    expect(layout.paths[0].points).not.toEqual(layout.paths[1].points);
    const rect = (x: number, y: number, w: number, h: number) => [
      x - w / 2,
      y - h / 2,
      x + w / 2,
      y + h / 2,
    ];
    const ink = captions.map(({ x, y, label }) => rect(x, y, label.width + 8, label.height));
    const boxInk = layout.boxes.map(({ x, y, width, height }) => rect(x, y, width, height));
    const strokes = layout.paths.flatMap(({ points }) =>
      points.slice(1).map((to, i) => {
        const from = points[i];
        return rect(
          (from.x + to.x) / 2,
          (from.y + to.y) / 2,
          Math.abs(from.x - to.x) + 2,
          Math.abs(from.y - to.y) + 2,
        );
      }),
    );
    ink.forEach(([left, top, right, bottom], i) => {
      expect(left).toBeGreaterThan(0);
      expect(top).toBeGreaterThan(0);
      expect(right).toBeLessThan(layout.width);
      expect(bottom).toBeLessThan(layout.height);
      for (const [l, t, r, b] of [...boxInk, ...strokes, ...ink.slice(0, i)])
        expect(right <= l || r <= left || bottom <= t || b <= top).toBe(true);
    });
  },
);

it.each(["LR", "RL", "TB", "BT"] as const)(
  "keeps both labels when two edges share only two endpoints (%s)",
  (direction) => {
    const layout = layoutDiagram(
      {
        kind: "flow",
        direction,
        nodes: [nodes[0], nodes[1]],
        edges: [
          { from: nodes[0].id, to: nodes[1].id, label: "優先経路", style: "arrow" },
          { from: nodes[0].id, to: nodes[1].id, label: "予備の経路", style: "line" },
        ],
      },
      measure,
    );
    const [first, second] = layout.paths.map((route) => route.caption!);
    expect([first.label.lines.join(""), second.label.lines.join("")]).toEqual([
      "優先経路",
      "予備の経路",
    ]);
    expect([first.x, first.y]).not.toEqual([second.x, second.y]);
  },
);

it("places long captions on a three-way vertical split", () => {
  const layout = layoutDiagram(
    {
      kind: "flow",
      direction: "TB",
      nodes: [...nodes, { id: "d", label: "別の方法", shape: "box" }],
      edges: [
        { from: "a", to: "b", label: "処理結果を先にもう一度確認する", style: "arrow" },
        { from: "a", to: "c", label: "次の処理のための準備を始める", style: "arrow" },
        { from: "a", to: "d", label: "作業を中断して供給状況を確認する", style: "arrow" },
      ],
    },
    (text) => Array.from(text).length * 14,
  );
  expect(layout.paths.filter(({ caption }) => caption)).toHaveLength(3);
});

it.each(["TB", "BT"] as const)(
  "keeps the captions of a shared %s destination and its sibling",
  (direction) => {
    const labels = [
      "OK",
      "Review pending requirements and final approval",
      "在庫と配送予定を確認して出荷手配へ進む",
    ];
    const diagram = parseDiagram(
      [
        "flowchart " + direction,
        `A -->|${labels[0]}| B`,
        `E -->|${labels[1]}| B`,
        `E -->|${labels[2]}| C`,
      ].join("\n"),
    );
    const layout = layoutDiagram(diagram, measure);
    expect(layout.paths.map(({ caption }) => caption?.label.lines.join(""))).toEqual(labels);
    expect(() => diagramBitmapSize(layout.width, layout.height)).not.toThrow();
  },
);

it.each(["LR", "RL", "TB", "BT"] as const)(
  "makes room for the middle refund branch and short parallel labels in %s",
  (direction) => {
    for (const rows of [
      [
        "A{返金のご依頼} -->|商品と領収書を準備して窓口へ| B[来店可能]",
        "A -->|注文番号を添えてメールで連絡| C[オンライン購入]",
        "A -->|発送済みなら到着までお待ちください| D[配送中]",
      ],
      ["A[注文] -->|OK| B[発送]", "A -->|NG| B"],
    ]) {
      const diagram = parseDiagram(["flowchart " + direction, ...rows].join("\n"));
      const layout = layoutDiagram(diagram, (text) =>
        Array.from(text, (char) => (/^[A-Z]$/u.test(char) ? 9 : 14)).reduce((a, b) => a + b, 0),
      );
      expect(layout.paths.map(({ caption }) => caption?.label.lines.join(""))).toEqual(
        rows.map((row) => /\|([^|]+)\|/u.exec(row)?.[1]),
      );
    }
  },
);

it("includes both ends of a long caption on an isolated self loop", () => {
  const label = "処理結果の反映をもう一度確認する";
  const layout = layoutDiagram(
    {
      kind: "flow",
      direction: "LR",
      nodes: [nodes[0]],
      edges: [{ from: "a", to: "a", label, style: "arrow" }],
    },
    measure,
  );
  const { x, y, label: caption } = layout.paths[0].caption!;
  expect(caption.lines.join("")).toBe(label);
  expect(x - caption.width / 2 - 4).toBeGreaterThan(0);
  expect(x + caption.width / 2 + 4).toBeLessThan(layout.width);
  expect(y - caption.height / 2).toBeGreaterThan(0);
  expect(y + caption.height / 2).toBeLessThan(layout.height);
});

it("keeps both sequence directions and self messages in source order", () => {
  const label = "確認用の長い日本語ラベル👩‍💻".repeat(4);
  const layout = layoutDiagram(
    {
      kind: "sequence",
      participants: [
        { id: "client", label: "利用者" },
        { id: "app", label: "アプリ" },
      ],
      messages: [
        { from: "client", to: "app", label, style: "solid" },
        { from: "app", to: "app", label: "処理", style: "solid" },
        { from: "app", to: "client", label: "応答", style: "dashed" },
      ],
    },
    measure,
  );
  const [client, app] = layout.boxes;
  const [life1, life2, call, self, response] = layout.paths;
  expect([life1, life2].every((line) => line.dashed && line.muted)).toBe(true);
  expect(call.caption?.label.lines.length).toBeGreaterThan(1);
  expect(call.caption?.label.lines.join("")).toBe(label);
  expect(call.points.map(({ x }) => x)).toEqual([client.x, app.x]);
  expect(response.points.map(({ x }) => x)).toEqual([app.x, client.x]);
  expect(response.dashed).toBe(true);
  expect(self.points[0].x).toBe(app.x);
  expect(self.points.at(-1)?.x).toBe(app.x);
  expect(self.points[1].x).toBeGreaterThan(app.x);
  expect([call, self, response].map((path) => path.points[0].y)).toEqual(
    [call, self, response].map((path) => path.points[0].y).sort((a, b) => a - b),
  );
});

it("limits bitmap dimensions and area before rendering and rejects illegible sizes", () => {
  expect(diagramBitmapSize(150, 100)).toEqual({ width: 300, height: 200, ratio: 2 });
  for (const [width, height] of [
    [4096, 3800],
    [5000, 120],
    [120, 5000],
    [2000, 2000],
  ]) {
    const size = diagramBitmapSize(width, height);
    expect(size.width).toBeLessThanOrEqual(4096);
    expect(size.height).toBeLessThanOrEqual(4096);
    expect(size.width * size.height).toBeLessThanOrEqual(4_000_000);
  }
  expect(() => diagramBitmapSize(16385, 10)).toThrow();
  expect(() => diagramBitmapSize(Number.NaN, 100)).toThrow();
  expect(() => diagramBitmapSize(0, 100)).toThrow();
});

it.each(["stateDiagram-v2", "flowchart TB", "flowchart BT", "flowchart LR", "flowchart RL"])(
  "keeps independent sibling retry loops visibly disconnected in %s",
  (header) => {
    const state = header === "stateDiagram-v2";
    const body = state
      ? "state Group {\nstate First\nstate Second\nSecond --> Second: retry\nFirst --> First: retry\n}"
      : "subgraph Group\nFirst; Second; Second -->|retry| Second; First -->|retry| First\nend";
    const { boxes, paths, frames } = layoutDiagram(parseDiagram(header + "\n" + body), measure);
    const cross = /LR|RL/u.test(header) ? "y" : "x";
    const [second, first] = paths;
    expect(frames).toHaveLength(1);
    expect(boxes.map(({ label }) => label.lines)).toEqual([["First"], ["Second"]]);
    expect(paths.map(({ caption }) => caption?.label.lines)).toEqual([["retry"], ["retry"]]);
    expect(Math.max(...first.points.map((point) => point[cross]))).toBeLessThan(
      Math.min(...second.points.map((point) => point[cross])),
    );
  },
);
