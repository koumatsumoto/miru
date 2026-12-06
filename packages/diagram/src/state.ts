import { edgeBudget, remember, type Row } from "./syntax.ts";

export type StateNode = {
  id: string;
  kind: "state" | "compound" | "initial" | "final";
  label: string;
  parent?: string;
};

export type StateEdge = {
  from: string;
  to: string;
  label: string;
};

export type State = {
  kind: "state";
  nodes: StateNode[];
  edges: StateEdge[];
};

type Draft = Omit<StateNode, "label"> & {
  labels: string[];
  declared?: true;
};

type Transition = StateEdge & { row: number; parent: string | undefined };

// A state ID may be a word in another script. Keep the arrow and other
// delimiters distinct even when no whitespace separates them from an ID.
const stateIdentifier =
  /[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.]*(?:-[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.]*)*/uy;

export function stateBody() {
  const nodes = new Map<string, Draft>();
  const edges: Transition[] = [];
  const scopes: { id: string; row: number }[] = [];

  function open() {
    return scopes.at(-1)?.id;
  }

  function rememberNode(id: string, kind: StateNode["kind"], number: number) {
    const previous = nodes.get(id);
    if (previous) return previous;
    const parent = open();
    const draft: Draft = { id, kind, labels: [], ...(parent ? { parent } : {}) };
    remember(nodes, draft, false, number);
    return draft;
  }

  function declare(id: string, label: string | undefined, group: boolean, input: Row) {
    const node = rememberNode(id, "state", input.number);
    const parent = open();
    if (node.declared && node.parent !== parent)
      return input.invalid("同じ状態IDを別の区画に宣言できません");
    if (group && node.kind === "compound") return input.invalid("状態の区画が重複しています");
    if (parent) node.parent = parent;
    else delete node.parent;
    node.declared = true;
    if (group) node.kind = "compound";
    if (label !== undefined) node.labels.push(label);
    if (node.kind === "compound" && node.labels.length > 1)
      return input.invalid("複合状態には見出しを一つだけ指定できます");
    if (group) {
      if (scopes.length >= 16) return input.invalid("Mermaidの状態の入れ子は16段までです");
      if (!input.take("}")) scopes.push({ id, row: input.number });
    }
  }

  function label(input: Row) {
    if (input.take(":::")) return input.invalid();
    if (!input.take(":")) return;
    const value = input.message(true);
    return value || input.invalid("状態の説明がありません");
  }

  function marker(kind: "initial" | "final", number: number) {
    // These generated IDs cannot collide with an accepted user state ID.
    return rememberNode((open() ?? "") + "/[*]/" + kind, kind, number).id;
  }

  function transition(from: string | undefined, input: Row) {
    edgeBudget(edges.length + 1, input.number);
    const start =
      from === undefined
        ? marker("initial", input.number)
        : rememberNode(from, "state", input.number).id;
    const to = input.take("[*]")
      ? marker("final", input.number)
      : rememberNode(input.name(stateIdentifier), "state", input.number).id;
    edges.push({
      from: start,
      to,
      label: label(input) ?? "",
      row: input.number,
      parent: open(),
    });
  }

  function statement(input: Row) {
    if (input.take("}")) {
      do {
        if (!scopes.pop()) return input.invalid("閉じる複合状態がありません");
      } while (input.take("}"));
      return;
    }
    if (input.take("[*]")) {
      if (!input.take("-->")) return input.invalid();
      return transition(undefined, input);
    }
    const id = input.name(stateIdentifier);
    if (input.take("-->")) return transition(id, input);
    if (id === "state") {
      if (input.peek() === '"') {
        const caption = input.alias();
        if (!caption.trim() || input.name() !== "as") return input.invalid();
        const target = input.name(stateIdentifier);
        return declare(target, caption, input.take("{"), input);
      }
      const target = input.name(stateIdentifier);
      return declare(target, undefined, input.take("{"), input);
    }
    // Accessibility metadata describes the diagram, not a state.
    if (input.peek() === ":" && /^acc(?:title|descr)$/iu.test(id)) return input.invalid();
    declare(id, label(input), false, input);
  }

  function diagram(): State | undefined {
    const scope = scopes.at(-1);
    if (scope) throw new Error("複合状態の閉じかっこがありません（" + scope.row + "行目）。");
    for (const { from, to, parent, row } of edges) {
      if (nodes.get(from)!.parent !== parent || nodes.get(to)!.parent !== parent)
        throw new Error("別の区画の内部状態には直接遷移できません（" + row + "行目）。");
    }
    if (!nodes.size) return;
    return {
      kind: "state",
      nodes: [...nodes.values()].map(({ id, kind, parent, labels }) => ({
        id,
        kind,
        label: labels.length
          ? labels.join("\n")
          : kind === "state" || kind === "compound"
            ? id
            : "",
        ...(parent ? { parent } : {}),
      })),
      edges: edges.map(({ from, to, label }) => ({ from, to, label })),
    };
  }

  return { statement, diagram };
}
