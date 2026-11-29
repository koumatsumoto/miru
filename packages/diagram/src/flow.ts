import { edgeBudget, remember, type Row } from "./syntax.ts";

export type FlowNode = {
  id: string;
  label: string;
  shape: "box" | "round" | "decision" | "cylinder" | "subroutine" | "stadium" | "circle";
};

type EdgeStroke = "dotted" | "thick";

export type FlowEdge = {
  from: string;
  to: string;
  label: string;
  style: "arrow" | "line";
  stroke?: EdgeStroke;
};

export type Flow = {
  kind: "flow";
  direction: "LR" | "RL" | "TB" | "BT";
  nodes: FlowNode[];
  edges: FlowEdge[];
};

const nodeForms: ReadonlyArray<readonly [string, string, FlowNode["shape"]]> = [
  ["[(", ")]", "cylinder"],
  ["[[", "]]", "subroutine"],
  ["([", "])", "stadium"],
  ["((", "))", "circle"],
  ["[", "]", "box"],
  ["(", ")", "round"],
  ["{", "}", "decision"],
];

const edgeForms: ReadonlyArray<{
  prefix: string;
  endArrow: string;
  endLine: string;
  arrow: string;
  line: string;
  stroke?: EdgeStroke;
}> = [
  { prefix: "--", endArrow: "-->", endLine: "---", arrow: "-->", line: "---" },
  { prefix: "-.", endArrow: ".->", endLine: ".-", arrow: "-.->", line: "-.-", stroke: "dotted" },
  { prefix: "==", endArrow: "==>", endLine: "===", arrow: "==>", line: "===", stroke: "thick" },
];

function edge(input: Row): Omit<FlowEdge, "from" | "to"> | undefined {
  function operator(arrow: string, line: string): FlowEdge["style"] | undefined {
    if (input.take(arrow)) return "arrow";
    if (input.takeLine(line)) return "line";
  }

  for (const form of edgeForms) {
    let style = operator(form.arrow, form.line);
    let label: string | undefined;
    if (!style) {
      if (!input.take(form.prefix)) continue;
      label = input.edgeLabel(form.endArrow, form.endLine, form.stroke !== "dotted");
      style = operator(form.endArrow, form.endLine);
      if (!style) return input.invalid();
    }
    if (input.take("|")) {
      if (label !== undefined) return input.invalid();
      label = input.label("|");
    }
    return { label: label ?? "", style, ...(form.stroke && { stroke: form.stroke }) };
  }
}

export function flowStatement(input: Row, nodes: Map<string, FlowNode>, edges: FlowEdge[]) {
  function group(atStatementStart = false) {
    const ids = new Set<string>();
    do {
      const id = input.name();
      const opener = input.peek();
      // Mermaid permits an anonymous subgraph. Do not display it as a bare node.
      if (atStatementStart && !ids.size && id === "subgraph" && (opener === ";" || input.end()))
        return input.invalid();
      const form = nodeForms.find(([open]) => input.take(open));
      if (form) {
        const [open, close, shape] = form;
        remember(nodes, { id, shape, label: input.label(close, open) }, true);
      } else remember(nodes, { id, shape: "box", label: id }, false);
      ids.add(id);
    } while (input.take("&"));
    return ids;
  }

  let left = group(true);
  for (;;) {
    const link = edge(input);
    if (!link) return;
    const right = group();
    edgeBudget(edges.length + left.size * right.size);
    for (const from of left) for (const to of right) edges.push({ from, to, ...link });
    left = right;
  }
}
