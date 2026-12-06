import {
  captionPadding,
  cardHeaderHeight,
  cardInset,
  cardRowHeight,
  cardSectionHeight,
  cornerRadius,
  cylinderCap,
  lineHeight,
  point,
  subroutineInset,
  type Box,
  type Caption,
  type Path,
  type Point,
} from "./geometry.ts";
import { diagramBitmapSize, layoutDiagram } from "./layout.ts";
import { diagramLimits } from "./limits.ts";
import { parseDiagram, type Diagram } from "./model.ts";
import type { PieDrawing } from "./pie-layout.ts";

export type DiagramColors = Readonly<{
  bg: string;
  canvas: string;
  fg: string;
  muted: string;
  accent: string;
  selected: string;
}>;

const font = "14px system-ui, sans-serif";

function drawLabel(ctx: CanvasRenderingContext2D, { x, y, label }: Caption) {
  label.lines.forEach((line, i) =>
    ctx.fillText(line, x, y + (i + 0.5) * lineHeight - label.height / 2),
  );
}

function drawCardinality(
  ctx: CanvasRenderingContext2D,
  tip: Point,
  next: Point,
  mark: NonNullable<Path["cardinality"]>[number],
  bg: string,
) {
  const dx = next.x - tip.x;
  const dy = next.y - tip.y;
  const run = Math.hypot(dx, dy);
  const offset = (along: number, across: number) =>
    point(tip.x + (along * dx - across * dy) / run, tip.y + (along * dy + across * dx) / run);
  const many = mark === "one-or-many" || mark === "zero-or-many";
  const optional = mark === "zero-or-one" || mark === "zero-or-many";
  const move = ({ x, y }: Point) => ctx.moveTo(x, y);
  const line = ({ x, y }: Point) => ctx.lineTo(x, y);
  function bar(along: number) {
    move(offset(along, -5));
    line(offset(along, 5));
  }

  ctx.setLineDash([]);
  ctx.beginPath();
  // The outer marker (nearer the entity) expresses maximum cardinality.
  if (many) {
    move(offset(2, -6));
    line(offset(12, 0));
    line(offset(2, 6));
  } else bar(4);
  if (!optional) bar(18);
  ctx.stroke();
  if (optional) {
    const { x, y } = offset(18, 0);
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, 2 * Math.PI);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.stroke();
  }
}

function drawClassMarker(
  ctx: CanvasRenderingContext2D,
  tip: Point,
  next: Point,
  mark: NonNullable<NonNullable<Path["markers"]>[number]>,
  bg: string,
) {
  const dx = next.x - tip.x;
  const dy = next.y - tip.y;
  const run = Math.hypot(dx, dy);
  if (run === 0) return;
  const offset = (along: number, across: number) =>
    point(tip.x + (along * dx - across * dy) / run, tip.y + (along * dy + across * dx) / run);
  const move = ({ x, y }: Point) => ctx.moveTo(x, y);
  const line = ({ x, y }: Point) => ctx.lineTo(x, y);
  ctx.setLineDash([]);
  ctx.beginPath();
  if (mark === "arrow") {
    move(offset(11, -5));
    line(offset(1, 0));
    line(offset(11, 5));
  } else {
    move(offset(1, 0));
    if (mark === "triangle") {
      line(offset(14, -6));
      line(offset(14, 6));
    } else {
      line(offset(8, -5.5));
      line(offset(15, 0));
      line(offset(8, 5.5));
    }
    ctx.closePath();
    ctx.fillStyle = mark === "composition" ? ctx.strokeStyle : bg;
    ctx.fill();
  }
  ctx.stroke();
}

