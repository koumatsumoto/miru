import {
  arrangeBoard,
  boardAxes,
  boardPort,
  overlaps,
  rectangle,
  type BoardBox,
  type BoardEdge,
  type BoardGuides,
} from "./board-layout.ts";
import type { Flow, FlowDirection, FlowEdge, FlowGroup, FlowNode } from "./flow.ts";
import {
  boxFor,
  captionPadding,
  point,
  wrapLabel,
  type Box,
  type GroupFrame,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

const frameInset = 22;
const portalInset = 8;
type Axes = ReturnType<typeof boardAxes>;

function nodeBox({ id, label, shape }: FlowNode, measure: Measure): BoardBox {
  return { id, ...boxFor(label, shape, measure), x: 0, y: 0 };
}

function boundaryOffset(box: BoardBox, axis: Axes) {
  // A vertical connector into a frame passes its title in the left gutter.
  return box.frame && !axis.horizontal ? portalInset - axis.crossSize(box) / 2 : 0;
}

function boardEdge({ from, to, label, style, stroke }: FlowEdge): BoardEdge {
  return {
    from,
    to,
    label,
    arrow: style === "arrow",
    dashed: stroke === "dotted",
    ...(stroke === "thick" && { strokeWidth: 3 }),
  };
}

type ProjectedEdge = BoardEdge & { index: number; fromChain: string[]; toChain: string[] };
type Scope = {
  direction: FlowDirection;
  items: BoardBox[];
  links: ProjectedEdge[];
  layout: Layout;
  guides: BoardGuides[];
  children: Map<string, Scope>;
};

function layoutGroups(diagram: Flow, measure: Measure, spacious: boolean): Layout | undefined {
  const groups = diagram.groups!;
  const parents = new Map(groups.map(({ id, parent }) => [id, parent]));
  for (const node of diagram.nodes) parents.set(node.id, node.group);

  function chain(id: string) {
    const result = [id];
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) result.push(parent);
    return result.reverse();
  }

  const nested = new Map<string | undefined, (FlowNode | FlowGroup)[]>();
  function add(owner: string | undefined, item: FlowNode | FlowGroup) {
    const children = nested.get(owner) ?? [];
    children.push(item);
    nested.set(owner, children);
  }
  for (const node of diagram.nodes) add(node.group, node);
  for (const group of groups) add(group.parent, group);

  const projected = new Map<string | undefined, ProjectedEdge[]>();
  const inherits = new Set<string>();
  diagram.edges.forEach((edge, index) => {
    const from = chain(edge.from);
    const to = chain(edge.to);
    let common = 0;
    // The endpoint of a group edge is its frame, not any of its children.
    while (common < Math.min(from.length, to.length) - 1 && from[common] === to[common]) common++;
    const owner = from[common - 1];
    const fromChain = from.slice(common);
    const toChain = to.slice(common);
    for (const side of [fromChain, toChain])
      for (const inside of side.slice(0, -1)) inherits.add(inside);
    const links = projected.get(owner) ?? [];
    links.push({
      ...boardEdge(edge),
      index,
      from: fromChain[0],
      to: toChain[0],
      fromChain,
      toChain,
    });
    projected.set(owner, links);
  });

  function arrangeScope(owner: string | undefined, direction: FlowDirection): Scope | undefined {
    const items: BoardBox[] = [];
    const children = new Map<string, Scope>();
    for (const item of nested.get(owner) ?? []) {
      if ("shape" in item) {
        items.push(nodeBox(item, measure));
        continue;
      }
      const inside = arrangeScope(
        item.id,
        inherits.has(item.id) ? direction : (item.direction ?? direction),
      );
      if (!inside) return;
      children.set(item.id, inside);
      const label = wrapLabel(item.label, measure, 200);
      items.push({
        id: item.id,
        frame: true,
        shape: "box",
        x: 0,
        y: 0,
        label,
        width: Math.max(88, Math.max(inside.layout.width, label.width) + 2 * frameInset),
        height: inside.layout.height + label.height + 2 * frameInset,
      });
    }
    const links = projected.get(owner) ?? [];
    const axis = boardAxes(direction);
    if (!axis.horizontal) {
      const byId = new Map(items.map((box) => [box.id, box]));
      for (const link of links) {
        const from = byId.get(link.from);
        const to = byId.get(link.to);
        if (from && link.fromChain.length > 1) link.fromOffset = boundaryOffset(from, axis);
        if (to && link.toChain.length > 1) link.toOffset = boundaryOffset(to, axis);
      }
    }
    const result = arrangeBoard(items, links, direction, measure, spacious);
    return result && { ...result, direction, items, links, children };
  }

  const root = arrangeScope(undefined, diagram.direction);
  if (!root) return;
  const boxes: Box[] = [];
  const frames: GroupFrame[] = [];
  const placements = new Map<
    string,
    { box: BoardBox; guide: BoardGuides; inside: FlowDirection | undefined }
  >();
  const paths: Path[] = Array(diagram.edges.length);
  const links: ProjectedEdge[] = Array(diagram.edges.length);

  function place(scope: Scope, left: number, top: number) {
    function shift(p: Point) {
      p.x += left;
      p.y += top;
    }
    scope.items.forEach((box, i) => {
      shift(box);
      const guide = scope.guides[i];
      shift(guide.from);
      shift(guide.to);
      const inside = scope.children.get(box.id);
      placements.set(box.id, { box, guide, inside: inside?.direction });
      if (inside) {
        frames.push({
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          title: {
            x: box.x,
            y: box.y - box.height / 2 + 6 + box.label.height / 2,
            label: box.label,
          },
        });
        place(
          inside,
          box.x - inside.layout.width / 2,
          box.y - box.height / 2 + box.label.height + frameInset,
        );
      } else boxes.push(box);
    });
    scope.links.forEach((link, i) => {
      const path = scope.layout.paths[i];
      path.points.forEach(shift);
      if (path.caption) shift(path.caption);
      paths[link.index] = path;
      links[link.index] = link;
    });
  }
  place(root, 0, 0);

  function continuation(first: Point, chain: string[], side: "from" | "to") {
    const points: Point[] = [first];
    for (let i = 0; i + 1 < chain.length; i++) {
      const host = placements.get(chain[i])!;
      const child = placements.get(chain[i + 1])!;
      const axis = boardAxes(host.inside!);
      const { xy, main, cross, horizontal, sign } = axis;
      const edge = points.at(-1)!;
      const inside = main(edge) + portalInset * (side === "to" ? sign : -sign);
      // Use frame padding, clear of the heading and children. A horizontal
      // route can also take the lower lane to avoid a nearby internal caption.
      const rails = horizontal
        ? [
            host.box.y - host.box.height / 2 + host.box.label.height + 2 * portalInset,
            host.box.y + host.box.height / 2 - portalInset,
          ]
        : [host.box.x - host.box.width / 2 + portalInset];
      const entrance = main(child.guide[side]);
      const next = boardPort(
        child.box,
        axis,
        side,
        i + 2 < chain.length ? boundaryOffset(child.box, axis) : 0,
      );
      const branch = rails
        .flatMap((rail) =>
          [0, -6, 6].map((offset) => [
            xy(inside, cross(edge)),
            xy(inside, rail),
            xy(entrance + offset, rail),
            xy(entrance + offset, cross(next)),
            next,
          ]),
        )
        .find((candidate) => !crossesCaption([edge, ...candidate]));
      if (!branch) return;
      points.push(...branch);
    }
    return points;
  }

  const occupied = paths.flatMap(({ caption }) =>
    caption
      ? [rectangle(caption, caption.label.width + captionPadding * 2, caption.label.height)]
      : [],
  );
  function crossesCaption(points: Point[]) {
    return points.slice(1).some((to, index) => {
      const from = points[index];
      if (to.x === from.x && to.y === from.y) return false;
      const segment = rectangle(
        point((from.x + to.x) / 2, (from.y + to.y) / 2),
        Math.abs(to.x - from.x) + 4,
        Math.abs(to.y - from.y) + 4,
      );
      return occupied.some((rect) => overlaps(segment, rect));
    });
  }
  for (const [i, { fromChain, toChain }] of links.entries()) {
    const path = paths[i];
    const from = continuation(path.points[0], fromChain, "from");
    const to = continuation(path.points.at(-1)!, toChain, "to");
    if (!from || !to) return;
    path.points = [...from.slice(1).reverse(), ...path.points, ...to.slice(1)];
  }

  return { width: root.layout.width, height: root.layout.height, boxes, frames, paths };
}

export function layoutFlow(diagram: Flow, measure: Measure, spacious = false): Layout | undefined {
  if (diagram.groups?.length) return layoutGroups(diagram, measure, spacious);
  return arrangeBoard(
    diagram.nodes.map((node) => nodeBox(node, measure)),
    diagram.edges.map(boardEdge),
    diagram.direction,
    measure,
    spacious,
  )?.layout;
}
