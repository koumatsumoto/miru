import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";
import { layoutDiagram } from "../src/layout.ts";

function flow(body: string) {
  const diagram = parseDiagram("flowchart LR\n" + body);
  if (diagram.kind !== "flow") throw new Error("Expected a flowchart");
  return diagram;
}

describe("subgraphs in a flowchart", () => {
  it("separates a forward group endpoint from its nodes and preserves an explicit title and direction", () => {
    const diagram = flow(
      'Start --> Service -.-> Publish\nsubgraph Service ["申請; 処理"]\n  direction TD\n  Read --> Check\nend\nLog --> Read',
    );
    expect(diagram.groups).toEqual([{ id: "Service", label: "申請; 処理", direction: "TB" }]);
    expect(diagram.nodes.map(({ id, group }) => [id, group])).toEqual([
      ["Start", undefined],
      ["Publish", undefined],
      ["Read", "Service"],
      ["Check", "Service"],
      ["Log", undefined],
    ]);
    expect(diagram.edges.map(({ from, to }) => [from, to])).toEqual([
      ["Start", "Service"],
      ["Service", "Publish"],
      ["Read", "Check"],
      ["Log", "Read"],
    ]);
  });

  it("keeps tokens in the innermost lexical group even when a containing block uses them first", () => {
    const diagram = flow(
      "Outside --> Value\nsubgraph Outer\n Value --> Other\n subgraph Inner\n Value((設定)) --> Next\n end\nend",
    );
    expect(diagram.groups).toEqual([
      { id: "Outer", label: "Outer" },
      { id: "Inner", label: "Inner", parent: "Outer" },
    ]);
    expect(diagram.nodes.map(({ id, group }) => [id, group])).toEqual([
      ["Outside", undefined],
      ["Value", "Inner"],
      ["Other", "Outer"],
      ["Next", "Inner"],
    ]);
  });

  it("does not move nodes from the first sibling that owns them when they appear in another edge", () => {
    const diagram = flow(
      "subgraph Primary; Shared --> Old; end; subgraph Secondary; Shared -.-> Next; end",
    );
    expect(diagram.nodes.filter(({ group }) => group === "Secondary").map(({ id }) => id)).toEqual([
      "Next",
    ]);
    expect(diagram.nodes.find(({ id }) => id === "Shared")?.group).toBe("Primary");
    expect(diagram.edges[1]).toMatchObject({ from: "Shared", to: "Next" });
  });

  it("creates different scopes for blank and title-only subgraphs", () => {
    const diagram = flow(
      'subgraph; subgraph "読み込み; to API"; A; end; end; subgraph Queue  Consumer; B; end',
    );
    const [parent, titled, plain] = diagram.groups!;
    expect([parent.label, titled.label, plain.label]).toEqual([
      "",
      "読み込み; to API",
      "Queue  Consumer",
    ]);
    expect(titled.parent).toBe(parent.id);
    expect(new Set([parent.id, titled.id, plain.id]).size).toBe(3);
    expect(diagram.nodes.map(({ group }) => group)).toEqual([titled.id, plain.id]);
  });

  it("recognizes block controls only as whole statements, not as node labels or link endpoints", () => {
    const diagram = flow("subgraph [ノード] --> end; subgraph Scope; end[継続] --> direction; end");
    expect(diagram.nodes.map(({ id }) => id)).toEqual(["subgraph", "end", "direction"]);
    expect(diagram.groups).toEqual([{ id: "Scope", label: "Scope" }]);
  });

  it.each([
    ["a missing end", "subgraph Group\n Node", 2],
    ["an extra end", "Node; end", 2],
    ["a reused group ID", "subgraph Team; A; end; subgraph Team; B; end", 2],
    ["a grouped ID already used as an explicit node", "Team[ノード]; subgraph Team; A; end", 2],
    ["a node label added to a known group", "subgraph Team; A; end; Team[ノード]", 2],
    ["an implicit change of parent", "subgraph Scope; A --> Team; end; subgraph Team; B; end", 2],
    ["an unsupported direction", "subgraph Scope\n direction XY\n A\nend", 3],
    ["an unsupported heading", "subgraph Team @{view: collapsed}\n A\nend", 2],
  ] as const)(
    "reports the physical source line rather than displaying a partial graph for %s",
    (_name, body, line) => {
      expect(() => flow(body)).toThrow(`（${line}行目）。`);
    },
  );

  it("counts groups and nodes against a single 200-item budget, including forward references", () => {
    const nodes = Array.from({ length: 198 }, (_, i) => "N" + i).join(";");
    const body = "Start --> Group; subgraph Group;" + nodes + ";end";
    expect(flow(body).nodes).toHaveLength(199);
    expect(() => flow(body + ";Extra")).toThrow("200件");
  });

  it("limits nested groups before allocating deeper layout state", () => {
    const nested = (depth: number) => "subgraph;".repeat(depth) + "Leaf;" + "end;".repeat(depth);
    expect(flow(nested(16)).groups).toHaveLength(16);
    expect(() => flow(nested(17))).toThrow("16段");
  });
});

