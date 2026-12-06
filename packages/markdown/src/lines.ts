import type { CodeBlock, Range, SourceSegment } from "./ast.ts";

export const trimIndent = (text: string) => text.replace(/^[ \t]+/u, "");
export const trimLineEnd = (text: string) => text.replace(/[ \t]+$/u, "");

export interface Line {
  text: string;
  start: number;
  end: number;
  after: number;
  prefix: number;
  column: number;
  lazy?: boolean;
}

export function linesOf(source: string): Line[] {
  const result: Line[] = [];
  // The signature is not Markdown syntax, but offsets still refer to the full source.
  let start = Number(source.charCodeAt(0) === 0xfeff);
  for (const match of source.matchAll(/\r\n|[\r\n]/gu)) {
    const end = match.index;
    result.push({
      text: source.slice(start, end).replaceAll("\0", "\uFFFD"),
      start,
      end,
      after: end + match[0].length,
      prefix: 0,
      column: 0,
    });
    start = end + match[0].length;
  }
  if (start < source.length)
    result.push({
      text: source.slice(start).replaceAll("\0", "\uFFFD"),
      start,
      end: source.length,
      after: source.length,
      prefix: 0,
      column: 0,
    });
  return result;
}

// While any virtual columns remain, their original position is the same tab.
export function sourceOffset(line: Line, units: number) {
  return line.start + (units < line.prefix ? 0 : units - line.prefix + Number(line.prefix > 0));
}

export function sliceLine(line: Line, units: number): Line {
  if (units === 0) return line;
  let column = line.column;
  for (const character of line.text.slice(0, units))
    column += character === "\t" ? 4 - (column % 4) : 1;
  return {
    ...line,
    text: line.text.slice(units),
    start: sourceOffset(line, units),
    prefix: Math.max(0, line.prefix - units),
    column,
  };
}

export function indent(line: Line): number {
  let column = line.column;
  for (const character of line.text) {
    if (character === " ") column++;
    else if (character === "\t") column += 4 - (column % 4);
    else break;
  }
  return column - line.column;
}

export function removeIndent(line: Line, width: number): Line {
  let left = width;
  for (let i = 0; i < line.text.length; i++) {
    const char = line.text[i];
    if ((char !== " " && char !== "\t") || left === 0) return sliceLine(line, i);
    const columns = char === "\t" ? 4 - ((line.column + width - left) % 4) : 1;
    if (columns > left) {
      const tail = sliceLine(line, i + 1);
      return {
        ...tail,
        start: tail.start - 1,
        text: " ".repeat(columns - left) + tail.text,
        prefix: columns - left,
        column: line.column + width,
      };
    }
    left -= columns;
  }
  return sliceLine(line, line.text.length);
}

export function lineRange(lines: readonly Line[]): Range {
  return { from: lines[0]?.start ?? 0, to: lines.at(-1)?.after ?? 0 };
}

// A half-consumed tab belongs to the container prefix rather than the heading text.
export function lineContentRanges(lines: readonly Line[]): Range[] {
  const result: Range[] = [];
  for (const line of lines) {
    const from = sourceOffset(line, line.prefix);
    if (from >= line.after) continue;
    const previous = result.at(-1);
    if (previous?.to === from) previous.to = line.after;
    else result.push({ from, to: line.after });
  }
  return result;
}

export function mapped(lines: readonly Line[], finalBreak = false) {
  const parts: string[] = [];
  const sourceMap: SourceSegment[] = [];
  let cursor = 0;
  function add(text: string, from: number, to: number) {
    if (!text) return;
    sourceMap.push({ from, to, valueFrom: cursor, valueTo: cursor + text.length });
    parts.push(text);
    cursor += text.length;
  }
  for (const [i, line] of lines.entries()) {
    add(line.text.slice(0, line.prefix), line.start, line.start + 1);
    add(
      line.text.slice(line.prefix),
      line.start + (line.prefix ? 1 : 0),
      line.start + line.text.length - line.prefix + (line.prefix ? 1 : 0),
    );
    if (i + 1 < lines.length || finalBreak) add("\n", line.end, line.after);
  }
  return { value: parts.join(""), sourceMap };
}

// The segments are sorted and contiguous in projected-value order.
function firstOverlap(map: readonly SourceSegment[], from: number) {
  let low = 0;
  let high = map.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (map[mid].valueTo <= from) low = mid + 1;
    else high = mid;
  }
  return low;
}
function sourceSlice(part: SourceSegment, start: number, end: number): Range {
  if (part.to - part.from !== part.valueTo - part.valueFrom)
    return { from: part.from, to: part.to };
  return {
    from: part.from + start - part.valueFrom,
    to: part.to - part.valueTo + end,
  };
}

export function subsections(
  map: readonly SourceSegment[],
  from: number,
  to: number,
): SourceSegment[] {
  if (from >= to) return [];
  const out: SourceSegment[] = [];
  for (let i = firstOverlap(map, from); i < map.length && map[i].valueFrom < to; i++) {
    const part = map[i];
    const start = Math.max(from, part.valueFrom);
    const end = Math.min(to, part.valueTo);
    out.push({
      ...sourceSlice(part, start, end),
      valueFrom: start - from,
      valueTo: end - from,
    });
  }
  return out;
}

export function originalRanges(map: readonly SourceSegment[], from: number, to: number): Range[] {
  if (from >= to) return [];
  const out: Range[] = [];
  for (let i = firstOverlap(map, from); i < map.length && map[i].valueFrom < to; i++) {
    const part = map[i];
    // A synthesized line break at EOF has no source bytes.
    if (part.from !== part.to)
      out.push(sourceSlice(part, Math.max(from, part.valueFrom), Math.min(to, part.valueTo)));
  }
  return out;
}

function joinOriginalCode(block: CodeBlock, source: string, projected?: SourceSegment[]) {
  let offset = 0;
  return block.sourceMap
    .map(({ from, to, valueFrom, valueTo }) => {
      if (from === to) return "";
      const value = block.value.slice(valueFrom, valueTo);
      const text =
        (/^ *$/u.test(value) && valueTo - valueFrom !== to - from) ||
        (value === " " && source[from] === "\t")
          ? value
          : source.slice(from, to);
      if (projected) {
        projected.push({ from, to, valueFrom: offset, valueTo: offset + text.length });
        offset += text.length;
      }
      return text;
    })
    .join("");
}

/** Recover code from its source map without virtual EOF text or lost line endings. */
export function originalCodeText(block: CodeBlock, source: string) {
  return joinOriginalCode(block, source);
}

/** Recover code and map ranges in that original (not normalized) value. */
export function originalCodeWithMap(block: CodeBlock, source: string) {
  const sourceMap: SourceSegment[] = [];
  const value = joinOriginalCode(block, source, sourceMap);
  return { value, sourceMap };
}
