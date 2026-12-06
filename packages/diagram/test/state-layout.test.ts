import { expect, it } from "vite-plus/test";
import type { Box, GroupFrame, Point } from "../src/geometry.ts";
import { layoutState } from "../src/state-layout.ts";
import type { State } from "../src/state.ts";

const measure = (label: string) => [...label].length * 8;

function bounds({ x, y, width, height }: Box | GroupFrame) {
  return { left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
}

function contained(child: Box | GroupFrame, frame: GroupFrame) {
  const region = bounds(frame);
  const item = bounds(child);
  expect(item.left).toBeGreaterThan(region.left);
  expect(item.right).toBeLessThan(region.right);
  expect(item.top).toBeGreaterThan(frame.title.y + frame.title.label.height / 2);
  expect(item.bottom).toBeLessThan(region.bottom);
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

it("uses distinct, unlabeled start and stop symbols and joins routes to their circle boundaries", () => {
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "initial", kind: "initial", label: "" },
      { id: "Queue", kind: "state", label: "受付" },
      { id: "Accepted", kind: "state", label: "承認" },
      { id: "final", kind: "final", label: "" },
    ],
    edges: [
      { from: "initial", to: "Queue", label: "" },
      { from: "initial", to: "Accepted", label: "" },
      { from: "Queue", to: "final", label: "保存" },
      { from: "Accepted", to: "final", label: "保留" },
    ],
  };
  const layout = layoutState(diagram, measure);
  const [start, queue, accepted, end] = layout.boxes;
  expect(start).toMatchObject({ symbol: "initial", shape: "circle", label: { lines: [] } });
  expect(end).toMatchObject({ symbol: "final", shape: "circle", label: { lines: [] } });
  expect(end.width).toBeGreaterThan(start.width);
  expect(queue.shape).toBe("round");
  expect(queue.y).toBeGreaterThan(start.y);
  expect(end.y).toBeGreaterThan(accepted.y);
  expect(layout.paths.every((path) => path.arrow)).toBe(true);
  for (const path of layout.paths.slice(0, 2))
    expect(distance(path.points[0], start)).toBeCloseTo(start.width / 2);
  for (const path of layout.paths.slice(2))
    expect(distance(path.points.at(-1)!, end)).toBeCloseTo(end.width / 2);
});

it("preserves each nested state envelope and stops external transitions at the enclosing boundary", () => {
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "Draft", kind: "state", label: "下書き" },
      { id: "Review", kind: "compound", label: "レビュー" },
      { id: "Queue", kind: "state", parent: "Review", label: "待ち" },
      { id: "Decision", kind: "compound", parent: "Review", label: "判定" },
      { id: "InnerStart", kind: "initial", parent: "Decision", label: "" },
      { id: "Approve", kind: "state", parent: "Decision", label: "通過" },
      { id: "InnerEnd", kind: "final", parent: "Decision", label: "" },
      { id: "Published", kind: "state", label: "公開" },
    ],
    edges: [
      { from: "Draft", to: "Review", label: "提出" },
      { from: "InnerStart", to: "Approve", label: "内側の操作" },
      { from: "Queue", to: "Decision", label: "選ぶ" },
      { from: "Approve", to: "InnerEnd", label: "保存" },
      { from: "Review", to: "Published", label: "公開する" },
    ],
  };
  const layout = layoutState(diagram, measure);
  const [review, decision] = layout.frames!;
  const [draft, queue, innerStart, approve, innerEnd, published] = layout.boxes;
  expect(review.title.label.lines).toEqual(["レビュー"]);
  expect(decision.title.label.lines).toEqual(["判定"]);
  contained(queue, review);
  contained(decision, review);
  for (const node of [innerStart, approve, innerEnd]) contained(node, decision);
  expect(bounds(draft).bottom).toBeLessThan(bounds(review).top);
  expect(bounds(published).top).toBeGreaterThan(bounds(review).bottom);
  const [enter, firstInside, middle, finish, leave] = layout.paths;
  expect(enter.points.at(-1)?.y).toBeCloseTo(bounds(review).top);
  expect(leave.points[0].y).toBeCloseTo(bounds(review).bottom);
  expect(middle.points.at(-1)?.y).toBeCloseTo(bounds(decision).top);
  expect(firstInside.points[0]).toEqual({ x: innerStart.x, y: bounds(innerStart).bottom });
  expect(firstInside.points.at(-1)).toEqual({ x: approve.x, y: bounds(approve).top });
  expect(firstInside.points.every(({ y }) => y > decision.title.y)).toBe(true);
  expect(finish.points.at(-1)?.y).toBeLessThan(bounds(decision).bottom);
  expect(layout.paths.map((path) => path.caption?.label.lines.join(""))).toEqual(
    diagram.edges.map(({ label }) => label),
  );
});

