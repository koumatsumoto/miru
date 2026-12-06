import { arrangeBoard, type BoardBox } from "./board-layout.ts";
import { boxFor, wrapLabel, type GroupFrame, type Layout, type Measure } from "./geometry.ts";
import type { State, StateEdge, StateNode } from "./state.ts";

const frameInset = 20;
const unreadable = "状態図のラベルを重ねずに配置できません。";

type Scope = {
  layout: Layout;
  boards: BoardBox[];
  linkIndexes: number[];
  children: Map<string, Scope>;
};

function stateBox(node: StateNode, measure: Measure): BoardBox {
  const { id, kind, label } = node;
  if (kind !== "initial" && kind !== "final")
    return { id, x: 0, y: 0, ...boxFor(label, "round", measure) };

  const size = kind === "initial" ? 16 : 24;
  return {
    id,
    x: 0,
    y: 0,
    width: size,
    height: size,
    shape: "circle",
    symbol: kind,
    label: { lines: [], width: 0, height: 0 },
  };
}

export function layoutState(diagram: State, measure: Measure): Layout {
  const members = new Map<string | undefined, StateNode[]>();
  const links = new Map<string | undefined, { edge: StateEdge; index: number }[]>();
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));
  function add<T>(
    table: Map<string | undefined, T[]>,
    parent: string | undefined,
    value: NoInfer<T>,
  ) {
    const values = table.get(parent) ?? [];
    values.push(value);
    table.set(parent, values);
  }

  for (const node of diagram.nodes) add(members, node.parent, node);
  diagram.edges.forEach((edge, index) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to || from.parent !== to.parent)
      throw new Error("状態図の遷移先が同じ区画に見つかりません。");
    add(links, from.parent, { edge, index });
  });

  function arrangeScope(parent?: string): Scope {
    const children = new Map<string, Scope>();
    const boards = (members.get(parent) ?? []).map((node) => {
      if (node.kind !== "compound") return stateBox(node, measure);
      const body = arrangeScope(node.id);
      children.set(node.id, body);
      const label = wrapLabel(node.label, measure, 200);
      return {
        id: node.id,
        x: 0,
        y: 0,
        label,
        frame: true,
        shape: "box",
        width: Math.max(88, Math.max(body.layout.width, label.width) + 2 * frameInset),
        height: Math.max(44, body.layout.height + label.height + 2 * frameInset),
      } satisfies BoardBox;
    });
    const connections = links.get(parent) ?? [];
    const routes = connections.map(({ edge }) => ({ ...edge, arrow: true, dashed: false }));
    const arranged =
      arrangeBoard(boards, routes, "TB", measure, false) ??
      arrangeBoard(boards, routes, "TB", measure, true);
    if (!arranged) throw new Error(unreadable);
    return {
      layout: arranged.layout,
      boards,
      linkIndexes: connections.map(({ index }) => index),
      children,
    };
  }

  if (!members.get(undefined)?.length) throw new Error("描画する状態がありません。");
  const root = arrangeScope();
  const boxes: Layout["boxes"] = [];
  const frames: GroupFrame[] = [];
  const paths: Layout["paths"] = Array(diagram.edges.length);

  function place(scope: Scope, x: number, y: number) {
    const shift = ({ x: a, y: b }: { x: number; y: number }) => ({ x: a + x, y: b + y });
    for (const box of scope.boards) {
      const center = shift(box);
      const child = scope.children.get(box.id);
      if (!child) {
        boxes.push({ ...box, ...center });
        continue;
      }

      const top = center.y - box.height / 2;
      frames.push({
        ...center,
        width: box.width,
        height: box.height,
        title: { x: center.x, y: top + 8 + box.label.height / 2, label: box.label },
      });
      place(child, center.x - child.layout.width / 2, top + frameInset + box.label.height);
    }
    scope.linkIndexes.forEach((index, i) => {
      const { points, caption, ...path } = scope.layout.paths[i];
      paths[index] = {
        ...path,
        points: points.map(shift),
        ...(caption ? { caption: { ...caption, ...shift(caption) } } : {}),
      };
    });
  }
  place(root, 0, 0);
  return {
    width: root.layout.width,
    height: root.layout.height,
    boxes,
    paths,
    ...(frames.length ? { frames } : {}),
  };
}