function drawBox(ctx: CanvasRenderingContext2D, box: Box, colors: DiagramColors) {
  const { x, y, width, height, shape, symbol } = box;
  if (symbol) {
    ctx.beginPath();
    ctx.arc(x, y, width / 2, 0, 2 * Math.PI);
    ctx.fillStyle = symbol === "initial" ? colors.fg : colors.canvas;
    ctx.fill();
    if (symbol === "final") {
      ctx.strokeStyle = colors.fg;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, width / 2 - 4, 0, 2 * Math.PI);
      ctx.fillStyle = colors.fg;
      ctx.fill();
    }
    return;
  }
  const left = x - width / 2;
  const top = y - height / 2;

  ctx.beginPath();
  if (shape === "decision") {
    ctx.moveTo(x, top);
    ctx.lineTo(x + width / 2, y);
    ctx.lineTo(x, top + height);
    ctx.lineTo(left, y);
    ctx.closePath();
  } else if (shape === "circle") {
    ctx.arc(x, y, width / 2, 0, 2 * Math.PI);
    ctx.closePath();
  } else if (shape === "cylinder") {
    ctx.ellipse(x, top + cylinderCap, width / 2, cylinderCap, 0, Math.PI, 2 * Math.PI);
    ctx.ellipse(x, top + height - cylinderCap, width / 2, cylinderCap, 0, 0, Math.PI);
    ctx.closePath();
  } else ctx.roundRect(left, top, width, height, cornerRadius(box));

  ctx.fillStyle = shape === "decision" ? colors.selected : colors.canvas;
  ctx.fill();
  ctx.strokeStyle = colors.muted;
  ctx.stroke();

  if (shape === "cylinder") {
    ctx.beginPath();
    ctx.ellipse(x, top + cylinderCap, width / 2, cylinderCap, 0, 0, Math.PI);
    ctx.stroke();
  } else if (shape === "subroutine") {
    ctx.beginPath();
    for (const side of [left + subroutineInset, left + width - subroutineInset]) {
      ctx.moveTo(side, top);
      ctx.lineTo(side, top + height);
    }
    ctx.stroke();
  }
  ctx.fillStyle = colors.fg;
  if (!box.sections?.length) {
    drawLabel(ctx, box);
    return;
  }

  const headerHeight = cardHeaderHeight(box.label);
  drawLabel(ctx, { x, y: top + headerHeight / 2, label: box.label });
  let nextRow = top + headerHeight;
  ctx.textAlign = "left";
  for (const section of box.sections) {
    ctx.beginPath();
    ctx.moveTo(left, nextRow);
    ctx.lineTo(left + width, nextRow);
    ctx.stroke();
    if (!section.length) nextRow += cardSectionHeight(section);
    for (const row of section) {
      const rowHeight = cardRowHeight(row);
      drawLabel(ctx, { x: left + cardInset, y: nextRow + rowHeight / 2, label: row });
      nextRow += rowHeight;
    }
  }
  ctx.textAlign = "center";
}

const pieColors = [
  "#c96d36",
  "#3e8285",
  "#7c65a3",
  "#b38b32",
  "#4773aa",
  "#557f4b",
  "#a8537b",
] as const;

function defaultPieColor(index: number) {
  return pieColors[index % pieColors.length] ?? pieColors[0];
}

