import {
  boxFor,
  padding,
  point,
  wrapLabel,
  type Box,
  type GroupFrame,
  type Label,
  type Layout,
  type Measure,
  type Path,
  type Point,
} from "./geometry.ts";
import type { Timeline } from "./timeline.ts";

type Tile = ReturnType<typeof boxFor>;
type Period = { marker: Tile; events: Tile[]; eventsHeight: number };
type Section = { title: Label | undefined; periods: Period[] };

const inset = 14;
const gap = 22;
const eventGap = 10;

function span(sizes: readonly number[], space: number) {
  return sizes.reduce((total, size) => total + size, Math.max(0, sizes.length - 1) * space);
}

function leftOf(box: Box) {
  return point(box.x - box.width / 2, box.y);
}

function rightOf(box: Box) {
  return point(box.x + box.width / 2, box.y);
}

function topOf(box: Box) {
  return point(box.x, box.y - box.height / 2);
}

function bottomOf(box: Box) {
  return point(box.x, box.y + box.height / 2);
}

export function layoutTimeline(diagram: Timeline, measure: Measure): Layout {
  const boxes: Box[] = [];
  const paths: Path[] = [];
  const frames: GroupFrame[] = [];

  const title = diagram.title === null ? null : boxFor(diagram.title, "box", measure);
  const sections: Section[] = diagram.sections.map((section) => ({
    title: section.label === null ? undefined : wrapLabel(section.label, measure, 240),
    periods: section.periods.map((period) => {
      const events = period.events.map((event) => boxFor(event, "box", measure));
      return {
        marker: boxFor(period.label, "round", measure),
        events,
        eventsHeight: span(
          events.map(({ height }) => height),
          eventGap,
        ),
      };
    }),
  }));
  const periods = sections.flatMap((section) => section.periods);
  if (!periods.length) throw new Error("描画する図の内容がありません。");
  const top = padding + (title ? title.height + gap : 0);

  function place(tile: Tile, x: number, y: number): Box {
    const box = { ...tile, x, y };
    boxes.push(box);
    return box;
  }

  function frame(label: Label | undefined, x: number, y: number, width: number, height: number) {
    if (!label) return;
    frames.push({
      x: x + width / 2,
      y: y + height / 2,
      width,
      height,
      title: { x: x + width / 2, y: y + inset + label.height / 2, label },
    });
  }

  function leader(...points: Point[]) {
    paths.push({ points, muted: true });
  }

  function stack(events: Tile[], x: number, y: number): Box | undefined {
    let first: Box | undefined;
    let previous: Box | undefined;
    for (const event of events) {
      const box = place(event, x, y + event.height / 2);
      first ??= box;
      if (previous) leader(bottomOf(previous), topOf(box));
      previous = box;
      y += event.height + eventGap;
    }
    return first;
  }

  function horizontal() {
    const groups = sections.map((section) => {
      const widths = section.periods.map(({ marker, events }) =>
        Math.max(marker.width, ...events.map(({ width }) => width)),
      );
      const contentWidth = span(widths, gap);
      const width = Math.max(contentWidth, section.title?.width ?? 0) + 2 * inset;
      return { section, widths, contentWidth, width };
    });
    const bodyWidth = span(
      groups.map(({ width }) => width),
      gap,
    );
    const width = Math.max(bodyWidth, title?.width ?? 0) + 2 * padding;
    const start = (width - bodyWidth) / 2;
    const headingHeight = Math.max(0, ...sections.map((section) => section.title?.height ?? 0));
    const axisY = top + inset + (headingHeight ? headingHeight + eventGap : 0);
    const markerTop = axisY + gap;
    const markerHeight = Math.max(...periods.map(({ marker }) => marker.height));
    if (title) place(title, width / 2, padding + title.height / 2);
    paths.push({
      points: [point(start, axisY), point(start + bodyWidth, axisY)],
      arrow: true,
    });

    let groupLeft = start;
    let bottom = markerTop + markerHeight;
    for (const { section, widths, contentWidth, width: groupWidth } of groups) {
      let periodLeft = groupLeft + (groupWidth - contentWidth) / 2;
      let groupBottom = markerTop;
      section.periods.forEach(({ marker, events, eventsHeight }, index) => {
        const x = periodLeft + widths[index] / 2;
        const mark = place({ ...marker, height: markerHeight }, x, markerTop + markerHeight / 2);
        leader(point(x, axisY), topOf(mark));
        const eventTop = markerTop + markerHeight + eventGap;
        const first = stack(events, x, eventTop);
        if (first) leader(bottomOf(mark), topOf(first));
        groupBottom = Math.max(
          groupBottom,
          first ? eventTop + eventsHeight : markerTop + markerHeight,
        );
        periodLeft += widths[index] + gap;
      });
      frame(section.title, groupLeft, top, groupWidth, groupBottom + inset - top);
      bottom = Math.max(bottom, groupBottom + inset);
      groupLeft += groupWidth + gap;
    }
    return { width, height: bottom + padding };
  }

  function vertical() {
    const markerWidth = Math.max(...periods.map(({ marker }) => marker.width));
    const eventWidth = Math.max(
      0,
      ...periods.flatMap(({ events }) => events.map(({ width }) => width)),
    );
    const contentWidth = markerWidth + (eventWidth ? 2 * gap + eventWidth : 0);
    const groupWidth =
      Math.max(contentWidth, ...sections.map((section) => section.title?.width ?? 0)) + 2 * inset;
    const bodyWidth = gap + groupWidth;
    const width = Math.max(bodyWidth, title?.width ?? 0) + 2 * padding;
    const axisX = (width - bodyWidth) / 2;
    const groupLeft = axisX + gap;
    const column = groupLeft + (groupWidth - contentWidth) / 2;
    const markerX = column + markerWidth / 2;
    const eventX = column + markerWidth + 2 * gap + eventWidth / 2;
    if (title) place(title, width / 2, padding + title.height / 2);

    let y = top;
    for (const section of sections) {
      const groupTop = y;
      y += inset;
      if (section.title) y += section.title.height + (section.periods.length ? gap : 0);
      for (const [index, { marker, events, eventsHeight }] of section.periods.entries()) {
        if (index) y += gap;
        const mark = place({ ...marker, width: markerWidth }, markerX, y + marker.height / 2);
        leader(point(axisX, mark.y), leftOf(mark));
        const first = stack(events, eventX, y);
        if (first) {
          const elbow = column + markerWidth + gap;
          leader(rightOf(mark), point(elbow, mark.y), point(elbow, first.y), leftOf(first));
        }
        y += Math.max(marker.height, eventsHeight);
      }
      y += inset;
      frame(section.title, groupLeft, groupTop, groupWidth, y - groupTop);
      y += gap;
    }

    paths.unshift({
      points: [point(axisX, top), point(axisX, y - gap)],
      arrow: true,
    });
    return { width, height: y - gap + padding };
  }

  const size = diagram.direction === "LR" ? horizontal() : vertical();
  return { ...size, boxes, paths, frames };
}
