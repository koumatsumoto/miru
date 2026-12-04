import {
  type Caption,
  type Layout,
  type Measure,
  type Point,
  padding,
  point,
  wrapLabel,
} from "./geometry.ts";
import type { Pie } from "./pie.ts";

type PieArc = { index: number; startAngle: number; sweepAngle: number };
type Legend = { index: number; swatch: Point; caption: Caption };

export type PieDrawing = {
  center: Point;
  radius: number;
  arcs: PieArc[];
  legend: Legend[];
  swatchSize: number;
  title?: Caption;
};

const radius = 110;
const diameter = 2 * radius;
const swatchSize = 12;
const swatchGap = 9;
const chartGap = 26;
const titleGap = 16;
const rowGap = 6;
const start = -Math.PI / 2;
const turn = Math.PI * 2;

function amount(hundredths: number) {
  const digits = String(hundredths).padStart(3, "0");
  const fraction = digits.slice(-2).replace(/0+$/u, "");
  return digits.slice(0, -2) + (fraction ? "." + fraction : "");
}

function share(hundredths: number, total: number) {
  // Keep the threshold and rounding exact, even when the safe source total is large.
  const scaled = BigInt(hundredths) * 10000n;
  const denominator = BigInt(total);
  if (scaled > 0n && scaled < denominator) return "<0.01%";
  if (hundredths < total && scaled > 9999n * denominator) return ">99.99%";
  return amount(Number((scaled + denominator / 2n) / denominator)) + "%";
}

export function layoutPie(diagram: Pie, measure: Measure): Layout & { pie: PieDrawing } {
  const measured: Measure = (text) => {
    const width = measure(text);
    if (!Number.isFinite(width) || width < 0) throw new Error("円グラフの文字幅を計測できません。");
    return width;
  };

  let cumulative = 0;
  const arcs: PieArc[] = [];
  const rows = diagram.slices.map(({ label, hundredths }, index) => {
    if (hundredths > 0) {
      // Independent sweeps stay positive even if adding them to the angle would round away.
      arcs.push({
        index,
        startAngle: start + (cumulative / diagram.totalHundredths) * turn,
        sweepAngle: (hundredths / diagram.totalHundredths) * turn,
      });
      cumulative += hundredths;
    }
    const name = diagram.showData
      ? (label ? label + " " : "") + "(" + amount(hundredths) + ")"
      : label;
    const ratio = share(hundredths, diagram.totalHundredths);
    const caption = wrapLabel(name ? name + " · " + ratio : ratio, measured, 245);
    return { caption, height: Math.max(swatchSize, caption.height) };
  });

  const titleLabel = diagram.title ? wrapLabel(diagram.title, measured, 460) : undefined;
  const legendHeight = rows.reduce((height, row) => height + row.height + rowGap, -rowGap);
  const legendWidth = Math.max(...rows.map(({ caption }) => caption.width));
  const bodyWidth = diameter + chartGap + swatchSize + swatchGap + legendWidth;
  const width = Math.ceil(Math.max(bodyWidth, titleLabel?.width ?? 0) + 2 * padding);
  const bodyTop = padding + (titleLabel ? titleLabel.height + titleGap : 0);
  const height = Math.ceil(bodyTop + Math.max(diameter, legendHeight) + padding);
  const bodyLeft = (width - bodyWidth) / 2;
  const swatchLeft = bodyLeft + diameter + chartGap;
  let rowTop = bodyTop + Math.max(0, (diameter - legendHeight) / 2);

  const legend = rows.map(({ caption: label, height }, index) => {
    const y = rowTop + height / 2;
    rowTop += height + rowGap;
    return {
      index,
      swatch: point(swatchLeft + swatchSize / 2, y),
      // Canvas draws each legend row from this left-aligned text anchor.
      caption: { x: swatchLeft + swatchSize + swatchGap, y, label },
    };
  });

  return {
    width,
    height,
    boxes: [],
    paths: [],
    pie: {
      center: point(bodyLeft + radius, bodyTop + radius),
      radius,
      arcs,
      legend,
      swatchSize,
      ...(titleLabel
        ? { title: { x: width / 2, y: padding + titleLabel.height / 2, label: titleLabel } }
        : {}),
    },
  };
}
