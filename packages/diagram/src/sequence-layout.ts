import {
  boxFor,
  captionPadding,
  endpoints,
  padding,
  point,
  wrapLabel,
  type Box,
  type Label,
  type Layout,
  type Measure,
  type Path,
} from "./geometry.ts";
import type { Sequence } from "./sequence.ts";

const noteGap = 14;
const overhang = 10;
const badgeGap = 3;
const activationWidth = 10;
const activationOffset = 6;
const frameInset = 12;

type Range = { left: number; right: number };
type Band = { y: number; label: Label };
type OpenFrame = Range & { head: Band; branches: Band[] };
type Activation = { x: number; top: number; bottom?: number };

function pathRange(path: Path): Range {
  const xs = path.points.map(({ x }) => x);
  if (path.caption) {
    const { x, label } = path.caption;
    const half = label.width / 2 + captionPadding;
    xs.push(x - half, x + half);
  }
  return { left: Math.min(...xs), right: Math.max(...xs) };
}

function layoutFrames(measure: Measure, empty: Range) {
  const openFrames: OpenFrame[] = [];
  const paths: Path[] = [];

  function add({ left, right }: Range) {
    const frame = openFrames.at(-1);
    if (!frame) return;
    frame.left = Math.min(frame.left, left);
    frame.right = Math.max(frame.right, right);
  }

  function open(text: string, y: number) {
    const head = { y, label: wrapLabel(text, measure, 200) };
    openFrames.push({ head, branches: [], left: Infinity, right: -Infinity });
    return y + head.label.height + 18;
  }

  function branch(text: string, y: number) {
    const label = wrapLabel(text, measure, 200);
    openFrames.at(-1)!.branches.push({ y, label });
    return y + label.height + 18;
  }

  function close(y: number) {
    const frame = openFrames.pop()!;
    const extent = frame.left === Infinity ? empty : frame;
    const top = frame.head.y;
    const bottom = y + 4;
    const left = extent.left - frameInset;
    const minimum = Math.max(
      frame.head.label.width,
      ...frame.branches.map(({ label }) => label.width),
    );
    const right = Math.max(extent.right + frameInset, left + minimum + 2 * frameInset);
    const caption = ({ y, label }: Band) => ({
      x: left + frameInset + label.width / 2,
      y: y + 4 + label.height / 2,
      label,
    });
    paths.push({
      points: [
        point(left, top),
        point(right, top),
        point(right, bottom),
        point(left, bottom),
        point(left, top),
      ],
      muted: true,
      caption: caption(frame.head),
    });
    for (const band of frame.branches)
      paths.push({
        points: [point(left, band.y), point(right, band.y)],
        muted: true,
        dashed: true,
        caption: caption(band),
      });
    add({ left, right });
    return bottom + 8;
  }

  function addPath(path: Path) {
    if (openFrames.length) add(pathRange(path));
  }

  return { add, addPath, open, branch, close, paths };
}

function boxRange({ x, width }: Box): Range {
  return { left: x - width / 2, right: x + width / 2 };
}

