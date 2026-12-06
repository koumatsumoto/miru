import type { ClassMarker } from "./class.ts";
import type { ErCardinality } from "./er.ts";
import type { FlowNode } from "./flow.ts";

export type Measure = (text: string) => number;
export type Point = { x: number; y: number };
export type Label = { lines: string[]; width: number; height: number };
export type Caption = Point & { label: Label };
export type Box = Point & {
  width: number;
  height: number;
  label: Label;
  shape: FlowNode["shape"];
  symbol?: "initial" | "final";
  sections?: readonly (readonly Label[])[];
  behindCaptions?: true;
};
export type Path = {
  points: Point[];
  arrow?: boolean;
  dashed?: boolean;
  strokeWidth?: number;
  muted?: boolean;
  cardinality?: readonly [ErCardinality, ErCardinality];
  caption?: Caption;
  markers?: readonly [ClassMarker | undefined, ClassMarker | undefined];
  endpointCaptions?: readonly [Caption | undefined, Caption | undefined];
};
export type GroupFrame = Point & { width: number; height: number; title: Caption };
export type Layout = {
  width: number;
  height: number;
  boxes: Box[];
  paths: Path[];
  frames?: GroupFrame[];
};

export const lineHeight = 20;
export const padding = 26;
export const captionPadding = 4;
export const cardInset = 12;
export const cardHeaderHeight = (label: Label) => Math.max(44, label.height + 16);
export const cardRowHeight = (label: Label) => label.height + 8;
export const cardSectionHeight = (rows: readonly Label[]) =>
  rows.reduce((height, row) => height + cardRowHeight(row), 0) || 12;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const point = (x: number, y: number): Point => ({ x, y });

export function wrapLabel(text: string, measure: Measure, limit: number): Label {
  if (!text) return { lines: [], width: 0, height: 0 };
  const lines: string[] = [];
  let width = 0;
  function append(line: string, measured = measure(line)) {
    lines.push(line);
    width = Math.max(width, measured);
  }
  for (const row of text.split(/\r\n|[\r\n]/u)) {
    const measured = measure(row);
    if (measured <= limit) {
      append(row, measured);
      continue;
    }

    let line = "";
    for (const { segment } of graphemes.segment(row)) {
      if (line && measure(line + segment) > limit) {
        append(line);
        line = "";
      }
      line += segment;
    }
    append(line);
  }
  return { lines, width, height: lines.length * lineHeight };
}

export function labeledCard(
  title: string,
  groups: readonly (readonly string[])[],
  measure: Measure,
): Box {
  const label = wrapLabel(title, measure, 260);
  const sections = groups.map((rows) => rows.map((text) => wrapLabel(text, measure, 260)));
  return {
    x: 0,
    y: 0,
    shape: "box",
    label,
    sections,
    width: Math.max(
      116,
      Math.max(label.width, ...sections.flat().map((row) => row.width)) + 2 * cardInset,
    ),
    height:
      cardHeaderHeight(label) + sections.reduce((sum, rows) => sum + cardSectionHeight(rows), 0),
  };
}

export const cylinderCap = 7;
export const subroutineInset = 10;

export function cornerRadius({ shape, width, height }: Pick<Box, "shape" | "width" | "height">) {
  if (shape === "stadium" || shape === "circle") return Math.min(width, height) / 2;
  if (shape === "round") return 14;
  if (shape === "subroutine") return 0;
  return 6;
}

export function boxFor(
  text: string,
  shape: Box["shape"],
  measure: Measure,
): Omit<Box, keyof Point> {
  const label = wrapLabel(text, measure, shape === "decision" || shape === "circle" ? 140 : 200);
  if (shape === "circle") {
    const diameter = Math.max(64, Math.ceil(Math.hypot(label.width + 22, label.height + 20)));
    return { shape, label, width: diameter, height: diameter };
  }

  const factor = shape === "decision" ? 2 : 1;
  const height = Math.max(
    44,
    label.height * factor + 20 + (shape === "cylinder" ? 4 * cylinderCap : 0),
  );
  const width = Math.max(
    88,
    label.width * factor + 30 + (shape === "subroutine" ? 2 * subroutineInset : 0),
    shape === "stadium" ? height + label.width + 20 : 0,
  );
  return { shape, label, width, height };
}

