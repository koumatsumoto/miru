import { edgeBudget, remember, type Row } from "./syntax.ts";

export type FlowNode = {
  id: string;
  label: string;
  shape: "box" | "round" | "decision";
};

export type FlowEdge = { from: string; to: string; label: string; style: "arrow" | "line" };

export type Flow = {
  kind: "flow";
  direction: "LR" | "RL" | "TB" | "BT";
  nodes: FlowNode[];
  edges: FlowEdge[];
};

export function flowStatement(input: Row, nodes: Map<string, FlowNode>, edges: FlowEdge[]) {
  function group(atStatementStart = false) {
    const ids = new Set<string>();
    do {
      const id = input.name();
      const opener = input.peek();
      // Mermaid permits an anonymous subgraph. Do not display it as a bare node.
      if (atStatementStart && !ids.size && id === "subgraph" && (opener === ";" || input.end()))
        return input.invalid();
      if (opener === "[" || opener === "(" || opener === "{") {
        input.take(opener);
        const shape = opener === "[" ? "box" : opener === "(" ? "round" : "decision";
        const close = opener === "[" ? "]" : opener === "(" ? ")" : "}";
        remember(nodes, { id, shape, label: input.label(close, opener) }, true);
      } else remember(nodes, { id, shape: "box", label: id }, false);
      ids.add(id);
    } while (input.take("&"));
    return ids;
  }

  let left = group(true);
  for (;;) {
    let label: string | undefined;
    let style: FlowEdge["style"];
    if (input.take("-->")) style = "arrow";
    else if (input.takeLine()) style = "line";
    else if (input.take("--")) {
      label = input.edgeLabel();
      if (input.take("-->")) style = "arrow";
      else if (input.takeLine()) style = "line";
      else return input.invalid();
    } else return;
    if (input.take("|")) {
      if (label !== undefined) input.invalid();
      label = input.label("|");
    }
    const right = group();
    edgeBudget(edges.length + left.size * right.size);
    for (const from of left)
      for (const to of right) edges.push({ from, to, label: label ?? "", style });
    left = right;
  }
}