function drawPie(ctx: CanvasRenderingContext2D, pie: PieDrawing, colors: DiagramColors) {
  const swatches = new Map<number, string>();
  let first: string | undefined;
  let previous: string | undefined;
  for (const [position, { index, startAngle, sweepAngle }] of pie.arcs.entries()) {
    // Adjacent visible wedges, including the closing seam, must not merge.
    const wrap = position === pie.arcs.length - 1 ? first : undefined;
    // A row without a wedge does not consume a color in the chart.
    const preferred = defaultPieColor(position);
    const color =
      preferred === previous || preferred === wrap
        ? (pieColors.find((candidate) => candidate !== previous && candidate !== wrap) ?? preferred)
        : preferred;
    first ??= color;
    previous = color;
    swatches.set(index, color);
    ctx.save();
    ctx.translate(pie.center.x, pie.center.y);
    ctx.rotate(startAngle);
    ctx.beginPath();
    if (sweepAngle < 2 * Math.PI) ctx.moveTo(0, 0);
    ctx.arc(0, 0, pie.radius, 0, sweepAngle);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = colors.fg;
  if (pie.title) drawLabel(ctx, pie.title);
  ctx.textAlign = "left";
  const size = pie.swatchSize;
  for (const { index, swatch, caption } of pie.legend) {
    const color = swatches.get(index);
    const left = swatch.x - size / 2;
    const top = swatch.y - size / 2;
    if (color) {
      ctx.fillStyle = color;
      ctx.fillRect(left, top, size, size);
    } else {
      // A zero-valued row has no wedge and must not borrow a visible wedge's color.
      ctx.strokeStyle = colors.muted;
      ctx.strokeRect(left, top, size, size);
    }
    ctx.fillStyle = colors.fg;
    drawLabel(ctx, caption);
  }
  ctx.textAlign = "center";
}

export function renderDiagramPng(
  source: string,
  colors: DiagramColors,
): { kind: Diagram["kind"]; png: string } {
  const diagram = parseDiagram(source);
  const canvas = document.createElement("canvas");
  // Measure without allocating a full-size bitmap. Resize only after validating the layout.
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("ブラウザーで図を描画できません。");
  ctx.font = font;
  // The font is fixed until layout completes. Keep at most 256 widths for this image.
  const widths = new Map<string, number>();
  const layout = layoutDiagram(diagram, (text) => {
    const cached = widths.get(text);
    if (cached !== undefined) return cached;
    const width = ctx.measureText(text).width;
    if (widths.size < 256) widths.set(text, width);
    return width;
  });
  const size = diagramBitmapSize(layout.width, layout.height);
  canvas.width = size.width;
  canvas.height = size.height;

  ctx.scale(size.ratio, size.ratio);
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, layout.width, layout.height);
  if (layout.pie) drawPie(ctx, layout.pie, colors);
  for (const frame of layout.frames ?? []) {
    const left = frame.x - frame.width / 2;
    const top = frame.y - frame.height / 2;
    ctx.fillStyle = colors.canvas;
    ctx.fillRect(left, top, frame.width, frame.height);
    ctx.strokeStyle = colors.muted;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, frame.width, frame.height);
    ctx.fillStyle = colors.fg;
    drawLabel(ctx, frame.title);
  }
  const spans = layout.boxes.filter((box) => box.behindCaptions);
  const drawSpans = () => {
    if (!spans.length) return;
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    for (const box of spans) drawBox(ctx, box, colors);
    spans.length = 0;
  };
  for (const { points, arrow, dashed, strokeWidth, muted, cardinality, markers } of layout.paths) {
    // Sequence lifelines and frames come first; a message must stay visible across a span.
    if (arrow) drawSpans();
    ctx.strokeStyle = muted ? colors.muted : colors.accent;
    ctx.lineWidth = strokeWidth ?? 1.5;
    ctx.setLineDash(dashed ? [5, 5] : []);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const { x, y } = points[i];
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    if (cardinality) {
      drawCardinality(ctx, points[0], points[1], cardinality[0], colors.bg);
      drawCardinality(ctx, points.at(-1)!, points.at(-2)!, cardinality[1], colors.bg);
    }
    if (markers?.[0]) drawClassMarker(ctx, points[0], points[1], markers[0], colors.bg);
    if (markers?.[1]) drawClassMarker(ctx, points.at(-1)!, points.at(-2)!, markers[1], colors.bg);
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
  drawSpans();
  ctx.setLineDash([]);
  ctx.lineWidth = 1.5;
  for (const { caption, endpointCaptions } of layout.paths)
    for (const item of [caption, ...(endpointCaptions ?? [])]) {
      if (!item?.label.lines.length) continue;
      const { x, y, label } = item;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(
        x - label.width / 2 - captionPadding,
        y - label.height / 2,
        label.width + 2 * captionPadding,
        label.height,
      );
      ctx.fillStyle = colors.fg;
      drawLabel(ctx, item);
    }
  for (const box of layout.boxes) if (!box.behindCaptions) drawBox(ctx, box, colors);
  const png = canvas.toDataURL("image/png");
  if (!png.startsWith("data:image/png;base64,") || png.length > diagramLimits.imageCharacters)
    throw new Error("図の画像を出力できないか、上限を超えました。");
  return { kind: diagram.kind, png };
}
