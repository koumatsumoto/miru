import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { layoutDiagram } from "../src/layout.ts";

function flow(source: string) {
  const result = parseDiagram("flowchart LR;\n" + source);
  if (result.kind !== "flow") throw new Error("Expected a flowchart");
  return result;
}

describe("flowchart shapes and edge strokes", () => {
  it("keeps each compound delimiter's shape and plain or quoted label", () => {
    expect(
      flow('In([受付]) --> Db[("記録 (本番)")] --> Check[[照合]] --> Out((完了))').nodes,
    ).toEqual([
      { id: "In", label: "受付", shape: "stadium" },
      { id: "Db", label: "記録 (本番)", shape: "cylinder" },
      { id: "Check", label: "照合", shape: "subroutine" },
      { id: "Out", label: "完了", shape: "circle" },
    ]);
  });

  it("uses the latest explicit shape but keeps its ID and link endpoints", () => {
    const result = flow("inbox --> pool[[old]]; pool[(/local/log)]");
    expect(result.nodes).toEqual([
      { id: "inbox", label: "inbox", shape: "box" },
      { id: "pool", label: "/local/log", shape: "cylinder" },
    ]);
    expect(result.edges[0]).toMatchObject({ from: "inbox", to: "pool" });
  });

  it.each([
    ["-.->", "arrow", "dotted"],
    ["-.-", "line", "dotted"],
    ["==>", "arrow", "thick"],
    ["===", "line", "thick"],
  ] as const)("keeps %s and its pipe-delimited label", (operator, style, stroke) => {
    expect(flow("Join" + operator + '|"先; 次 | 保留"|Route').edges).toEqual([
      { from: "Join", to: "Route", label: "先; 次 | 保留", style, stroke },
    ]);
  });

  it.each([
    ["-. ready .->", "ready", "arrow", "dotted"],
    ["-.observe.->", "observe", "arrow", "dotted"],
    ["-. breathe... .->", "breathe...", "arrow", "dotted"],
    ["-. wait .-", "wait", "line", "dotted"],
    ['== "a == b" ==>', "a == b", "arrow", "thick"],
    ["== hold ===", "hold", "line", "thick"],
  ] as const)(
    "keeps the middle label in %s without treating quoted delimiters as operators",
    (link, label, style, stroke) => {
      expect(flow("Gate " + link + " output").edges).toEqual([
        { from: "Gate", to: "output", label, style, stroke },
      ]);
    },
  );

  it.each([
    "A -- reviewed --oB --> C",
    "A -- reviewed --xB --> C",
    "A == reviewed ==oB ==> C",
    "A == reviewed ==xB ==> C",
  ])("does not turn an unsupported marker and endpoint into a label: %s", (link) => {
    expect(() => flow(link)).toThrow("2行目");
  });

  it("preserves marker-like characters within a quoted middle label", () => {
    const label = "確認 --oB / ==xC";
    expect(flow('A -- "' + label + '" --> D').edges[0].label).toBe(label);
    expect(flow('A == "' + label + '" ==> D').edges[0].label).toBe(label);
  });

  it("mixes line styles across grouped chains, a return link, and a self-link", () => {
    const result = flow("A & B -.-> C & D ==> E; E === A; D -.- D");
    expect(result.edges.map(({ from, to }) => [from, to])).toEqual([
      ["A", "C"],
      ["A", "D"],
      ["B", "C"],
      ["B", "D"],
      ["C", "E"],
      ["D", "E"],
      ["E", "A"],
      ["D", "D"],
    ]);
    expect(result.edges.map(({ style, stroke }) => [style, stroke])).toEqual([
      ["arrow", "dotted"],
      ["arrow", "dotted"],
      ["arrow", "dotted"],
      ["arrow", "dotted"],
      ["arrow", "thick"],
      ["arrow", "thick"],
      ["line", "thick"],
      ["line", "dotted"],
    ]);
    expect(layoutDiagram(result, (text) => text.length * 8).paths).toHaveLength(8);
  });

  it.each([
    "A[[(複合)]",
    "A([閉じない]",
    "A((閉じない)",
    "A -..-> B",
    "A -. later ..-> B",
    "A -. later ...- B",
    "A ====> B",
    "A===oB",
    "A-.-xB",
    "A <==> B",
    "A -. one .->|two| B",
    'A == "" ===|two| B',
  ])("does not mistake an unsupported or incomplete token for a supported one: %s", (statement) => {
    expect(() => flow("First([始め]); " + statement)).toThrow("2行目");
  });
});