it("keeps self and return transitions separate and wraps their full labels inside the image", () => {
  const caption = "長い日本語の遷移条件と目印👩‍💻をすべて読む".repeat(5);
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "Review", kind: "state", label: "確認中\n補足" },
      { id: "Accept", kind: "state", label: "確定" },
    ],
    edges: [
      { from: "Review", to: "Review", label: caption },
      { from: "Review", to: "Accept", label: "実施" },
      { from: "Accept", to: "Review", label: "再確認" },
    ],
  };
  const layout = layoutState(diagram, measure);
  const [review, accept] = layout.boxes;
  const [self, push, returnToReview] = layout.paths;
  expect(review.label.lines).toEqual(["確認中", "補足"]);
  expect(self.points.length).toBeGreaterThan(4);
  expect(self.points[0].y).toBeCloseTo(bounds(review).bottom);
  expect(self.points.at(-1)?.y).toBeCloseTo(bounds(review).top);
  expect(Math.min(...self.points.map(({ x }) => x))).toBeLessThan(bounds(review).left);
  expect(self.caption?.label.lines.length).toBeGreaterThan(1);
  expect(self.caption?.label.lines.join("")).toBe(caption);
  expect(push.points.at(-1)?.y).toBeCloseTo(bounds(accept).top);
  expect(returnToReview.points.at(-1)?.y).toBeCloseTo(bounds(review).top);
  for (const { x, y, label } of layout.paths.flatMap(({ caption }) => (caption ? [caption] : []))) {
    expect(x - label.width / 2).toBeGreaterThan(0);
    expect(x + label.width / 2).toBeLessThan(layout.width);
    expect(y - label.height / 2).toBeGreaterThan(0);
    expect(y + label.height / 2).toBeLessThan(layout.height);
  }
});

it("keeps an empty compound readable and distinct from a regular state", () => {
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "Empty", kind: "compound", label: "まだ工程がない" },
      { id: "Ready", kind: "state", label: "次の工程" },
    ],
    edges: [{ from: "Empty", to: "Ready", label: "" }],
  };
  const { frames, boxes, paths } = layoutState(diagram, measure);
  expect(frames).toHaveLength(1);
  expect(boxes).toHaveLength(1);
  expect(frames?.[0].title.label.lines).toEqual(["まだ工程がない"]);
  expect(paths[0].points[0].y).toBeCloseTo(bounds(frames![0]).bottom);
});

it("keeps equally named compound headings connected to their own frames", () => {
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "Draft", kind: "state", label: "下書き" },
      { id: "First", kind: "compound", label: "審査" },
      { id: "Confirm", kind: "state", parent: "First", label: "受付確認" },
      { id: "Second", kind: "compound", label: "審査" },
      { id: "Verify", kind: "state", parent: "Second", label: "本人確認" },
    ],
    edges: [
      { from: "Draft", to: "First", label: "" },
      { from: "First", to: "Second", label: "" },
    ],
  };
  const { frames, boxes, paths } = layoutState(diagram, measure);
  const [first, second] = frames!;
  expect(first.title.label.lines).toEqual(second.title.label.lines);
  expect(bounds(first).bottom).toBeLessThan(bounds(second).top);
  contained(boxes[1], first);
  contained(boxes[2], second);
  expect(paths[0].points.at(-1)?.y).toBeCloseTo(bounds(first).top);
  expect(paths[1].points[0].y).toBeCloseTo(bounds(first).bottom);
  expect(paths[1].points.at(-1)?.y).toBeCloseTo(bounds(second).top);
});

it("keeps separately labelled retries on their state when an unrelated transition changes rank", () => {
  const diagram: State = {
    kind: "state",
    nodes: [
      { id: "Group", kind: "compound", label: "Order" },
      ...["Queued", "Retry", "Source", "Done"].map((id) => ({
        parent: "Group",
        id,
        kind: "state" as const,
        label: id,
      })),
    ],
    edges: [
      { from: "Retry", to: "Retry", label: "retry" },
      { from: "Source", to: "Done", label: "deliver" },
      { from: "Retry", to: "Retry", label: "refresh" },
      { from: "Retry", to: "Retry", label: "reopen" },
    ],
  };
  const { boxes, frames, paths } = layoutState(diagram, measure);
  const [, retry, source, done] = boxes;
  const [first, delivery, second, third] = paths;
  for (const box of boxes) contained(box, frames![0]);
  const rails = [first, second, third].map(({ points }) => {
    for (const end of [points[0], points.at(-1)!])
      expect(Math.abs(end.x - retry.x)).toBeLessThan(retry.width / 2);
    expect(points[0].y).toBe(bounds(retry).bottom);
    expect(points.at(-1)?.y).toBe(bounds(retry).top);
    return Math.min(...points.map(({ x }) => x));
  });
  expect(new Set(rails).size).toBe(3);
  expect(delivery.points[0]).toEqual({ x: source.x, y: bounds(source).bottom });
  expect(delivery.points.at(-1)).toEqual({ x: done.x, y: bounds(done).top });
  expect(paths.every(({ arrow }) => arrow)).toBe(true);
  expect(paths.map(({ caption }) => caption?.label.lines.join(""))).toEqual(
    diagram.edges.map(({ label }) => label),
  );
});
