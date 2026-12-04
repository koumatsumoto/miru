import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { layoutPie } from "../src/pie-layout.ts";

const measure = (text: string) => Array.from(text).length * 8;

function place(source: string, textWidth = measure) {
  const diagram = parseDiagram(source);
  if (diagram.kind !== "pie") throw new Error("Expected a pie chart");
  return layoutPie(diagram, textWidth);
}

describe("pie chart layout", () => {
  it("starts at the top and orders proportional arcs clockwise without an arc for a zero value", () => {
    const { pie } = place('pie\n"first": 1\n"empty": 0\n"largest": 2\n"last": 1');

    expect(pie.arcs).toEqual([
      { index: 0, startAngle: -Math.PI / 2, sweepAngle: Math.PI / 2 },
      { index: 2, startAngle: 0, sweepAngle: Math.PI },
      { index: 3, startAngle: Math.PI, sweepAngle: Math.PI / 2 },
    ]);
    expect(pie.legend.map(({ index, caption }) => [index, caption.label.lines.join("")])).toEqual([
      [0, "first · 25%"],
      [1, "empty · 0%"],
      [2, "largest · 50%"],
      [3, "last · 25%"],
    ]);
  });

  it("allocates exactly one full circle when only one row is positive", () => {
    const { pie } = place('pie\n"none before": 0\n"whole": 1\n"none after": 0');
    expect(pie.arcs).toEqual([{ index: 1, startAngle: -Math.PI / 2, sweepAngle: Math.PI * 2 }]);
    expect(pie.legend[1].caption.label.lines).toEqual(["whole · 100%"]);
  });

  it("retains an angular sweep and a nonzero legend share even near the safe integer limit", () => {
    const { pie } = place('pie\n"bulk": 90071992547409.90\n"trace": 0.01');
    expect(pie.arcs).toHaveLength(2);
    expect(pie.arcs[1].sweepAngle).toBeGreaterThan(0);
    expect(pie.arcs[1].sweepAngle).toBeLessThan(1e-14);
    expect(pie.legend[0].caption.label.lines).toEqual(["bulk · >99.99%"]);
    expect(pie.legend[1].caption.label.lines).toEqual(["trace · <0.01%"]);
  });

  it.each([
    ["2.03", "197.97", "1.02%", "98.99%"],
    ["0.01", "99.99", "0.01%", "99.99%"],
    ["90062985348155.17", "9007199254.74", ">99.99%", "<0.01%"],
    ["60064508230234.23", "30007484317166.58", "66.68%", "33.32%"],
  ])("rounds the exact share of %s and %s without moving a threshold", (a, b, first, second) => {
    const { pie } = place(`pie\n"A": ${a}\n"B": ${b}`);
    expect(pie.legend.map(({ caption }) => caption.label.lines.join(""))).toEqual([
      "A · " + first,
      "B · " + second,
    ]);
  });

  it("includes exact source amounts only when showData is enabled", () => {
    const slices = '\n"stock": 90071992547409.91\n"empty": 0.00';
    expect(place("pie" + slices).pie.legend[0].caption.label.lines.join("")).toBe("stock · 100%");
    expect(
      place("pie showData" + slices).pie.legend.map(({ caption }) => caption.label.lines.join("")),
    ).toEqual(["stock (90071992547409.91) · 100%", "empty (0) · 0%"]);
  });

  it("wraps long labels and keeps the measured title, chart, swatches and rows apart", () => {
    const text = "東京のオフィス".repeat(13);
    const { width, height, pie } = place("pie title " + text + '\n"' + text + '": 4\n"山口": 1');
    const title = pie.title!;
    expect(title.label.lines.join("")).toBe(text);
    expect(title.label.lines.length).toBeGreaterThan(1);
    expect(title.y + title.label.height / 2).toBeLessThan(pie.center.y - pie.radius);
    expect(pie.legend[0].caption.label.lines.length).toBeGreaterThan(1);
    for (const { swatch, caption } of pie.legend) {
      expect(pie.center.x + pie.radius).toBeLessThan(swatch.x - pie.swatchSize / 2);
      expect(swatch.x + pie.swatchSize / 2).toBeLessThan(caption.x);
      expect(caption.x + caption.label.width).toBeLessThan(width);
      expect(caption.y + caption.label.height / 2).toBeLessThan(height);
    }
    const [first, second] = pie.legend.map(({ caption }) => caption);
    expect(first.y + first.label.height / 2).toBeLessThan(second.y - second.label.height / 2);
  });

  it("keeps the chart beside the beginning of a long legend rather than halfway down it", () => {
    const slices = Array.from({ length: 60 }, (_, index) => '"section ' + index + '": 1');
    const { pie } = place(["pie", ...slices].join("\n"));
    expect(pie.legend[0].swatch.y).toBeLessThan(pie.center.y);
    expect(pie.legend[59].swatch.y).toBeGreaterThan(pie.center.y + pie.radius);
  });

  it.each([NaN, Infinity, -1])("rejects invalid measured width %s", (width) => {
    expect(() => place('pie\n"stock": 1', () => width)).toThrow(/文字幅/u);
  });
});
