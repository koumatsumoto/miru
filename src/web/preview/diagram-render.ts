import { palette, type Theme } from "../colors";
import { diagramLimits, type Diagram } from "./diagram-model";

type Flow = Extract<Diagram, { kind: "flow" }>;
type Sequence = Extract<Diagram, { kind: "sequence" }>;
type Measure = (text: string) => number;
type Point = { x: number; y: number };
type Label = { lines: string[]; width: number; height: number };
type Caption = Point & { label: Label };
type Box = Point & {
  width: number;
  height: number;
  label: Label;
  shape: Flow["nodes"][number]["shape"];
};
type Path = {
  points: Point[];
  arrow?: boolean;
  dashed?: boolean;
  muted?: boolean;
  caption?: Caption;
};
type Layout = { width: number; height: number; boxes: Box[]; paths: Path[] };

const font = "14px system-ui, sans-serif";
const lineHeight = 20;
const padding = 26;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const point = (x: number, y: number): Point => ({ x, y });

function wrapLabel(text: string, measure: Measure, limit: number): Label {
  if (!text) return { lines: [], width: 0, height: 0 };
  const lines: string[] = [];
  for (const row of text.split(/\r\n|[\r\n]/u)) {
    let line = "";
    for (const { segment } of graphemes.segment(row)) {
      if (line && measure(line + segment) > limit) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
    lines.push(line);
  }
  return { lines, width: Math.max(...lines.map(measure)), height: lines.length * lineHeight };
}

function boxFor(text: string, shape: Box["shape"], measure: Measure): Omit<Box, keyof Point> {
  const label = wrapLabel(text, measure, shape === "decision" ? 140 : 200);
  return {
    shape,
    label,
    width: Math.max(88, label.width * (shape === "decision" ? 2 : 1) + 30),
    height: Math.max(44, label.height * (shape === "decision" ? 2 : 1) + 20),
  };
}

function endpoints<T extends { from: string; to: string }>(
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

function layoutFlow(diagram: Flow, measure: Measure): Layout {
  const connections = endpoints(
    diagram.nodes.map(({ id }) => id),
    diagram.edges,
  );
  const boxes: Box[] = diagram.nodes.map(({ label, shape }) => ({
    ...boxFor(label, shape, measure),
    x: 0,
    y: 0,
  }));
  const captions = connections.map(({ label }) => wrapLabel(label, measure, 160));
  const ranks = rankFlow(boxes.length, connections);
  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const sign = diagram.direction === "LR" || diagram.direction === "TB" ? 1 : -1;
  const xy = (main: number, cross: number) =>
    horizontal ? point(main, cross) : point(cross, main);
  const main = (p: Point) => (horizontal ? p.x : p.y);
  const cross = (p: Point) => (horizontal ? p.y : p.x);
  const mainSize = (box: Box) => (horizontal ? box.width : box.height);
  const crossSize = (box: Box) => (horizontal ? box.height : box.width);

  const groups: number[][] = Array.from({ length: Math.max(...ranks) + 1 }, () => []);
  ranks.forEach((rank, index) => groups[rank].push(index));
  const gap = Math.max(
    70,
    ...captions.map((label) => 2 * (horizontal ? label.width : label.height) + 32),
  );
  const gutter = 34;
  const groupSizes = groups.map((group) =>
    group.reduce((size, i) => Math.max(size, mainSize(boxes[i])), 0),
  );
  const groupSpans = groups.map(
    (group) =>
      group.reduce((size, i) => size + crossSize(boxes[i]), 0) + (group.length - 1) * gutter,
  );
  const span = Math.max(...groupSpans);
  const length = 2 * padding + groupSizes.reduce((a, b) => a + b) + (groups.length - 1) * gap;

  // Long or backward connections use outer rails instead of traversing other boxes.
  const outer = connections.map(({ start, end }) => ranks[end] !== ranks[start] + 1);
  const captionsAcross = Math.max(
    0,
    ...captions.map((label) => (horizontal ? label.height : label.width)),
  );
  const railGap = captionsAcross + 20;
  const firstBox = padding + captionsAcross / 2 + outer.filter(Boolean).length * railGap;
  let axis = padding;
  groups.forEach((group, rank) => {
    const middle = axis + groupSizes[rank] / 2;
    let lane = firstBox + (span - groupSpans[rank]) / 2;
    for (const i of group) {
      const size = crossSize(boxes[i]);
      Object.assign(boxes[i], xy(sign > 0 ? middle : length - middle, lane + size / 2));
      lane += size + gutter;
    }
    axis += groupSizes[rank] + gap;
  });

  let rail = firstBox - 14;
  const paths = connections.map(({ start, end, style }, i): Path => {
    const a = boxes[start];
    const b = boxes[end];
    const aMain = main(a) + (sign * mainSize(a)) / 2;
    const bMain = main(b) - (sign * mainSize(b)) / 2;
    const out = main(a) + (sign * groupSizes[ranks[start]]) / 2;
    const into = main(b) - (sign * groupSizes[ranks[end]]) / 2;
    const aCross = cross(a);
    const bCross = cross(b);
    const label = captions[i];
    let route: Point[];
    let caption: Point;
    if (outer[i]) {
      const exit = out + sign * 14;
      const entry = into - sign * 14;
      route = [
        xy(aMain, aCross),
        xy(exit, aCross),
        xy(exit, rail),
        xy(entry, rail),
        xy(entry, bCross),
        xy(bMain, bCross),
      ];
      caption = xy((exit + entry) / 2, rail - (horizontal ? label.height : label.width) / 2 - 5);
      rail -= railGap;
    } else {
      const middle = (out + into) / 2;
      route = [xy(aMain, aCross), xy(middle, aCross), xy(middle, bCross), xy(bMain, bCross)];
      // Keep labels off the shared bend so two branches stay visibly connected.
      caption = horizontal
        ? point(bMain - sign * (label.width / 2 + 8), bCross - label.height / 2 - 5)
        : point(
            aCross === bCross ? bCross + label.width / 2 + 8 : (aCross + bCross) / 2,
            middle - label.height / 2 - 5,
          );
    }
    return { points: route, arrow: style === "arrow", caption: { ...caption, label } };
  });
  const trailing = horizontal || !captionsAcross ? captionsAcross / 2 : captionsAcross + 8;
  const size = xy(length, firstBox + span + padding + trailing);
  return { width: size.x, height: size.y, boxes, paths };
}

function layoutSequence(diagram: Sequence, measure: Measure): Layout {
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

export function layoutDiagram(diagram: Diagram, measure: Measure): Layout {
  const count = diagram.kind === "flow" ? diagram.nodes.length : diagram.participants.length;
  const connections = diagram.kind === "flow" ? diagram.edges : diagram.messages;
  if (!count) throw new Error("描画する図の内容がありません。");
  if (connections.length > diagramLimits.edges) throw new Error("図の接続数が上限を超えました。");
  return diagram.kind === "flow" ? layoutFlow(diagram, measure) : layoutSequence(diagram, measure);
}

export function diagramBitmapSize(width: number, height: number) {
  const ratio = Math.min(
    2,
    diagramLimits.maxDimension / width,
    diagramLimits.maxDimension / height,
    Math.sqrt(diagramLimits.pixels / (width * height)),
  );
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    ratio < 0.25
  )
    throw new Error("図の寸法が大きすぎるか不正です。");
  return {
    width: Math.max(1, Math.floor(width * ratio)),
    height: Math.max(1, Math.floor(height * ratio)),
    ratio,
  };
}

function drawLabel(ctx: CanvasRenderingContext2D, { x, y, label }: Caption) {
  label.lines.forEach((line, i) =>
    ctx.fillText(line, x, y + (i + 0.5) * lineHeight - label.height / 2),
  );
}

export function renderDiagramPng(diagram: Diagram, theme: Theme): string {
  const canvas = document.createElement("canvas");
  // Measure without allocating a full-size bitmap. Resize only after validating the layout.
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("ブラウザーで図を描画できません。");
  ctx.font = font;
  const layout = layoutDiagram(diagram, (text) => ctx.measureText(text).width);
  const size = diagramBitmapSize(layout.width, layout.height);
  canvas.width = size.width;
  canvas.height = size.height;

  const colors = palette[theme];
  ctx.scale(size.ratio, size.ratio);
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, layout.width, layout.height);
  for (const { points, arrow, dashed, muted } of layout.paths) {
    ctx.strokeStyle = muted ? colors.muted : colors.accent;
    ctx.setLineDash(dashed ? [5, 5] : []);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const { x, y } of points.slice(1)) ctx.lineTo(x, y);
    ctx.stroke();
    if (arrow) {
      const tip = points.at(-1)!;
      const previous = points.findLast(({ x, y }) => x !== tip.x || y !== tip.y);
      if (!previous) continue;
      const angle = Math.atan2(tip.y - previous.y, tip.x - previous.x);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      for (const delta of [-Math.PI / 7, Math.PI / 7])
        ctx.lineTo(tip.x - 9 * Math.cos(angle + delta), tip.y - 9 * Math.sin(angle + delta));
      ctx.closePath();
      ctx.fillStyle = colors.accent;
      ctx.fill();
    }
  }
  ctx.setLineDash([]);
  for (const { caption } of layout.paths) {
    if (!caption?.label.lines.length) continue;
    const { x, y, label } = caption;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(x - label.width / 2 - 4, y - label.height / 2, label.width + 8, label.height);
    ctx.fillStyle = colors.fg;
    drawLabel(ctx, caption);
  }
  for (const box of layout.boxes) {
    const { x, y, width, height, shape } = box;
    ctx.beginPath();
    if (shape === "decision") {
      ctx.moveTo(x, y - height / 2);
      ctx.lineTo(x + width / 2, y);
      ctx.lineTo(x, y + height / 2);
      ctx.lineTo(x - width / 2, y);
      ctx.closePath();
    } else
      ctx.roundRect(
        x - width / 2,
        y - height / 2,
        width,
        height,
        shape === "round" ? height / 2 : 6,
      );
    ctx.fillStyle = shape === "decision" ? colors.selected : colors.canvas;
    ctx.fill();
    ctx.strokeStyle = colors.muted;
    ctx.stroke();
    ctx.fillStyle = colors.fg;
    drawLabel(ctx, box);
  }
  const png = canvas.toDataURL("image/png");
  if (!png.startsWith("data:image/png;base64,") || png.length > diagramLimits.imageCharacters)
    throw new Error("図の画像を出力できないか、上限を超えました。");
  return png;
}