describe("subgraph outlines and links", () => {
  const measure = (text: string) => text.length * 8;
  const boxCenter = (box: { x: number; y: number }) => [box.x, box.y];
  const inside = (
    item: { x: number; y: number; width: number; height: number },
    frame: { x: number; y: number; width: number; height: number },
  ) =>
    Math.abs(item.x - frame.x) + item.width / 2 < frame.width / 2 &&
    Math.abs(item.y - frame.y) + item.height / 2 < frame.height / 2;

  it("uses a frame endpoint without flattening the local direction or drawing a duplicate node", () => {
    const result = layoutDiagram(
      flow(
        "Before --> Group --> After\nsubgraph Group [処理]\n direction TB\n Read --> Verify\nend",
      ),
      measure,
    );
    const [frame] = result.frames!;
    const [read, verify] = result.boxes.filter((box) =>
      ["Read", "Verify"].includes(box.label.lines[0]),
    );
    expect(boxCenter(read)[0]).toBeCloseTo(boxCenter(verify)[0]);
    expect(verify.y).toBeGreaterThan(read.y);
    expect(inside(read, frame) && inside(verify, frame)).toBe(true);
    expect(result.boxes.filter((box) => box.label.lines[0] === "Group")).toHaveLength(0);
    const enters = result.paths[0].points.at(-1)!;
    const leaves = result.paths[1].points[0];
    expect(enters.x).toBeCloseTo(frame.x - frame.width / 2);
    expect(leaves.x).toBeCloseTo(frame.x + frame.width / 2);
  });

  it("inherits the parent direction and reaches the actual child when the edge is not to the frame", () => {
    const result = layoutDiagram(
      flow(
        "subgraph Group [処理]\n direction TB\n Read --> Verify\nend\nBefore -.-> Read\nVerify ==> After",
      ),
      measure,
    );
    const [frame] = result.frames!;
    const read = result.boxes.find((box) => box.label.lines[0] === "Read")!;
    const verify = result.boxes.find((box) => box.label.lines[0] === "Verify")!;
    const enters = result.paths[1].points.at(-1)!;
    const leaves = result.paths[2].points[0];
    expect(verify.x).toBeGreaterThan(read.x);
    expect(read.y).toBeCloseTo(verify.y);
    expect(enters.x).toBeCloseTo(read.x - read.width / 2);
    expect(leaves.x).toBeCloseTo(verify.x + verify.width / 2);
    expect(result.paths[1].points.some(({ x }) => x === frame.x - frame.width / 2)).toBe(true);
    expect(result.paths[1].dashed).toBe(true);
    expect(result.paths[2].strokeWidth).toBeGreaterThan(1.5);
  });

  it("enters a nested node through both frames without crossing either title", () => {
    const result = layoutDiagram(
      parseDiagram(
        "graph TB\nKick --> Step\nsubgraph Outer [外側の日本語タイトル]\n direction RL\n subgraph Inner [内側の日本語タイトル]\n direction LR\n Step --> Go\n end\nend",
      ),
      measure,
    );
    const [outer, inner] = result.frames!;
    const step = result.boxes.find((box) => box.label.lines[0] === "Step")!;
    const go = result.boxes.find((box) => box.label.lines[0] === "Go")!;
    const route = result.paths[0].points;
    expect(inside(inner, outer) && inside(step, inner) && inside(go, inner)).toBe(true);
    expect(step.x).toBeCloseTo(go.x);
    expect(go.y).toBeGreaterThan(step.y);
    expect(route.at(-1)?.y).toBeCloseTo(step.y - step.height / 2);
    for (const frame of [outer, inner]) {
      const border = route.find(({ y }) => Math.abs(y - (frame.y - frame.height / 2)) < 0.01)!;
      expect(border.x).toBeLessThan(frame.x - frame.title.label.width / 2);
    }
    for (const { x, y } of route) {
      expect(x).toBeGreaterThan(0);
      expect(y).toBeGreaterThan(0);
      expect(x).toBeLessThan(result.width);
      expect(y).toBeLessThan(result.height);
    }
  });

  it("keeps a frame-to-frame link and an interior link between sibling groups separate", () => {
    const result = layoutDiagram(
      flow("subgraph One; A; end; subgraph Two; B; end; One-->Two; A-.->B; B===A"),
      measure,
    );
    const [one, two] = result.frames!;
    const [a, b] = result.boxes;
    const [frames, nodes, back] = result.paths;
    expect(inside(a, one) && inside(b, two)).toBe(true);
    expect(frames.points[0].x).toBeCloseTo(one.x + one.width / 2);
    expect(frames.points.at(-1)?.x).toBeCloseTo(two.x - two.width / 2);
    expect(nodes.points[0].x).toBeCloseTo(a.x + a.width / 2);
    expect(nodes.points.at(-1)?.x).toBeCloseTo(b.x - b.width / 2);
    expect(back.points[0].x).toBeCloseTo(b.x + b.width / 2);
    expect(back.points.at(-1)?.x).toBeCloseTo(a.x - a.width / 2);
  });
});