export function layoutSequence(diagram: Sequence, measure: Measure): Layout {
  const ids = diagram.participants.map(({ id }) => id);
  const index = new Map(ids.map((id, i) => [id, i]));
  function actor(id: string) {
    const found = index.get(id);
    if (found === undefined) throw new Error("図の接続先が見つかりません。");
    return found;
  }
  const messages = endpoints(ids, diagram.messages).map((message) => ({
    ...message,
    caption: wrapLabel(message.label, measure, 220),
    badge: message.number === undefined ? undefined : wrapLabel(message.number, measure, Infinity),
  }));
  const annotations = (diagram.annotations ?? []).map((annotation) => {
    if (annotation.kind === "note")
      return {
        ...annotation,
        start: actor(annotation.from),
        end: actor(annotation.to),
        box: { ...boxFor(annotation.label, "box", measure), x: 0, y: 0 },
      };
    if (annotation.kind === "activation") return { ...annotation, index: actor(annotation.actor) };
    return annotation;
  });
  type LocatedActivation = Extract<(typeof annotations)[number], { kind: "activation" }>;
  const notes = annotations.filter((annotation) => annotation.kind === "note");
  const boxes: Box[] = diagram.participants.map(({ label }) => ({
    ...boxFor(label, "box", measure),
    x: 0,
    y: 0,
  }));
  const headerHeight = Math.max(...boxes.map(({ height }) => height));
  const columns = boxes.map(({ width }) => Math.max(108, width + 32));
  for (const { start, end, caption, badge } of messages) {
    columns[start] = Math.max(columns[start], caption.width + 32, (badge?.width ?? 0) + 32);
    columns[end] = Math.max(columns[end], caption.width + 32);
  }

  // Reserve horizontal room only on the side of a note or stacked activation bars.
  const reach = boxes.map(() => 0);
  for (const annotation of annotations) {
    if (annotation.kind !== "activation") continue;
    const { index, depth } = annotation;
    reach[index] = Math.max(reach[index], (depth - 1) * activationOffset + activationWidth / 2);
  }
  const gaps = columns.map((column, i) =>
    i === 0 ? 0 : (columns[i - 1] + column) / 2 + reach[i - 1],
  );
  function reserveGap(before: number, width: number) {
    if (before > 0 && before < gaps.length) gaps[before] = Math.max(gaps[before], width);
  }
  for (const { start, end, placement, box } of notes) {
    if (placement === "left") reserveGap(start, box.width + 2 * noteGap + (reach[start - 1] ?? 0));
    else if (placement === "right") reserveGap(start + 1, box.width + 2 * noteGap + reach[start]);
    else {
      const low = Math.min(start, end);
      const high = Math.max(start, end);
      const margin = box.width / 2 + noteGap;
      reserveGap(low, margin + (reach[low - 1] ?? 0));
      reserveGap(high + 1, margin);
    }
  }

  let x = padding + columns[0] / 2;
  boxes.forEach((box, i) => {
    x += gaps[i];
    box.x = x;
    box.y = padding + headerHeight / 2;
    box.height = headerHeight;
  });
  for (const { start, end, placement, box } of notes) {
    const a = boxes[start].x;
    const b = boxes[end].x;
    if (placement === "over") {
      box.x = (a + b) / 2;
      if (a !== b) box.width = Math.max(box.width, Math.abs(a - b) + 2 * overhang);
    } else {
      const side = placement === "left" ? -1 : 1;
      box.x = a + side * (noteGap + box.width / 2) + (placement === "right" ? reach[start] : 0);
    }
  }

  const frames = layoutFrames(measure, { left: boxes[0].x, right: x });
  const active = boxes.map((): Activation[] => []);
  const activations: Activation[] = [];
  function changeActivation({ index, depth, change }: LocatedActivation, at: number) {
    const center = boxes[index].x + (depth - 1) * activationOffset;
    frames.add({ left: center - activationWidth / 2, right: center + activationWidth / 2 });
    if (change === "end") active[index].pop()!.bottom = at;
    else {
      const span = { x: center, top: at };
      active[index].push(span);
      activations.push(span);
    }
  }
  function attachment(index: number, side: 1 | -1) {
    const { x } = boxes[index];
    const depth = active[index].length;
    if (!depth) return x;
    const left = x - activationWidth / 2;
    const right = x + (depth - 1) * activationOffset + activationWidth / 2;
    // The frame must clear the whole active endpoint, not just the arrow port.
    frames.add({ left, right });
    return side < 0 ? left : right;
  }

  let y = padding + headerHeight + 14;
  let next = 0;
  function placeAnnotations(afterMessages: number) {
    while (annotations[next]?.afterMessages === afterMessages) {
      const event = annotations[next++];
      switch (event.kind) {
        case "note":
          event.box.y = y + event.box.height / 2;
          frames.add(boxRange(event.box));
          y += event.box.height + 14;
          break;
        case "activation":
          changeActivation(event, y);
          y += 8;
          break;
        case "open":
          y = frames.open(event.label ? event.frame + " " + event.label : event.frame, y);
          break;
        case "else":
          y = frames.branch(event.label ? "else " + event.label : "else", y);
          break;
        case "end":
          y = frames.close(y);
          break;
        default:
          void (event satisfies never);
      }
    }
  }

  const badges: Box[] = [];
  const paths: Path[] = messages.map(({ start, end, style, caption: label, badge }, i) => {
    placeAnnotations(i);
    const event = annotations[next];
    const inline =
      event?.kind === "activation" && event.inline && event.afterMessages === i + 1
        ? event
        : undefined;
    if (inline) next++;
    const arrowY = y + label.height + 9;
    const self = start === end;
    const bottom = arrowY + (self ? 20 : 0);
    const side = start <= end ? 1 : -1;
    const a = attachment(start, side);
    if (inline?.change === "start") changeActivation(inline, bottom);
    const b = attachment(end, self ? 1 : side === 1 ? -1 : 1);
    if (inline?.change === "end") changeActivation(inline, bottom);
    if (badge) {
      // Keep the ordinal separate, below the sender, without changing the message caption.
      const height = badge.height + 4;
      const box: Box = {
        x: boxes[start].x,
        y: bottom + badgeGap + height / 2,
        width: Math.max(height, badge.width + 12),
        height,
        label: badge,
        shape: "box",
      };
      badges.push(box);
      frames.add(boxRange(box));
      y = bottom + badgeGap + height + 7;
    } else y = bottom + 14;
    const bend = Math.max(a, b) + 38;
    const path: Path = {
      arrow: true,
      dashed: style === "dashed",
      points: self
        ? [point(a, arrowY), point(bend, arrowY), point(bend, bottom), point(b, bottom)]
        : [point(a, arrowY), point(b, arrowY)],
      caption: { x: self ? (a + bend) / 2 : (a + b) / 2, y: arrowY - label.height / 2 - 7, label },
    };
    frames.addPath(path);
    return path;
  });
  placeAnnotations(messages.length);

  const height = y + padding;
  const last = height - padding / 2;
  const bars: Box[] = activations.map(({ x, top, bottom = last }) => ({
    x,
    y: (top + bottom) / 2,
    width: activationWidth,
    height: bottom - top,
    shape: "box",
    behindCaptions: true,
    label: { lines: [], width: 0, height: 0 },
  }));
  const lifelines = boxes.map(({ x }): Path => ({
    points: [point(x, padding + headerHeight), point(x, last)],
    dashed: true,
    muted: true,
  }));
  const content = [...boxes, ...bars, ...notes.map(({ box }) => box), ...badges];
  const lines = [...lifelines, ...frames.paths, ...paths];
  let left = padding;
  let right = x + columns[columns.length - 1] / 2;
  if (annotations.length) {
    for (const range of [...content.map(boxRange), ...lines.map(pathRange)]) {
      left = Math.min(left, range.left);
      right = Math.max(right, range.right);
    }
  }
  const shift = padding - left;
  if (shift) {
    for (const box of content) box.x += shift;
    for (const line of lines) {
      for (const point of line.points) point.x += shift;
      if (line.caption) line.caption.x += shift;
    }
  }
  return {
    width: right + shift + padding,
    height,
    boxes: content,
    paths: lines,
  };
}
