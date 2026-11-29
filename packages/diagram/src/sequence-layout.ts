import {
  boxFor,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type Layout,
  type Measure,
  type Path,
} from "./geometry.ts";
import type { Sequence } from "./sequence.ts";

export function layoutSequence(diagram: Sequence, measure: Measure): Layout {
  const messages = endpoints(
    diagram.participants.map(({ id }) => id),
    diagram.messages,
  );
  const labels = messages.map(({ label }) => wrapLabel(label, measure, 220));
  const boxes: Box[] = diagram.participants.map(({ label }) => ({
    ...boxFor(label, "box", measure),
    x: 0,
    y: 0,
  }));
  const headerHeight = Math.max(...boxes.map(({ height }) => height));
  const column = Math.max(
    108,
    ...boxes.map(({ width }) => width + 32),
    ...labels.map(({ width }) => width + 32),
  );
  boxes.forEach((box, i) => {
    box.x = padding + (i + 0.5) * column;
    box.y = padding + headerHeight / 2;
    box.height = headerHeight;
  });
  let y = padding + headerHeight + 14;
  const paths: Path[] = messages.map(({ start, end, style }, i) => {
    const { x: a } = boxes[start];
    const { x: b } = boxes[end];
    const label = labels[i];
    const arrowY = y + label.height + 9;
    const self = a === b;
    y = arrowY + (self ? 34 : 14);
    return {
      arrow: true,
      dashed: style === "dashed",
      points: self
        ? [
            point(a, arrowY),
            point(a + 38, arrowY),
            point(a + 38, arrowY + 20),
            point(a, arrowY + 20),
          ]
        : [point(a, arrowY), point(b, arrowY)],
      caption: { x: self ? a + 19 : (a + b) / 2, y: arrowY - label.height / 2 - 7, label },
    };
  });
  const height = y + padding;
  const lifelines = boxes.map(({ x }): Path => ({
    points: [point(x, padding + headerHeight), point(x, height - padding / 2)],
    dashed: true,
    muted: true,
  }));
  return {
    width: padding * 2 + column * boxes.length,
    height,
    boxes,
    paths: [...lifelines, ...paths],
  };
}
