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
    ctx.fillRect(
      x - label.width / 2 - captionPadding,
      y - label.height / 2,
      label.width + 2 * captionPadding,
      label.height,
    );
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
  return { kind: diagram.kind, png };
}