export function endpoints<T extends { from: string; to: string }>(
  ids: string[],
  connections: T[],
): (T & { start: number; end: number })[] {
  const index = new Map(ids.map((id, i) => [id, i]));
  return connections.map((connection) => {
    const start = index.get(connection.from);
    const end = index.get(connection.to);
    if (start === undefined || end === undefined) throw new Error("図の接続先が見つかりません。");
    return { ...connection, start, end };
  });
}

// Prefer authored relationship order for the reading axis. In a cycle,
// the first unplaced card starts the next part; the relation still gets a line.
function cardOrder(count: number, relationships: { start: number; end: number }[]) {
  const pending = Array.from({ length: count }, (_, i) => i);
  const incoming = Array<number>(count).fill(0);
  const outgoing = pending.map((): number[] => []);
  for (const { start, end } of relationships) {
    if (start === end) continue;
    incoming[end]++;
    outgoing[start].push(end);
  }
  const order: number[] = [];
  while (pending.length) {
    const next = pending.findIndex((i) => incoming[i] === 0);
    const [node] = pending.splice(Math.max(0, next), 1);
    order.push(node);
    for (const target of outgoing[node]) incoming[target]--;
  }
  return order;
}

export function cardsInReadingOrder<
  N extends { id: string },
  E extends { from: string; to: string },
>(nodes: N[], edges: E[]) {
  const links = endpoints(
    nodes.map(({ id }) => id),
    edges,
  );
  const order = cardOrder(nodes.length, links);
  const positions = new Map(order.map((node, i) => [node, i]));
  return {
    nodes: order.map((i) => nodes[i]),
    links: links.map((link) => ({
      ...link,
      start: positions.get(link.start)!,
      end: positions.get(link.end)!,
    })),
  };
}

type Extent = Pick<Box, "width" | "height">;

// ER and class routers allocate different ports and labels, but measure the
// same reading axis and place cards from the same leading edge.
export function cardAxes(direction: "LR" | "RL" | "TB" | "BT") {
  const horizontal = direction === "LR" || direction === "RL";
  return {
    horizontal,
    reverse: direction === "RL" || direction === "BT",
    along: (size: Extent) => (horizontal ? size.width : size.height),
    across: (size: Extent) => (horizontal ? size.height : size.width),
  };
}

export function cardTrack(
  boxes: readonly Box[],
  gaps: readonly number[],
  along: (size: Extent) => number,
) {
  let length = 0;
  const starts = boxes.map((box, i) => {
    const start = length;
    length += along(box) + (i < boxes.length - 1 ? gaps[i] : 0);
    return start;
  });
  return { starts, length, gapCenter: (i: number) => starts[i] + along(boxes[i]) + gaps[i] / 2 };
}

// Card routers work along the reading axis. Project their completed geometry together
// so captions stay attached to the same endpoint when a diagram reverses or rotates.
export function orientCardLayout(
  boxes: Box[],
  paths: Path[],
  starts: number[],
  axis: { horizontal: boolean; reverse: boolean; length: number; near: number; far: number },
): Layout {
  const { horizontal, reverse, length, near, far } = axis;
  const orient = ({ x, y }: Point) => {
    const main = (reverse ? length - x : x) + padding;
    const cross = y - near + padding;
    return horizontal ? point(main, cross) : point(cross, main);
  };
  for (const [i, box] of boxes.entries()) {
    const size = horizontal ? box.width : box.height;
    Object.assign(box, orient(point(starts[i] + size / 2, 0)));
  }
  for (const path of paths) {
    path.points = path.points.map(orient);
    if (path.caption) Object.assign(path.caption, orient(path.caption));
    for (const label of path.endpointCaptions ?? []) if (label) Object.assign(label, orient(label));
  }
  const main = length + 2 * padding;
  const cross = far - near + 2 * padding;
  return { width: horizontal ? main : cross, height: horizontal ? cross : main, boxes, paths };
}
