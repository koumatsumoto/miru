import type { FlowNode } from "./flow.ts";

export type Measure = (text: string) => number;
export type Point = { x: number; y: number };
export type Label = { lines: string[]; width: number; height: number };
export type Caption = Point & { label: Label };
export type Box = Point & {
  width: number;
  height: number;
  label: Label;
  shape: FlowNode["shape"];
};
export type Path = {
  points: Point[];
  arrow?: boolean;
  dashed?: boolean;
  muted?: boolean;
  caption?: Caption;
};
export type Layout = { width: number; height: number; boxes: Box[]; paths: Path[] };

export const lineHeight = 20;
export const padding = 26;
export const captionPadding = 4;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const point = (x: number, y: number): Point => ({ x, y });

export function wrapLabel(text: string, measure: Measure, limit: number): Label {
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

export function boxFor(
  text: string,
  shape: Box["shape"],
  measure: Measure,
): Omit<Box, keyof Point> {
  const label = wrapLabel(text, measure, shape === "decision" ? 140 : 200);
  return {
    shape,
    label,
    width: Math.max(88, label.width * (shape === "decision" ? 2 : 1) + 30),
    height: Math.max(44, label.height * (shape === "decision" ? 2 : 1) + 20),
  };
}

export function endpoints<T extends { from: string; to: string }>(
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
