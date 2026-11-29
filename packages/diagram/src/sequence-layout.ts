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

const noteGap = 14;
const overhang = 10;
const badgeGap = 3;

export function layoutSequence(diagram: Sequence, measure: Measure): Layout {
  const ids = diagram.participants.map(({ id }) => id);
  const messages = endpoints(ids, diagram.messages).map((message) => ({
    ...message,
    caption: wrapLabel(message.label, measure, 220),
    badge: message.number === undefined ? undefined : wrapLabel(message.number, measure, Infinity),
  }));
  const notes = endpoints(ids, diagram.notes ?? []).map((note) => ({
    ...note,
    box: { ...boxFor(note.label, "box", measure), x: 0, y: 0 },
  }));
  const boxes: Box[] = diagram.participants.map(({ label }) => ({
    ...boxFor(label, "box", measure),
    x: 0,
    y: 0,
  }));
  const headerHeight = Math.max(...boxes.map(({ height }) => height));
  const column = Math.max(
    108,
    ...boxes.map(({ width }) => width + 32),
    ...messages.map(({ caption, badge }) => Math.max(caption.width, badge?.width ?? 0) + 32),
  );

  // Increase only the gaps where a note would otherwise cover a neighboring lifeline.
  const gaps = Array<number>(boxes.length).fill(column);
  function reserveGap(before: number, width: number) {
    if (before > 0 && before < gaps.length) gaps[before] = Math.max(gaps[before], width);
  }
  for (const { start, end, placement, box } of notes) {
    if (placement === "left") reserveGap(start, box.width + 2 * noteGap);
    else if (placement === "right") reserveGap(start + 1, box.width + 2 * noteGap);
    else {
      const margin = box.width / 2 + noteGap;
      reserveGap(Math.min(start, end), margin);
      reserveGap(Math.max(start, end) + 1, margin);
    }
  }

  let x = padding - column / 2;
  boxes.forEach((box, i) => {
    x += gaps[i];
    box.x = x;
    box.y = padding + headerHeight / 2;
    box.height = headerHeight;
  });

  let left = padding;
  let right = x + column / 2;
  for (const { start, end, placement, box } of notes) {
    const a = boxes[start].x;
    const b = boxes[end].x;
    if (placement === "over") {
      box.x = (a + b) / 2;
      if (a !== b) box.width = Math.max(box.width, Math.abs(a - b) + 2 * overhang);
    } else {
      const side = placement === "left" ? -1 : 1;
      box.x = a + side * (noteGap + box.width / 2);
    }
    left = Math.min(left, box.x - box.width / 2);
    right = Math.max(right, box.x + box.width / 2);
  }
  const shift = padding - left;
  for (const box of boxes) box.x += shift;

  let y = padding + headerHeight + 14;
  let nextNote = 0;
  function placeNotes(afterMessages: number) {
    while (notes[nextNote]?.afterMessages === afterMessages) {
      const { box } = notes[nextNote++];
      box.x += shift;
      box.y = y + box.height / 2;
      y += box.height + 14;
    }
  }
  const badges: Box[] = [];
  const paths: Path[] = messages.map(({ start, end, style, caption: label, badge }, i) => {
    placeNotes(i);
    const a = boxes[start].x;
    const b = boxes[end].x;
    const arrowY = y + label.height + 9;
    const self = a === b;
    const bottom = arrowY + (self ? 20 : 0);
    if (badge) {
      // Keep the ordinal separate, below the sender, without changing the message caption.
      const height = badge.height + 4;
      badges.push({
        x: a,
        y: bottom + badgeGap + height / 2,
        width: Math.max(height, badge.width + 12),
        height,
        label: badge,
        shape: "box",
      });
      y = bottom + badgeGap + height + 7;
    } else y = bottom + 14;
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
  placeNotes(messages.length);

  const height = y + padding;
  const lifelines = boxes.map(({ x }): Path => ({
    points: [point(x, padding + headerHeight), point(x, height - padding / 2)],
    dashed: true,
    muted: true,
  }));
  return {
    width: right + shift + padding,
    height,
    boxes: [...boxes, ...notes.map(({ box }) => box), ...badges],
    paths: [...lifelines, ...paths],
  };
}
