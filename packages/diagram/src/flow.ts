import { diagramLimits } from "./limits.ts";
import { edgeBudget, type Row } from "./syntax.ts";

export type FlowNode = {
  id: string;
  label: string;
  shape: "box" | "round" | "decision" | "cylinder" | "subroutine" | "stadium" | "circle";
  group?: string;
};

type EdgeStroke = "dotted" | "thick";

export type FlowEdge = {
  from: string;
  to: string;
  label: string;
  style: "arrow" | "line";
  stroke?: EdgeStroke;
};

export type FlowDirection = "LR" | "RL" | "TB" | "BT";
export type FlowGroup = { id: string; label: string; parent?: string; direction?: FlowDirection };

export type Flow = {
  kind: "flow";
  direction: FlowDirection;
  nodes: FlowNode[];
  edges: FlowEdge[];
  groups?: FlowGroup[];
};

export function flowDirection(input: Row): FlowDirection {
  const direction = input.name();
  if (direction === "TD") return "TB";
  if (direction === "LR" || direction === "RL" || direction === "TB" || direction === "BT")
    return direction;
  return input.invalid();
}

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
    return input.takeLine(line) ? "line" : undefined;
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
  return undefined;
}

const maxSubgraphDepth = 16;

function statementEnd(input: Row) {
  return input.peek() === ";" || input.end();
}

function subgraphTitle(input: Row): { id?: string; label: string } {
  if (statementEnd(input)) return { label: "" };
  const rewind = input.checkpoint();
  const id = input.optionalName();
  if (id && input.take("[")) return { id, label: input.label("]", "[") };
  if (id && statementEnd(input)) return { id, label: id };
  rewind();
  const quoted = input.peek() === '"';
  const label = input.alias();
  if (!label || (!quoted && /[[\]{}|<>"@]/u.test(label))) return input.invalid();
  return { label };
}

type Item = { node: FlowNode; explicit: boolean } | { group: FlowGroup };

export function flowBody(direction: FlowDirection) {
  const items = new Map<string, Item>();
  const groups: FlowGroup[] = [];
  const scopes = new Map<string, Map<string, number>>();
  const stack: { group: FlowGroup; line: number }[] = [];
  const closed = new Map<string, number>();
  const edges: FlowEdge[] = [];
  let anonymous = 0;

  function checkItems(id: string) {
    if (!items.has(id) && items.size >= diagramLimits.sourceLines)
      throw new Error("Mermaidの項目は200件までです。");
  }

  function open(input: Row) {
    if (stack.length >= maxSubgraphDepth)
      throw new Error("Mermaidのサブグラフの入れ子は16段までです。");
    const heading = subgraphTitle(input);
    // Anonymous group IDs are internal and cannot be spelled as node IDs.
    const id = heading.id ?? "$group:" + anonymous++;
    const existing = items.get(id);
    if (existing && ("group" in existing || existing.explicit)) return input.invalid();
    checkItems(id);
    const group: FlowGroup = { id, label: heading.label };
    const parent = stack.at(-1)?.group.id;
    if (parent) group.parent = parent;
    items.set(id, { group });
    groups.push(group);
    stack.push({ group, line: input.number });
  }

  function rememberNode(id: string, input: Row) {
    const form = nodeForms.find(([open]) => input.take(open));
    const existing = items.get(id);
    if (form) {
      if (existing && "group" in existing) return input.invalid();
      const [open, close, shape] = form;
      checkItems(id);
      items.set(id, { node: { id, shape, label: input.label(close, open) }, explicit: true });
    } else if (!existing) {
      checkItems(id);
      items.set(id, { node: { id, shape: "box", label: id }, explicit: false });
    }

    const parent = stack.at(-1)?.group.id;
    if (!parent) return;
    const uses = scopes.get(id) ?? new Map<string, number>();
    if (!uses.has(parent)) uses.set(parent, input.number);
    scopes.set(id, uses);
  }

  function statement(input: Row) {
    const first = input.name();
    const gap = input.spaceAhead();
    const following = input.peek() ?? "";
    const scope = stack.at(-1);
    if (first === "subgraph" && (statementEnd(input) || (gap && /["\p{L}\p{N}_]/u.test(following))))
      return open(input);
    if (first === "end" && statementEnd(input)) {
      if (!scope) return input.invalid();
      closed.set(scope.group.id, closed.size);
      stack.pop();
      return;
    }
    if (first === "direction" && scope && gap && /[A-Za-z]/u.test(following)) {
      scope.group.direction = flowDirection(input);
      return;
    }

    function endpoints(first?: string) {
      const ids = new Set<string>();
      do {
        const id = first ?? input.name();
        first = undefined;
        rememberNode(id, input);
        ids.add(id);
      } while (input.take("&"));
      return ids;
    }

    let left = endpoints(first);
    for (;;) {
      const link = edge(input);
      if (!link) return;
      const right = endpoints();
      edgeBudget(edges.length + left.size * right.size);
      for (const from of left) for (const to of right) edges.push({ from, to, ...link });
      left = right;
    }
  }

  function parentOf(id: string) {
    const item = items.get(id);
    return item && "group" in item ? item.group.parent : undefined;
  }

  function diagram(): Flow | undefined {
    const missingEnd = stack.at(-1);
    if (missingEnd)
      throw new Error("Mermaidのサブグラフに end がありません（" + missingEnd.line + "行目）。");
    if (!items.size) return;
    const nodes: FlowNode[] = [];
    for (const [id, item] of items) {
      const uses = scopes.get(id);
      if ("group" in item) {
        // Membership follows explicit nesting. A link in an unrelated body can
        // imply reparenting upstream, so reject that syntax rather than flatten it.
        if (uses) {
          const ancestors = new Set([id]);
          for (let parent = item.group.parent; parent; parent = parentOf(parent))
            ancestors.add(parent);
          for (const [scope, line] of uses)
            if (!ancestors.has(scope))
              throw new Error(
                "Mermaidのサブグラフの暗黙の入れ子には対応していません（" + line + "行目）。",
              );
        }
      } else {
        let owner: string | undefined;
        let order = Infinity;
        if (uses)
          for (const scope of uses.keys()) {
            const position = closed.get(scope)!;
            if (position < order) {
              owner = scope;
              order = position;
            }
          }
        nodes.push(owner ? { ...item.node, group: owner } : item.node);
      }
    }
    return { kind: "flow", direction, nodes, edges, ...(groups.length ? { groups } : {}) };
  }

  return { statement, diagram };
}
