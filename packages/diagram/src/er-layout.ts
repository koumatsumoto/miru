import type { Er } from "./er.ts";
import {
  cardAxes,
  cardInset,
  cardsInReadingOrder,
  cardTrack,
  labeledCard,
  orientCardLayout,
  point,
  wrapLabel,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";

const cardGap = 64;
const portGap = 16;
const labelGap = 10;

export function layoutEr(diagram: Er, measure: Measure): Layout {
  const { nodes, links } = cardsInReadingOrder(diagram.entities, diagram.relationships);
  const boxes = nodes.map(({ label, attributes }) => {
    const rows = attributes.map(({ keys, type, name, comment }) => {
      const field = [keys.join(", "), type, name].filter(Boolean).join(" ");
      return comment ? field + " · " + comment : field;
    });
    return labeledCard(label, rows.length ? [rows] : [], measure);
  });
  const axis = cardAxes(diagram.direction);
  const { horizontal, along, across } = axis;
  const gaps = boxes.map(() => cardGap);
  const ports = boxes.map(() => 0);
  const directPairs = new Set<number>();

  // A straight adjacent relation stays in its own gap. Non-adjacent,
  // repeated, and self-relations take a separated rail outside the cards.
  const edges = links.map((link) => {
    const { start: from, end: to } = link;
    const caption = wrapLabel(link.label, measure, 160);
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
    return { from, to, direct, gap, exit, entry, caption, link };
  });

  for (const [i, box] of boxes.entries()) {
    // Ports sit far enough apart that their cardinality markers cannot touch.
    const required = ports[i] > 0 ? ports[i] - portGap + 2 * cardInset : 0;
    if (horizontal) box.width = Math.max(box.width, required);
    else box.height = Math.max(box.height, required);
  }
  const { starts, length, gapCenter } = cardTrack(boxes, gaps, along);

  const cardHalf = Math.max(0, ...boxes.map((box) => across(box) / 2));
  let farEdge = cardHalf;
  let nearEdge = -cardHalf;
  let nextRail = -cardHalf - cardGap / 2;
  const paths: Path[] = edges.map(({ from, to, direct, gap, exit, entry, caption, link }) => {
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
      cardinality: [link.fromCardinality, link.toCardinality],
      dashed: !link.identifying,
      caption: { ...label, label: caption },
    };
  });

  return orientCardLayout(boxes, paths, starts, {
    ...axis,
    length,
    near: nearEdge,
    far: farEdge,
  });
}
