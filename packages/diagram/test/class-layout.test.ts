import { describe, expect, it } from "vite-plus/test";
import { layoutClass } from "../src/class-layout.ts";
import { cardHeaderHeight, cardSectionHeight, type Box, type Caption, type Layout, type Point } from "../src/geometry.ts";
import { parseDiagram } from "../src/index.ts";
import { diagramBitmapSize } from "../src/layout.ts";

function layout(rows: string) {
  const diagram = parseDiagram("classDiagram\n" + rows);
  if (diagram.kind !== "class") throw new Error("Expected a class diagram");
  return layoutClass(diagram, (text) => [...text].length * 8);
}

const contents = (caption: Caption | undefined) => caption?.label.lines.join("");

function touches(point: Point, box: Box) {
  const x = Math.abs(point.x - box.x) - box.width / 2;
  const y = Math.abs(point.y - box.y) - box.height / 2;
  return (x <= 0 && y === 0) || (x === 0 && y <= 0);
}

type Rect = Point & { width: number; height: number };
function overlaps(a: Rect, b: Rect) {
  return (
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 &&
    Math.abs(a.y - b.y) < (a.height + b.height) / 2
  );
}

function expectReadableCaptions(result: Layout) {
  const rects: Rect[] = [];
  for (const path of result.paths)
    for (const effect of [path.caption, ...(path.endpointCaptions ?? [])]) {
      if (!effect) continue;
      const { x, y, label } = effect;
      const rect = { x, y, width: label.width + 8, height: label.height };
      expect(x - rect.width / 2 > 0 && x + rect.width / 2 < result.width).toBe(true);
      expect(y - rect.height / 2 > 0 && y + rect.height / 2 < result.height).toBe(true);
      expect(result.boxes.some((box) => overlaps(rect, box))).toBe(false);
      expect(rects.some((other) => overlaps(rect, other))).toBe(false);
      rects.push(rect);
    }
}

describe("class diagram layout", () => {
  it("preserves the title, field, and operation regions with independently wrapped members", () => {
    const field = "+識別子_" + "非常に長い項目😀".repeat(20);
    const result = layout(
      [
        'class Batch["収集"] {',
        field,
        "~resume() Output",
        "}",
        "class Empty {}",
      ].join("\n"),
    );
    const [batch, empty] = result.boxes;
    expect(batch.label.lines).toEqual(["収集"]);
    expect(batch.sections?.map((section) => section.map((row) => row.lines.join("")))).toEqual([
      [field],
      ["~resume() Output"],
    ]);
    expect(batch.sections?.[0][0].lines.length).toBeGreaterThan(1);
    expect(batch.height).toBe(
      cardHeaderHeight(batch.label) +
        cardSectionHeight(batch.sections![0]) +
        cardSectionHeight(batch.sections![1]),
    );
    expect(empty.sections).toEqual([[], []]);
    expect(empty.height).toBeGreaterThan(cardHeaderHeight(empty.label));
    expectReadableCaptions(result);
  });

  it("keeps markers and multiplicities at the authored endpoints in every direction", () => {
    for (const [direction, sign] of [
      ["LR", [1, 0]],
      ["RL", [-1, 0]],
      ["TB", [0, 1]],
      ["BT", [0, -1]],
    ] as const) {
      const result = layout(
        "direction " + direction + '\nclass Output\nInput "first" <|..* "last" Output : transforms',
      );
      const [path] = result.paths;
      const [start, end] = path.points;
      expect(result.boxes.map((box) => box.label.lines[0])).toEqual(["Input", "Output"]);
      expect(touches(start, result.boxes[0]) && touches(end, result.boxes[1])).toBe(true);
      expect([Math.sign(end.x - start.x), Math.sign(end.y - start.y)]).toEqual(sign);
      expect(path.markers).toEqual(["triangle", "composition"]);
      expect(path.dashed).toBe(true);
      expect(path.endpointCaptions?.map(contents)).toEqual(["first", "last"]);
      expect(contents(path.caption)).toBe("transforms");
      expectReadableCaptions(result);
    }
  });

  it("reserves independent space for both long multiplicities and the relationship caption", () => {
    const left = "source multiplicity ".repeat(5).trim();
    const right = "target multiplicity ".repeat(5).trim();
    for (const direction of ["LR", "RL", "TB", "BT"]) {
      const result = layout(
        "direction " + direction + '\nCart "' + left + '" o--* "' + right + '" Item : contains',
      );
      const [path] = result.paths;
      expect(path.endpointCaptions?.map(contents)).toEqual([left, right]);
      expect(contents(path.caption)).toBe("contains");
      expectReadableCaptions(result);
      expect(diagramBitmapSize(result.width, result.height).ratio).toBeGreaterThan(0);
    }
  });

  it("routes parallel links, cycles, long links, and self-links without losing either endpoint", () => {
    for (const direction of ["LR", "TB"]) {
      const result = layout(
        [
          "direction " + direction,
          'A "point one" --o "point two" B : first',
          'A "point three" <..> "point four" B : other',
          "B --|> C : second",
          'A "point five" *-- "point six" C : skips a card',
          'C "upstream" ..> A : cycle',
          'A "start" --* "finish" A : self relation',
        ].join("\n"),
      );
      expect(result.paths.map((path) => contents(path.caption))).toEqual([
        "first",
        "other",
        "second",
        "skips a card",
        "cycle",
        "self relation",
      ]);
      expect(result.paths.map((path) => path.points.length)).toEqual([2, 4, 2, 4, 4, 4]);
      expect(result.paths[1].markers).toEqual(["arrow", "arrow"]);
      expect(result.paths[3].endpointCaptions?.map(contents)).toEqual(["point five", "point six"]);
      const loop = result.paths[5];
      expect(loop.markers).toEqual([undefined, "composition"]);
      expect(loop.endpointCaptions?.map(contents)).toEqual(["start", "finish"]);
      const [entry, out, back, exit] = loop.points;
      expect(touches(entry, result.boxes[0]) && touches(exit, result.boxes[0])).toBe(true);
      expect(entry).not.toEqual(exit);
      expect(out).not.toEqual(back);
      for (const { points } of result.paths)
        for (const { x, y } of points)
          expect(x > 0 && x < result.width && y > 0 && y < result.height).toBe(true);
      expectReadableCaptions(result);
      expect(diagramBitmapSize(result.width, result.height).ratio).toBeGreaterThan(0);
    }
  });
});
