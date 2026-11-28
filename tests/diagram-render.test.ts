import { expect, it } from "vite-plus/test";
import type { Diagram } from "../src/web/preview/diagram-model";
import { diagramBitmapSize, layoutDiagram } from "../src/web/preview/diagram-render";

const measure = (text: string) => Array.from(text).length * 12;
const nodes = [
  { id: "a", label: "開始", shape: "round" },
  { id: "b", label: "進めますか？", shape: "decision" },
  { id: "c", label: "完了", shape: "box" },
] as const;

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