describe("readable routes into nested subgraphs", () => {
  it.each(["LR", "RL", "TB", "BT"])(
    "preserves a labelled link to a frame alongside an internal link in %s",
    (direction) => {
      const diagram = parseDiagram(
        "flowchart " +
          direction +
          ";\n" +
          "subgraph Outer [作業]; Parent -->|受付| Queue; subgraph Queue [確認]; Read --> Write; end; end\n" +
          "Begin -.-> Read; Write --> Done",
      );
      const result = layoutDiagram(diagram, (text) => [...text].length * 8);
      const [frameLink, process, fromOutside, toOutside] = result.paths;
      expect(frameLink.caption?.label.lines).toEqual(["受付"]);
      expect(fromOutside.dashed).toBe(true);
      expect(fromOutside.points.length).toBeGreaterThan(process.points.length);
      expect(toOutside.points.length).toBeGreaterThan(process.points.length);
      for (const { x, y } of result.paths.flatMap(({ points }) => points)) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(result.width);
        expect(y).toBeLessThanOrEqual(result.height);
      }
    },
  );
});

it.each(["LR", "RL", "TB", "BT"])(
  "keeps all labelled routes into a group readable when a parallel edge takes an outside rail (%s)",
  (direction) => {
    const parsed = parseDiagram(
      [
        "flowchart " + direction,
        "subgraph Check [社内の確認待ちの処理]",
        "A[依頼受付] -->|差分確認| B[一次審査]",
        "B[一次審査] -->|修正依頼| C[内容更新]",
        "C[内容更新] -->|確定連絡を待つ| D[処理完了]",
        "end",
        "Y[相談受付] -->|追加審査が必要なら初めから調べ直す| A",
        "Z[承認履歴] -->|承認されるまで担当者が保管する| D",
        "Y -->|追加審査が必要| A",
      ].join("\n"),
    );
    if (parsed.kind !== "flow") throw new Error("Expected a flowchart");
    const result = layoutDiagram(parsed, (text) => [...text].length * 14);
    expect(result.paths.map(({ caption }) => caption?.label.lines.join(""))).toEqual(
      parsed.edges.map(({ label }) => label),
    );
    const strokes = result.paths.flatMap(({ points }) =>
      points.slice(1).map((to, i) => {
        const from = points[i];
        return {
          x: (from.x + to.x) / 2,
          y: (from.y + to.y) / 2,
          width: Math.abs(from.x - to.x) + 2,
          height: Math.abs(from.y - to.y) + 2,
        };
      }),
    );
    const labels = result.paths.map(({ caption }) => {
      if (!caption) throw new Error("Expected a route caption");
      const { x, y, label } = caption;
      return { x, y, width: label.width + 8, height: label.height };
    });
    for (const [i, label] of labels.entries()) {
      expect(label.x - label.width / 2).toBeGreaterThan(0);
      expect(label.x + label.width / 2).toBeLessThan(result.width);
      expect(label.y - label.height / 2).toBeGreaterThan(0);
      expect(label.y + label.height / 2).toBeLessThan(result.height);
      for (const other of [...result.boxes, ...strokes, ...labels.slice(0, i)])
        expect(
          Math.abs(label.x - other.x) >= (label.width + other.width) / 2 ||
            Math.abs(label.y - other.y) >= (label.height + other.height) / 2,
        ).toBe(true);
    }
  },
);
