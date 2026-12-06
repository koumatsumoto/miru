import { describe, expect, it } from "vite-plus/test";
import { layoutEr } from "../src/er-layout.ts";
import { parseDiagram } from "../src/index.ts";
import { diagramBitmapSize } from "../src/layout.ts";

function layout(rows: string) {
  const diagram = parseDiagram("erDiagram\n" + rows);
  if (diagram.kind !== "er") throw new Error("Expected an entity relationship diagram");
  return layoutEr(diagram, (text) => [...text].length * 8);
}

describe("entity relationship layout", () => {
  it("keeps readable attribute rows within their own card, even when aliases match", () => {
    const result = layout(
      [
        "direction LR",
        'Cart["同名"] {',
        "  uuid id PK",
        '  text? memo UK "補足（参照先は外部ではない）"',
        "}",
        'Product["同名"] { int quantity }',
        "Cart ||--o{ Product : holds",
      ].join("\n"),
    );
    const [cart, product] = result.boxes;
    expect(cart.label.lines).toEqual(["同名"]);
    expect(product.label.lines).toEqual(["同名"]);
    expect(cart.sections?.[0].map((row) => row.lines.join(""))).toEqual([
      "PK uuid id",
      "UK text? memo · 補足（参照先は外部ではない）",
    ]);
    expect(product.sections?.[0].map((row) => row.lines.join(""))).toEqual(["int quantity"]);
    for (const box of result.boxes) {
      expect(box.sections?.[0].every((row) => row.width < box.width)).toBe(true);
      expect(box.y - box.height / 2).toBeGreaterThan(0);
      expect(box.y + box.height / 2).toBeLessThan(result.height);
    }
    expect(cart.x + cart.width / 2).toBeLessThan(product.x - product.width / 2);
  });

  it.each([
    ["LR", 1, 0],
    ["RL", -1, 0],
    ["TB", 0, 1],
    ["BT", 0, -1],
  ])("keeps endpoint meanings and identifying stroke in %s placement", (direction, dx, dy) => {
    const result = layout("direction " + direction + "\nProduct\nCart }o..|| Product : holds");
    const [connection] = result.paths;
    const [start, end] = connection.points;
    expect(result.boxes.map((box) => box.label.lines[0])).toEqual(["Cart", "Product"]);
    expect([Math.sign(end.x - start.x), Math.sign(end.y - start.y)]).toEqual([dx, dy]);
    expect(connection.cardinality).toEqual(["zero-or-many", "one"]);
    expect(connection.dashed).toBe(true);
    expect(connection.arrow).toBeUndefined();
    expect(connection.caption?.label.lines).toEqual(["holds"]);
    expect(layout("Cart ||--|| Product : holds").paths[0].dashed).toBe(false);
  });

  it("routes cycles, parallel links, and a self-relationship without losing roles", () => {
    const result = layout(
      [
        "A ||--o{ B : first",
        "A ||..|{ B : second",
        "B ||--o{ C : third",
        "C }o..o| A : cycle",
        'A |o--|{ A : "an internal dependency with a longer caption"',
      ].join("\n"),
    );
    expect(result.paths.map((path) => path.caption?.label.lines.join(""))).toEqual([
      "first",
      "second",
      "third",
      "cycle",
      "an internal dependency with a longer caption",
    ]);
    expect(result.paths.map((path) => path.points.length)).toEqual([2, 4, 2, 4, 4]);
    const loop = result.paths[4];
    expect(loop.cardinality).toEqual(["zero-or-one", "one-or-many"]);
    const [start, outerStart, outerEnd, end] = loop.points;
    expect(start.x).toBe(end.x);
    expect(start.y).toBeLessThan(end.y);
    expect(outerStart.x).toBe(outerEnd.x);
    expect(outerStart.x).toBeLessThan(start.x);
    const railTracks = [result.paths[1], result.paths[3], loop].map((path) => path.points[1].x);
    expect(new Set(railTracks).size).toBe(3);
    for (const path of result.paths) {
      for (const { x, y } of path.points) {
        expect(x > 0 && x < result.width && y > 0 && y < result.height).toBe(true);
      }
      const card = result.boxes.find(
        (box) =>
          Math.abs(box.x - path.caption!.x) < (box.width + path.caption!.label.width) / 2 &&
          Math.abs(box.y - path.caption!.y) < (box.height + path.caption!.label.height) / 2,
      );
      expect(card).toBeUndefined();
    }
    expect(diagramBitmapSize(result.width, result.height).ratio).toBeGreaterThan(0);
  });

  it("fits a single card with long rows in a bitmap without hiding its header or fields", () => {
    const comment = "項目😀".repeat(30);
    const result = layout('Ledger { string entry "記録 ' + comment + '" }');
    const [box] = result.boxes;
    expect(box.label.lines).toEqual(["Ledger"]);
    expect(box.sections?.[0][0].lines.join("")).toBe("string entry · 記録 " + comment);
    expect(box.height).toBeGreaterThan(100);
    expect(diagramBitmapSize(result.width, result.height).width).toBeGreaterThan(0);
    expect(result.paths).toEqual([]);
  });
});
