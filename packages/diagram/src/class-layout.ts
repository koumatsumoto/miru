import type { ClassDiagram, ClassNode } from "./class.ts";
import {
  cardHeaderHeight,
  cardInset,
  cardOrder,
  cardSectionHeight,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type Caption,
  type Label,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

const cardGap = 64;
const portGap = 16;
const labelGap = 10;
const markerDepth = 16;

function card(node: ClassNode, measure: Measure): Box {
  const label = wrapLabel(node.label, measure, 260);
  const sections = [node.attributes, node.operations].map((section) =>
    section.map((member) => wrapLabel(member.text, measure, 260)),
  );
  return {
    ...point(0, 0),
    shape: "box",
    label,
    sections,
    width: Math.max(116, Math.max(label.width, ...sections.flat().map((row) => row.width)) + 2 * cardInset),
    height: cardHeaderHeight(label) + sections.reduce((sum, rows) => sum + cardSectionHeight(rows), 0),
  };
}

export function layoutClass(diagram: ClassDiagram, measure: Measure): Layout {
  const links = endpoints(
    diagram.classes.map(({ id }) => id),
    diagram.relationships,
  );
  const order = cardOrder(diagram.classes.length, links);
  const indexes = new Map(order.map((node, i) => [node, i]));
  const boxes = order.map((index) => card(diagram.classes[index], measure));

  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const reverse = diagram.direction === "RL" || diagram.direction === "BT";
  const along = ({ width, height }: { width: number; height: number }) =>
    horizontal ? width : height;
  const across = ({ width, height }: { width: number; height: number }) =>
    horizontal ? height : width;
  const gaps = boxes.map(() => cardGap);
  const usedPorts = boxes.map(() => 0);
  const directGaps = new Set<number>();
  let maxEndpointLabel = 0;

  function reservePort(box: number, label?: Label) {
    const center = usedPorts[box] + portGap / 2;
    usedPorts[box] += portGap + (label ? labelGap + along(label) : 0);
    return center;
  }

  function measureRole(text: string | undefined) {
    return text === undefined ? undefined : wrapLabel(text, measure, 160);
  }

  const edges = links.map((link) => {
    const from = indexes.get(link.start)!;
    const to = indexes.get(link.end)!;
    const role = measureRole(link.label);
    const startLabel = measureRole(link.fromMultiplicity);
    const endLabel = measureRole(link.toMultiplicity);
    const gap = Math.floor((from + to) / 2);
    const direct = Math.abs(from - to) === 1 && !directGaps.has(gap);
    for (const label of [startLabel, endLabel])
      if (label) maxEndpointLabel = Math.max(maxEndpointLabel, across(label));

    const roleSpace = role ? along(role) + 4 * labelGap : 0;
    if (from !== to) gaps[gap] = Math.max(gaps[gap], roleSpace);
    if (direct) {
      directGaps.add(gap);
      const endpointsSpace =
        (startLabel ? along(startLabel) : 0) + (endLabel ? along(endLabel) : 0) + 4 * labelGap;
      gaps[gap] = Math.max(gaps[gap], endpointsSpace);
      return { link, from, to, gap, direct, role, startLabel, endLabel, exit: 0, entry: 0 };
    }
    const exit = reservePort(from, startLabel);
    if (from === to) {
      // Give the self-loop's role a clear span between its own two ports.
      const nextPort = usedPorts[from] + portGap / 2;
      usedPorts[from] += Math.max(0, roleSpace - (nextPort - exit));
    }
    const entry = reservePort(to, endLabel);
    return { link, from, to, gap, direct, role, startLabel, endLabel, exit, entry };
  });

  for (const [i, box] of boxes.entries()) {
    const required = usedPorts[i] + 2 * cardInset;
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
  let near = -cardHalf;
  let far = cardHalf;
  // All endpoint labels sit between their card and the closest outer rail.
  let nextRail = near - (maxEndpointLabel ? markerDepth + labelGap + maxEndpointLabel : 0) - cardGap / 2;

  function caption(x: number, y: number, label?: Label): Caption | undefined {
    if (!label) return;
    near = Math.min(near, y - across(label) / 2);
    far = Math.max(far, y + across(label) / 2);
    return { x, y, label };
  }

  const paths: Path[] = edges.map((edge) => {
    const { link, from, to, gap, direct, role, startLabel, endLabel, exit, entry } = edge;
    let points: Point[];
    let roleCaption: Caption | undefined;
    let startCaption: Caption | undefined;
    let endCaption: Caption | undefined;

    if (direct) {
      const forward = from < to;
      const sign = forward ? 1 : -1;
      const start = starts[from] + (forward ? along(boxes[from]) : 0);
      const end = starts[to] + (forward ? 0 : along(boxes[to]));
      const directCaption = (tip: number, sign: number, label?: Label) =>
        label &&
        caption(
          tip + sign * (labelGap + along(label) / 2),
          -labelGap - across(label) / 2,
          label,
        );
      points = [point(start, 0), point(end, 0)];
      if (role) roleCaption = caption(gapCenter(gap), labelGap + across(role) / 2, role);
      startCaption = directCaption(start, sign, startLabel);
      endCaption = directCaption(end, -sign, endLabel);
    } else {
      const port = (i: number, offset: number) =>
        starts[i] + (along(boxes[i]) - usedPorts[i]) / 2 + offset;
      const start = point(port(from, exit), -across(boxes[from]) / 2);
      const end = point(port(to, entry), -across(boxes[to]) / 2);
      const rail = nextRail;
      const outerCaption = (tip: Point, label?: Label) =>
        label &&
        caption(
          tip.x + labelGap + along(label) / 2,
          tip.y - markerDepth - labelGap - across(label) / 2,
          label,
        );
      points = [start, point(start.x, rail), point(end.x, rail), end];
      if (role)
        roleCaption = caption(
          from === to ? (start.x + end.x) / 2 : gapCenter(gap),
          rail - across(role) / 2 - labelGap,
          role,
        );
      startCaption = outerCaption(start, startLabel);
      endCaption = outerCaption(end, endLabel);
      near = Math.min(near, rail);
      nextRail = near - cardGap / 2;
    }

    return {
      points,
      dashed: link.stroke === "dashed",
      ...(link.fromMarker || link.toMarker ? { markers: [link.fromMarker, link.toMarker] } : {}),
      ...(roleCaption ? { caption: roleCaption } : {}),
      ...(startCaption || endCaption ? { endpointCaptions: [startCaption, endCaption] } : {}),
    };
  });

  const orient = ({ x, y }: Point) => {
    const main = (reverse ? length - x : x) + padding;
    const cross = y - near + padding;
    return horizontal ? point(main, cross) : point(cross, main);
  };
  for (const [i, box] of boxes.entries())
    Object.assign(box, orient(point(starts[i] + along(box) / 2, 0)));
  for (const path of paths) {
    path.points = path.points.map(orient);
    for (const item of [path.caption, ...(path.endpointCaptions ?? [])])
      if (item) Object.assign(item, orient(item));
  }

  const main = length + 2 * padding;
  const cross = far - near + 2 * padding;
  return { width: horizontal ? main : cross, height: horizontal ? cross : main, boxes, paths };
}
