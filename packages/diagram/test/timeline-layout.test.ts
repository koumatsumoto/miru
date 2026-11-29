import { expect, it } from "vite-plus/test";
import type { Box, Layout, Point } from "../src/geometry.ts";
import { layoutTimeline } from "../src/timeline-layout.ts";
import { parseTimeline, type Timeline } from "../src/timeline.ts";

const measure = (text: string) => Array.from(text).length * 10;

function layout(body: string, direction: Timeline["direction"]) {
  const timeline = parseTimeline(
    direction,
    body.split("\n").map((text, index) => ({ text, number: index + 2 })),
  );
  return layoutTimeline(timeline, measure);
}

const visibleText = (box: Box) => box.label.lines.join("");
const byText = (layout: Layout, text: string) => {
  const match = layout.boxes.find((box) => visibleText(box) === text);
  if (!match) throw new Error("Missing label: " + text);
  return match;
};

function contains(outer: { x: number; y: number; width: number; height: number }, box: Box) {
  return (
    box.x - box.width / 2 >= outer.x - outer.width / 2 &&
    box.x + box.width / 2 <= outer.x + outer.width / 2 &&
    box.y - box.height / 2 >= outer.y - outer.height / 2 &&
    box.y + box.height / 2 <= outer.y + outer.height / 2
  );
}

it("places periods left to right as written, with events descending in their period's column", () => {
  const body =
    "title 展望\nsection 準備\n2028年 : 設計\n : 試験\n2021年 : 配備\nsection 運用\n翌年 : 監視";
  const diagram = layout(body, "LR");
  const modern = byText(diagram, "2028年");
  const earlier = byText(diagram, "2021年");
  const laterGroup = byText(diagram, "翌年");
  const first = byText(diagram, "設計");
  const second = byText(diagram, "試験");
  expect(modern.x).toBeLessThan(earlier.x);
  expect(earlier.x).toBeLessThan(laterGroup.x);
  expect(modern.y).toBe(earlier.y);
  expect([first.x, second.x]).toEqual([modern.x, modern.x]);
  expect(modern.y).toBeLessThan(first.y);
  expect(first.y).toBeLessThan(second.y);
  expect(byText(diagram, "配備").x).toBe(earlier.x);
  expect(byText(diagram, "展望").y).toBeLessThan(modern.y);
  const [prepare, run] = diagram.frames ?? [];
  expect(prepare.title.label.lines.join("")).toBe("準備");
  expect(run.title.label.lines.join("")).toBe("運用");
  expect([modern, earlier, first, second].every((box) => contains(prepare, box))).toBe(true);
  expect(contains(prepare, laterGroup)).toBe(false);
  expect(contains(run, byText(diagram, "監視"))).toBe(true);
  const axis = diagram.paths.find((path) => path.arrow)!;
  expect(axis.points[0].x).toBeLessThan(axis.points[1].x);
  expect(axis.points[0].y).toBe(axis.points[1].y);
  expect(diagram).toEqual(layout(body, "LR"));
});

it("keeps a top-down axis and stacks each period's events to its right in order", () => {
  const diagram = layout(
    "section 実験\n第二期 : 観察 : 比較\n : 報告\n第一期 : 反映\nsection 次\n追試",
    "TD",
  );
  const current = byText(diagram, "第二期");
  const next = byText(diagram, "第一期");
  expect(current.x).toBe(next.x);
  expect(current.y).toBeLessThan(next.y);
  const events = ["観察", "比較", "報告"].map((name) => byText(diagram, name));
  for (const event of events) expect(event.x).toBeGreaterThan(current.x);
  expect(events[0].y).toBeLessThan(events[1].y);
  expect(events[1].y).toBeLessThan(events[2].y);
  expect(events[2].y + events[2].height / 2).toBeLessThan(next.y - next.height / 2);
  const [experiments, repeat] = diagram.frames ?? [];
  expect(events.every((box) => contains(experiments, box))).toBe(true);
  expect(contains(experiments, byText(diagram, "追試"))).toBe(false);
  expect(contains(repeat, byText(diagram, "追試"))).toBe(true);
  const axis = diagram.paths.find((path) => path.arrow)!;
  expect(axis.points[0].x).toBe(axis.points[1].x);
  expect(axis.points[0].y).toBeLessThan(axis.points[1].y);
});

it("shows empty named sections without reassigning earlier ungrouped periods", () => {
  for (const direction of ["LR", "TD"] as const) {
    const diagram = layout("準備 : 内容\nsection 空の章\nsection 配備\n運転 : 監視", direction);
    const frames = diagram.frames ?? [];
    expect(frames.map(({ title }) => title.label.lines.join(""))).toEqual(["空の章", "配備"]);
    expect(frames.some((frame) => contains(frame, byText(diagram, "準備")))).toBe(false);
    expect(diagram.boxes.some((box) => contains(frames[0], box))).toBe(false);
    expect(contains(frames[1], byText(diagram, "運転"))).toBe(true);
    expect(contains(frames[1], byText(diagram, "監視"))).toBe(true);
  }
});

function crossesBox(a: Point, b: Point, box: Box) {
  const left = box.x - box.width / 2;
  const right = box.x + box.width / 2;
  const top = box.y - box.height / 2;
  const bottom = box.y + box.height / 2;
  if (a.x === b.x)
    return a.x > left && a.x < right && Math.min(a.y, b.y) < bottom && Math.max(a.y, b.y) > top;
  return a.y > top && a.y < bottom && Math.min(a.x, b.x) < right && Math.max(a.x, b.x) > left;
}

it("wraps long Japanese text and draws leaders outside every other label in both directions", () => {
  const text = "長い日本語のラベル👩‍🔬".repeat(7);
  const event = "イベントが複数あるときにも順序を保つ🎧".repeat(4);
  for (const direction of ["LR", "TD"] as const) {
    const diagram = layout(
      "title " +
        text +
        "\nsection " +
        text +
        "\n" +
        text +
        " : " +
        event +
        "\n: 確認\n" +
        "翌日\nsection 別の節\n後日 : 完了",
      direction,
    );
    const banner = diagram.boxes[0];
    const note = byText(diagram, event);
    expect(banner.label.lines.length).toBeGreaterThan(1);
    expect(note.label.lines.length).toBeGreaterThan(1);
    expect(banner.label.lines.some((line) => line.endsWith("\u200D"))).toBe(false);
    expect(visibleText(banner)).toBe(text);
    const bounds = {
      x: diagram.width / 2,
      y: diagram.height / 2,
      width: diagram.width,
      height: diagram.height,
    };
    for (const box of diagram.boxes) expect(contains(bounds, box)).toBe(true);
    for (const frame of diagram.frames ?? []) {
      const { x, y, label } = frame.title;
      expect(
        contains(frame, { x, y, width: label.width, height: label.height, label, shape: "box" }),
      ).toBe(true);
    }
    for (const { points } of diagram.paths) {
      for (const [i, p] of points.entries()) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(diagram.width);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(diagram.height);
        if (i > 0) {
          const prev = points[i - 1];
          expect(prev.x === p.x || prev.y === p.y).toBe(true);
          expect(diagram.boxes.some((box) => crossesBox(prev, p, box))).toBe(false);
        }
      }
    }
  }
});
