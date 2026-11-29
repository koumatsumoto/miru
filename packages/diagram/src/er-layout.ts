import type { Er } from "./er.ts";
import {
  cardHeaderHeight,
  cardInset,
  cardRowHeight,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

// Prefer authored relationship order for the reading axis. In a cycle,
// the first unplaced entity starts the next part; the relation still gets a line.
function entityOrder(count: number, relationships: { start: number; end: number }[]) {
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

const cardGap = 64;
const portGap = 16;
const labelGap = 10;
const cardLabelWidth = 260;

export function layoutEr(diagram: Er, measure: Measure): Layout {
  const links = endpoints(
    diagram.entities.map(({ id }) => id),
    diagram.relationships,
  );
  const order = entityOrder(diagram.entities.length, links);
  const indexes = new Map(order.map((entity, i) => [entity, i]));
  const boxes: Box[] = order.map((index) => {
    const entity = diagram.entities[index];
    const label = wrapLabel(entity.label, measure, cardLabelWidth);
    const rows = entity.attributes.map(({ keys, type, name, comment }) => {
      const field = [keys.join(", "), type, name].filter(Boolean).join(" ");
      return wrapLabel(comment ? field + " · " + comment : field, measure, cardLabelWidth);
    });
    return {
      ...point(0, 0),
      label,
      rows,
      shape: "box",
      width: Math.max(116, Math.max(label.width, ...rows.map((row) => row.width)) + 2 * cardInset),
      height: cardHeaderHeight(label) + rows.reduce((sum, row) => sum + cardRowHeight(row), 0),
    };
  });
  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const reverse = diagram.direction === "RL" || diagram.direction === "BT";
  const along = ({ width, height }: { width: number; height: number }) =>
    horizontal ? width : height;
  const across = ({ width, height }: { width: number; height: number }) =>
    horizontal ? height : width;
  const gaps = boxes.map(() => cardGap);
  const ports = boxes.map(() => 0);
  const directPairs = new Set<number>();

  // A straight adjacent relation stays in its own gap. Non-adjacent,
  // repeated, and self-relations take a separated rail outside the cards.
  const edges = links.map(({ start, end, label, fromCardinality, toCardinality, identifying }) => {
    const from = indexes.get(start)!;
    const to = indexes.get(end)!;
    const caption = wrapLabel(label, measure, 160);
    const gap = Math.floor((from + to) / 2);
    const direct = Math.abs(from - to) === 1 && !directPairs.has(gap);
    if (direct) directPairs.add(gap);
    if (from !== to) gaps[gap] = Math.max(gaps[gap], along(caption) + (direct ? 40 : 16));
    let exit = 0;
    let entry = 0;
    if (!direct) {
      exit = ports[from];
      ports[from] += from === to ? Math.max(portGap, along(caption) + 16) : portGap;
      entry = ports[to];
      ports[to] += portGap;
    }
    return {
      from,
      to,
      direct,
      gap,
      exit,
      entry,
      caption,
      fromCardinality,
      toCardinality,
      identifying,
    };
  });

  for (const [i, box] of boxes.entries()) {
    // Ports sit far enough apart that their cardinality markers cannot touch.
    const required = ports[i] > 0 ? ports[i] - portGap + 2 * cardInset : 0;
    if (horizontal) box.width = Math.max(box.width, required);
    else box.height = Math.max(box.height, required);
  }
  let length = 0;
  const starts = boxes.map((box, i) => {
    const start = length;
    length += along(box) + (i < boxes.length - 1 ? gaps[i] : 0);
    return start;
  });
  const gapCenter = (i: number) => starts[i] + along(boxes[i]) + gaps[i] / 2;

  const cardHalf = Math.max(0, ...boxes.map((box) => across(box) / 2));
  let farEdge = cardHalf;
  let nearEdge = -cardHalf;
  let nextRail = -cardHalf - cardGap / 2;
  const paths: Path[] = edges.map(
    ({
      from,
      to,
      direct,
      gap,
      exit,
      entry,
      caption,
      fromCardinality,
      toCardinality,
      identifying,
    }) => {
      let points: Point[];
      let label: Point;
      if (direct) {
        const forward = from < to;
        points = [
          point(starts[from] + (forward ? along(boxes[from]) : 0), 0),
          point(starts[to] + (forward ? 0 : along(boxes[to])), 0),
        ];
        label = point(gapCenter(gap), across(caption) / 2 + labelGap);
        farEdge = Math.max(farEdge, label.y + across(caption) / 2);
      } else {
        const port = (i: number, offset: number) =>
          starts[i] + (along(boxes[i]) - ports[i] + portGap) / 2 + offset;
        const start = port(from, exit);
        const end = port(to, entry);
        const rail = nextRail;
        points = [
          point(start, -across(boxes[from]) / 2),
          point(start, rail),
          point(end, rail),
          point(end, -across(boxes[to]) / 2),
        ];
        label = point(
          from === to ? (start + end) / 2 : gapCenter(gap),
          rail - across(caption) / 2 - labelGap,
        );
        nearEdge = Math.min(nearEdge, label.y - across(caption) / 2);
        nextRail = nearEdge - cardGap / 2;
      }
      return {
        points,
        cardinality: [fromCardinality, toCardinality],
        dashed: !identifying,
        caption: { ...label, label: caption },
      };
    },
  );

  const orient = ({ x, y }: { x: number; y: number }) => {
    const main = (reverse ? length - x : x) + padding;
    const cross = y - nearEdge + padding;
    return horizontal ? point(main, cross) : point(cross, main);
  };
  for (const [i, box] of boxes.entries())
    Object.assign(box, orient(point(starts[i] + along(box) / 2, 0)));
  for (const path of paths) {
    path.points = path.points.map(orient);
    if (path.caption) Object.assign(path.caption, orient(path.caption));
  }
  const main = length + 2 * padding;
  const cross = farEdge - nearEdge + 2 * padding;
  return {
    width: horizontal ? main : cross,
    height: horizontal ? cross : main,
    boxes,
    paths,
  };
}
