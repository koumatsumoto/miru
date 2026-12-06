import type { Direction } from "./drawing-types.ts";
import {
  captionPadding,
  cornerRadius,
  cylinderCap,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type Label,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

type Rect = { left: number; top: number; right: number; bottom: number };
type Arm = { from: Point; to: Point };
const captionLane = 28;

export type BoardBox = Box & { id: string; frame?: true };
export type BoardEdge = {
  from: string;
  to: string;
  label: string;
  arrow: boolean;
  dashed: boolean;
  strokeWidth?: number;
  // Offset from the box center on the cross axis, when a caller reserves a lane.
  fromOffset?: number;
  toOffset?: number;
};
export type BoardGuides = { from: Point; to: Point };
type Bend = { start: number; end: number; main: number; low: number; high: number };

// Ignore DFS back edges only while assigning ranks. They still get drawn.
function rankBoard(count: number, connections: { start: number; end: number }[]) {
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

export function rectangle({ x, y }: Point, width: number, height: number): Rect {
  return { left: x - width / 2, top: y - height / 2, right: x + width / 2, bottom: y + height / 2 };
}

export function overlaps(a: Rect, b: Rect) {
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

function frameBoard(
  boxes: Box[],
  paths: Path[],
  labels: Label[],
  guides: BoardGuides[],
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

export function boardAxes(direction: Direction) {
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

type Axes = ReturnType<typeof boardAxes>;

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

export function boardPort(box: BoardBox, axis: Axes, side: "from" | "to", offset: number) {
  return axis.xy(
    axis.main(box) + (side === "from" ? axis.sign : -axis.sign) * edgeAt(box, axis, offset),
    axis.cross(box) + offset,
  );
}

export function arrangeBoard(
  boxes: BoardBox[],
  edges: BoardEdge[],
  direction: Direction,
  measure: Measure,
  spacious: boolean,
): { layout: Layout; guides: BoardGuides[] } | undefined {
  if (!boxes.length) return { layout: { width: 0, height: 0, boxes: [], paths: [] }, guides: [] };
  const connections = endpoints(
    boxes.map(({ id }) => id),
    edges,
  );
  const captions = connections.map(({ label }) => wrapLabel(label, measure, 160));
  const ranks = rankBoard(boxes.length, connections);
  const axis = boardAxes(direction);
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
  // The gutter is measured edge to edge: the entire caption must fit between neighboring boxes.
  const gutter = spacious ? Math.max(34, captionsAcross + captionLane) : 34;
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
  const paths = connections.map(
    ({ start, end, arrow, dashed, strokeWidth, fromOffset, toOffset }, i): Path => {
      const a = boxes[start];
      const b = boxes[end];
      const aPort = boardPort(a, axis, "from", fromOffset ?? starts[i]);
      const bPort = boardPort(b, axis, "to", toOffset ?? ends[i]);
      const aCross = cross(aPort);
      const bCross = cross(bPort);
      const exit = main(guides[start].from);
      const entry = main(guides[end].to);
      const bend = outer[i] ? undefined : bendBetween(start, end, aCross, bCross, exit, entry);
      let route: Point[];
      if (bend === undefined) {
        // Let a sibling loop turn in its own gutter instead of tracing other nodes' loops.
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
        arrow,
        dashed,
        ...(strokeWidth !== undefined && { strokeWidth }),
      };
    },
  );
  const layout = frameBoard(boxes, paths, captions, guides);
  return layout && { layout, guides };
}