it.each(["LR", "RL", "TB", "BT"] as const)(
  "keeps the dotted and thick routes of separate crossing links distinct in %s",
  (direction) => {
    const diagram = parseDiagram(
      "flowchart " +
        direction +
        "\n" +
        "A[East Feed]; B[West Feed]; C[West Sink]; D[East Sink]; " +
        "A -.->|archive| D; B ==>|publish| C",
    );
    const { boxes, paths } = layoutDiagram(diagram, (text) => text.length * 8);
    const cross = direction === "LR" || direction === "RL" ? "y" : "x";
    const main = cross === "y" ? "x" : "y";
    const stem = ({ points }: (typeof paths)[number]) =>
      points.slice(1).flatMap((to, i) => {
        const from = points[i];
        if (from[main] !== to[main] || from[cross] === to[cross]) return [];
        return [
          {
            main: from[main],
            low: Math.min(from[cross], to[cross]),
            high: Math.max(from[cross], to[cross]),
          },
        ];
      });
    expect(paths.map(({ caption }) => caption?.label.lines)).toEqual([["archive"], ["publish"]]);
    expect(paths.map(({ dashed, strokeWidth }) => [dashed, strokeWidth])).toEqual([
      [true, undefined],
      [false, 3],
    ]);
    expect(paths.map(({ points }) => [points[0][cross], points.at(-1)![cross]])).toEqual([
      [boxes[0][cross], boxes[3][cross]],
      [boxes[1][cross], boxes[2][cross]],
    ]);
    expect(
      stem(paths[0]).some((a) =>
        stem(paths[1]).some((b) => a.main === b.main && a.low < b.high && b.low < a.high),
      ),
    ).toBe(false);
  },
);

it("routes a crossing link outside the nodes when all bends between two ranks are occupied", () => {
  const routes = Array.from({ length: 6 }, (_, i) => i);
  const diagram = flow(
    [
      ...routes.map((i) => "From" + i),
      ...routes.map((i) => "To" + i),
      ...routes.map((i) => "From" + i + " --> To" + (routes.length - 1 - i)),
    ].join("; "),
  );
  const { boxes, paths } = layoutDiagram(diagram, (text) => text.length * 8);
  const top = Math.min(...boxes.map((box) => box.y - box.height / 2));
  expect(paths).toHaveLength(routes.length);
  expect(paths.some(({ points }) => points.some(({ y }) => y < top))).toBe(true);
  for (const [i, path] of paths.entries()) {
    expect(path.points[0].y).toBe(boxes[i].y);
    expect(path.points.at(-1)!.y).toBe(boxes[boxes.length - 1 - i].y);
  }
});

describe("flowchart node outlines", () => {
  it("keeps a circle round and connects off-center parallel links to its circumference", () => {
    const result = flow("Mark((合図)) --> Out; Mark ==> Out; Mark -.-> Out");
    const {
      boxes: [circle],
      paths,
    } = layoutDiagram(result, (text) => text.length * 8);
    expect(circle.width).toBe(circle.height);
    const ports = paths.map(({ points }) => points[0]);
    expect(new Set(ports.map(({ y }) => y)).size).toBe(ports.length);
    for (const port of ports) {
      expect(Math.hypot(port.x - circle.x, port.y - circle.y)).toBeCloseTo(circle.width / 2);
    }
  });

  it("ends a vertical edge at the curved top of the database, not inside its body", () => {
    const diagram = parseDiagram("graph TB\nA --> Store[(履歴)]; B -.-> Store; C ==> Store");
    const { boxes, paths } = layoutDiagram(diagram, (text) => text.length * 8);
    const [left, middle, right] = paths.map(({ points }) => points.at(-1)!);
    const db = boxes.find(({ shape }) => shape === "cylinder")!;
    expect(middle.x).toBeCloseTo(db.x);
    expect(middle.y).toBeCloseTo(db.y - db.height / 2);
    expect(left.y).toBeGreaterThan(middle.y);
    expect(right.y).toBeCloseTo(left.y);
    expect(right.y).toBeLessThan(db.y);
  });
});
