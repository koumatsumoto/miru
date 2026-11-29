import { cornerRadius, cylinderCap, subroutineInset, type Box } from "./geometry.ts";
import {
  captionPadding,
  diagramBitmapSize,
  layoutDiagram,
  lineHeight,
  type Caption,
} from "./layout.ts";
import { diagramLimits, parseDiagram, type Diagram } from "./model.ts";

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

function drawBox(ctx: CanvasRenderingContext2D, box: Box, colors: DiagramColors) {
  const { x, y, width, height, shape } = box;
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
  drawLabel(ctx, box);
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
  const layout = layoutDiagram(diagram, (text) => ctx.measureText(text).width);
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
  for (const { points, arrow, dashed, strokeWidth, muted } of layout.paths) {
    ctx.strokeStyle = muted ? colors.muted : colors.accent;
    ctx.lineWidth = strokeWidth ?? 1.5;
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
  ctx.lineWidth = 1.5;
  for (const box of layout.boxes) if (box.behindCaptions) drawBox(ctx, box, colors);
  for (const { caption } of layout.paths) {
    if (!caption?.label.lines.length) continue;
    const { x, y, label } = caption;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(
      x - label.width / 2 - captionPadding,
      y - label.height / 2,
      label.width + 2 * captionPadding,
      label.height,
    );
    ctx.fillStyle = colors.fg;
    drawLabel(ctx, caption);
  }
  for (const box of layout.boxes) if (!box.behindCaptions) drawBox(ctx, box, colors);
  const png = canvas.toDataURL("image/png");
  if (!png.startsWith("data:image/png;base64,") || png.length > diagramLimits.imageCharacters)
    throw new Error("図の画像を出力できないか、上限を超えました。");
  return { kind: diagram.kind, png };
}
