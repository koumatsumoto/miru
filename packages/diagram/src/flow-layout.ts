import type { Flow, FlowDirection, FlowEdge, FlowGroup, FlowNode } from "./flow.ts";
import {
  boxFor,
  captionPadding,
  cornerRadius,
  cylinderCap,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type GroupFrame,
  type Label,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

type Rect = { left: number; top: number; right: number; bottom: number };
type Arm = { from: Point; to: Point };
const captionLane = 28;
const frameInset = 22;
const portalInset = 8;

export type BoardBox = Box & { id: string; frame?: true };
type BoardEdge = FlowEdge & { fromInside?: boolean; toInside?: boolean };
type Guides = { from: Point; to: Point };
type Bend = { start: number; end: number; main: number; low: number; high: number };

// Ignore DFS back edges only while assigning ranks. They still get drawn.
function rankFlow(count: number, connections: { start: number; end: number }[]) {
  const outgoing: number[][] = Array.from({ length: count }, () => []);
  connections.forEach(({ start }, i) => outgoing[start].push(i));
  const visiting = new Set<number>();
  const finished = new Set<number>();
  const order: number[] = [];
  const feedback = new Set<number>();
  function visit(node: number) {
    if (finished.has(node)) return;
    visiting.add(node);
    for (const i of outgoing[node]) {
      const target = connections[i].end;
      if (visiting.has(target)) feedback.add(i);
      else visit(target);
    }
    visiting.delete(node);
    finished.add(node);
    order.push(node);
  }
  for (let node = 0; node < count; node++) visit(node);
  const ranks: number[] = Array(count).fill(0);
  for (const node of order.reverse()) {
    for (const edge of outgoing[node]) {
      const target = connections[edge].end;
      if (!feedback.has(edge)) ranks[target] = Math.max(ranks[target], ranks[node] + 1);
    }
  }
  return ranks;
}

function rectangle({ x, y }: Point, width: number, height: number): Rect {
  return { left: x - width / 2, top: y - height / 2, right: x + width / 2, bottom: y + height / 2 };
}

function overlaps(a: Rect, b: Rect) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function* captionPositions(arms: Arm[], label: Label) {
  const width = label.width + 2 * captionPadding;
  const height = label.height;
  // Prefer a readable horizontal arm, then a vertical arm with enough room.
  // The target arm wins ties, but either end or side can be used.
  const fit = ({ from, to }: Arm) =>
    from.y === to.y
      ? Math.abs(to.x - from.x) >= width
        ? 2
        : 0
      : Math.abs(to.y - from.y) >= height
        ? 1
        : 0;
  for (const { from, to } of arms.toReversed().sort((a, b) => fit(b) - fit(a))) {
    const horizontal = from.y === to.y;
    const run = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    const slack = Math.max(0, run / 2 - 3);
    const middle = point((from.x + to.x) / 2, (from.y + to.y) / 2);
    const normal = (horizontal ? height : width) / 2 + 8;
    for (const shift of slack ? [0, -slack, slack] : [0]) {
      for (const side of horizontal ? [-1, 1] : [1, -1]) {
        const p = horizontal
          ? point(middle.x + shift, middle.y + side * normal)
          : point(middle.x + side * normal, middle.y + shift);
        yield { caption: { ...p, label }, bounds: rectangle(p, width + 4, height + 4) };
      }
    }
  }
}

function frameFlow(
  boxes: Box[],
  paths: Path[],
  labels: Label[],
  guides: Guides[],
): Layout | undefined {
  const occupied = boxes.map((box) => rectangle(box, box.width + 4, box.height + 4));
  const arms = paths.map(({ points }) =>
    points
      .slice(1)
      .flatMap((to, i): Arm[] =>
        to.x === points[i].x && to.y === points[i].y ? [] : [{ from: points[i], to }],
      ),
  );
  for (const route of arms)
    for (const { from, to } of route)
      occupied.push(
        rectangle(
          point((from.x + to.x) / 2, (from.y + to.y) / 2),
          Math.abs(to.x - from.x) + 10,
          Math.abs(to.y - from.y) + 10,
        ),
      );
  const pending = paths.flatMap((path, i) => {
    const label = labels[i];
    if (!label.lines.length) return [];
    const options = [...captionPositions(arms[i], label)].filter(
      ({ bounds }) => !occupied.some((rect) => overlaps(rect, bounds)),
    );
    return [{ path, options }];
  });
  // Do not use the middle branch's only free position for a more flexible branch.
  const placed: Rect[] = [];
  for (const { path, options } of pending.sort((a, b) => a.options.length - b.options.length)) {
    const choice = options.find(({ bounds }) => !placed.some((rect) => overlaps(rect, bounds)));
    if (!choice) return;
    path.caption = choice.caption;
    const { label } = choice.caption;
    placed.push(rectangle(choice.caption, label.width + 2 * captionPadding, label.height));
  }
  occupied.push(...placed);
  const left = Math.min(...occupied.map((r) => r.left));
  const top = Math.min(...occupied.map((r) => r.top));
  for (const p of [
    ...boxes,
    ...guides.flatMap(({ from, to }) => [from, to]),
    ...paths.flatMap(({ points, caption }) => (caption ? [...points, caption] : points)),
  ]) {
    p.x += padding - left;
    p.y += padding - top;
  }
  return {
    width: Math.max(...occupied.map((r) => r.right)) - left + 2 * padding,
    height: Math.max(...occupied.map((r) => r.bottom)) - top + 2 * padding,
    boxes,
    paths,
  };
}

function flowAxes(direction: FlowDirection) {
  const horizontal = direction === "LR" || direction === "RL";
  const sign = direction === "LR" || direction === "TB" ? 1 : -1;
  return {
    horizontal,
    sign,
    xy: (main: number, cross: number) => (horizontal ? point(main, cross) : point(cross, main)),
    main: (p: Point) => (horizontal ? p.x : p.y),
    cross: (p: Point) => (horizontal ? p.y : p.x),
    mainSize: (box: Box) => (horizontal ? box.width : box.height),
    crossSize: (box: Box) => (horizontal ? box.height : box.width),
  };
}

type Axes = ReturnType<typeof flowAxes>;

function nodeBox({ id, label, shape }: FlowNode, measure: Measure): BoardBox {
  return { id, ...boxFor(label, shape, measure), x: 0, y: 0 };
}

function edgeAt(box: BoardBox, axis: Axes, offset: number) {
  const mainRadius = axis.mainSize(box) / 2;
  const crossRadius = axis.crossSize(box) / 2;
  if (box.frame) return mainRadius;
  if (box.shape === "decision") return mainRadius * (1 - Math.abs(offset) / crossRadius);
  if (box.shape === "cylinder") {
    if (axis.horizontal) {
      const capOffset = Math.max(0, Math.abs(offset) - crossRadius + cylinderCap);
      return mainRadius * Math.sqrt(1 - (capOffset / cylinderCap) ** 2);
    }
    return mainRadius - cylinderCap + cylinderCap * Math.sqrt(1 - (offset / crossRadius) ** 2);
  }
  const radius = cornerRadius(box);
  const curve = Math.max(0, Math.abs(offset) - crossRadius + radius);
  return mainRadius - radius + Math.sqrt(radius ** 2 - curve ** 2);
}

function boundaryOffset(box: BoardBox, axis: Axes) {
  // A vertical connector into a frame passes its title in the left gutter.
  return box.frame && !axis.horizontal ? portalInset - axis.crossSize(box) / 2 : 0;
}

function port(box: BoardBox, axis: Axes, side: "from" | "to", offset: number) {
  return axis.xy(
    axis.main(box) + (side === "from" ? axis.sign : -axis.sign) * edgeAt(box, axis, offset),
    axis.cross(box) + offset,
  );
}

export function arrangeBoard(
  boxes: BoardBox[],
  edges: BoardEdge[],
  direction: FlowDirection,
  measure: Measure,
  spacious: boolean,
): { layout: Layout; guides: Guides[] } | undefined {
  if (!boxes.length) return { layout: { width: 0, height: 0, boxes: [], paths: [] }, guides: [] };
  const connections = endpoints(
    boxes.map(({ id }) => id),
    edges,
  );
  const captions = connections.map(({ label }) => wrapLabel(label, measure, 160));
  const ranks = rankFlow(boxes.length, connections);
  const axis = flowAxes(direction);
  const { horizontal, sign, xy, main, cross, mainSize, crossSize } = axis;

  const groups: number[][] = Array.from({ length: Math.max(...ranks) + 1 }, () => []);
  ranks.forEach((rank, index) => groups[rank].push(index));
  const gap = Math.max(
    70,
    ...captions.map(
      (label) => 2 * (horizontal ? label.width : label.height) + 32 + (spacious ? captionLane : 0),
    ),
  );
  const captionsAcross = Math.max(
    0,
    ...captions.map((label) => (horizontal ? label.height : label.width)),
  );
  // Allow one full caption between neighboring branches in the roomier layout.
  const gutter = spacious
    ? Math.max(34, captionsAcross + captionLane - Math.min(...boxes.map(crossSize)))
    : 34;
  const groupSizes = groups.map((group) =>
    group.reduce((size, i) => Math.max(size, mainSize(boxes[i])), 0),
  );
  const groupSpans = groups.map(
    (group) =>
      group.reduce((size, i) => size + crossSize(boxes[i]), 0) + (group.length - 1) * gutter,
  );
  const span = Math.max(...groupSpans);
  const length = groupSizes.reduce((a, b) => a + b) + (groups.length - 1) * gap;

  // Long, backward, and parallel connections use separate outer rails.
  const seen = new Set<string>();
  const outer = connections.map(({ start, end }) => {
    const pair = `${start}:${end}`;
    const parallel = seen.has(pair);
    seen.add(pair);
    return parallel || ranks[end] !== ranks[start] + 1;
  });
  const railGap = captionsAcross + captionLane;
  let along = 0;
  groups.forEach((group, rank) => {
    const middle = along + groupSizes[rank] / 2;
    let lane = (span - groupSpans[rank]) / 2;
    for (const i of group) {
      const size = crossSize(boxes[i]);
      Object.assign(boxes[i], xy(sign > 0 ? middle : length - middle, lane + size / 2));
      lane += size + gutter;
    }
    along += groupSizes[rank] + gap;
  });

  function portOffsets(near: "start" | "end", far: "start" | "end") {
    const byBox: number[][] = boxes.map(() => []);
    const offsets: number[] = Array(connections.length).fill(0);
    connections.forEach((edge, i) => byBox[edge[near]].push(i));
    byBox.forEach((edges, node) => {
      if (edges.length < 2) return;
      edges.sort((a, b) => cross(boxes[connections[a][far]]) - cross(boxes[connections[b][far]]));
      const step = Math.min(16, (0.65 * crossSize(boxes[node])) / edges.length);
      edges.forEach((i, j) => (offsets[i] = (j - (edges.length - 1) / 2) * step));
    });
    return offsets;
  }

  const starts = portOffsets("start", "end");
  const ends = portOffsets("end", "start");
  const bendsByRank = groups.map((): Bend[] => []);
  function bendBetween(
    start: number,
    end: number,
    fromCross: number,
    toCross: number,
    exit: number,
    entry: number,
  ): number | undefined {
    const middle = (exit + entry) / 2;
    if (fromCross === toCross) return middle;
    const bends = bendsByRank[ranks[start]];
    const low = Math.min(fromCross, toCross);
    const high = Math.max(fromCross, toCross);
    // Keep unrelated links from painting over the same stem. Keep the
    // shared midpoint for fans and use the existing outer rail if needed.
    const spacing = 6;
    const room = Math.abs(entry - exit) / 2 - spacing;
    for (let distance = 0; distance <= room; distance += spacing) {
      const options = distance ? [middle + sign * distance, middle - sign * distance] : [middle];
      for (const main of options) {
        const overlaps = bends.some(
          (bend) =>
            bend.main === main &&
            bend.start !== start &&
            bend.end !== end &&
            low < bend.high &&
            bend.low < high,
        );
        if (overlaps) continue;
        bends.push({ start, end, main, low, high });
        return main;
      }
    }
    return undefined;
  }
  // The roomier pass must leave a caption lane inside the first outer rail as well.
  let rail = spacious && captionsAcross > 0 ? -railGap : -14;
  const guides = boxes.map((box, i) => {
    const radius = groupSizes[ranks[i]] / 2 + 14;
    return {
      from: xy(main(box) + sign * radius, cross(box)),
      to: xy(main(box) - sign * radius, cross(box)),
    };
  });
  const gutterLoops = new Set<number>();
  const paths = connections.map(({ start, end, style, stroke, fromInside, toInside }, i): Path => {
    const a = boxes[start];
    const b = boxes[end];
    const aPort = port(
      a,
      axis,
      "from",
      fromInside && !horizontal ? boundaryOffset(a, axis) : starts[i],
    );
    const bPort = port(b, axis, "to", toInside && !horizontal ? boundaryOffset(b, axis) : ends[i]);
    const aCross = cross(aPort);
    const bCross = cross(bPort);
    const exit = main(guides[start].from);
    const entry = main(guides[end].to);
    const bend = outer[i] ? undefined : bendBetween(start, end, aCross, bCross, exit, entry);
    let route: Point[];
    if (bend === undefined) {
      // Let a sibling loop turn in its own gutter instead of tracing other states' loops.
      const inGutter =
        start === end && groups[ranks[start]][0] !== start && !gutterLoops.has(start);
      const track = inGutter ? cross(a) - crossSize(a) / 2 - gutter / 2 : rail;
      if (inGutter) gutterLoops.add(start);
      else rail -= railGap;
      route = [
        aPort,
        xy(exit, aCross),
        xy(exit, track),
        xy(entry, track),
        xy(entry, bCross),
        bPort,
      ];
    } else {
      route = [aPort, xy(bend, aCross), xy(bend, bCross), bPort];
    }
    return {
      points: route,
      arrow: style === "arrow",
      dashed: stroke === "dotted",
      ...(stroke === "thick" && { strokeWidth: 3 }),
    };
  });
  const layout = frameFlow(boxes, paths, captions, guides);
  return layout && { layout, guides };
}

type ProjectedEdge = BoardEdge & { index: number; fromChain: string[]; toChain: string[] };
type Scope = {
  direction: FlowDirection;
  items: BoardBox[];
  links: ProjectedEdge[];
  layout: Layout;
  guides: Guides[];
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
      ...edge,
      index,
      from: fromChain[0],
      to: toChain[0],
      fromInside: fromChain.length > 1,
      toInside: toChain.length > 1,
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
    const result = arrangeBoard(items, links, direction, measure, spacious);
    return result && { ...result, direction, items, links, children };
  }

  const root = arrangeScope(undefined, diagram.direction);
  if (!root) return;
  const boxes: Box[] = [];
  const frames: GroupFrame[] = [];
  const placements = new Map<
    string,
    { box: BoardBox; guide: Guides; inside: FlowDirection | undefined }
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
      const axis = flowAxes(host.inside!);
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
      const next = port(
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
    diagram.edges,
    diagram.direction,
    measure,
    spacious,
  )?.layout;
}
