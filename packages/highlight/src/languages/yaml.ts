import type { Language, ScanContext, TokenKind } from "../index.ts";

type Line = { row: number; start: number; first: number; end: number; indent: number };
type Flow = { close: "]" | "}"; key: boolean };

const space = (char: string | undefined) => char === " " || char === "\t";
const flowMarks = new Set(["[", "]", "{", "}", ","]);
const coreLiteral = /^(?:null|Null|NULL|~|true|True|TRUE|false|False|FALSE)$/u;
const coreNumber =
  /^(?:[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?|0o[0-7]+|0x[0-9a-fA-F]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/u;
const scalarHeader = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/u;

function skipSpace(source: string, at: number, end: number) {
  while (at < end && space(source[at])) at++;
  return at;
}
function trimSpace(source: string, at: number, end: number) {
  while (end > at && space(source[end - 1])) end--;
  return end;
}
function nextLineStart(source: string, end: number) {
  return end + (source.startsWith("\r\n", end) ? 2 : 1);
}
function physicalLines(source: string): Line[] {
  const lines: Line[] = [];
  for (let offset = 0; offset < source.length;) {
    const start = offset + Number(source[offset] === "\uFEFF");
    let end = start;
    while (end < source.length && source[end] !== "\r" && source[end] !== "\n") end++;
    let spaces = start;
    while (spaces < end && source[spaces] === " ") spaces++;
    lines.push({
      row: lines.length,
      start,
      first: skipSpace(source, spaces, end),
      end,
      indent: spaces - start,
    });
    offset = nextLineStart(source, end);
  }
  return lines;
}
function separated(source: string, at: number, end: number) {
  return at >= end || space(source[at]);
}
function documentMarker(source: string, line: Line) {
  return (
    line.first === line.start &&
    (source.startsWith("---", line.first) || source.startsWith("...", line.first)) &&
    separated(source, line.first + 3, line.end)
  );
}
function colon(source: string, at: number, end: number, inFlow: boolean, adjacent = false) {
  return (
    at < end &&
    source[at] === ":" &&
    (separated(source, at + 1, end) ||
      (inFlow && (adjacent || flowMarks.has(source.charAt(at + 1)))))
  );
}
function plainContinuationEnd(
  source: string,
  line: Line,
  floor: number,
  inFlow: boolean,
  explicitKey: boolean,
) {
  const { first, end, indent } = line;
  const c = source.charAt(first);
  // After a plain scalar has begun, the grammar is plain-char, not plain-first.
  if (indent <= floor || documentMarker(source, line) || c === "#" || (inFlow && flowMarks.has(c)))
    return undefined;
  for (let at = first; at < end; at++) {
    if (
      (inFlow && flowMarks.has(source.charAt(at))) ||
      (source[at] === "#" && space(source[at - 1]))
    )
      return at;
    if (colon(source, at, end, inFlow)) return inFlow && explicitKey && at > first ? at : undefined;
  }
  return end;
}
function quoteEnd(source: string, lines: Line[], line: Line, at: number, floor: number) {
  const quote = source[at++];
  for (;;) {
    const { end } = line;
    for (; at < end; at++) {
      const c = source[at];
      if (quote === '"' && c === "\\") at++;
      else if (c === quote) {
        if (quote === "'" && at + 1 < end && source[at + 1] === "'") at++;
        else return { line, end: at + 1, closed: true };
      }
    }
    const next = lines[line.row + 1];
    const rawStart = nextLineStart(source, end);
    // A broken quote may color its own continuation, not a dedented neighbor or a new document.
    // Inside a quote the BOM is content, so a marker after it is not at column zero.
    if (
      !next ||
      (next.start === rawStart && documentMarker(source, next)) ||
      (next.first !== next.end && next.indent <= floor)
    )
      return { line, end, closed: false };
    line = next;
    at = rawStart;
  }
}
function propertyEnd(source: string, start: number, end: number) {
  let at = start + 1;
  if (source[start] === "!" && source[at] === "<") {
    let tag = at + 1;
    while (tag < end && !space(source[tag]) && source[tag] !== ">") tag++;
    if (tag < end && source[tag] === ">") return tag + 1;
  }
  while (at < end && !space(source[at]) && !flowMarks.has(source.charAt(at))) at++;
  return at;
}

function scan({ source, emit }: ScanContext) {
  const lines = physicalLines(source);
  const flow: Flow[] = [];
  let flowFloor = -1;
  let atDocumentStart = true;
  let pending: { floor: number; tagged: boolean; explicitKey?: boolean } | undefined;
  let block: { floor: number; indent: number | undefined } | undefined;
  for (let row = 0; ; row++) {
    let line = lines[row];
    if (!line) break;
    const boundary = documentMarker(source, line);
    if (block) {
      // Only spaces are indentation. A tab is content even when the rest of the
      // line is blank, and can establish the scalar's indentation on its own.
      const spacesOnly = line.start + line.indent === line.end;
      if (spacesOnly && block.indent === undefined) continue;
      if (!boundary && line.indent >= (block.indent ?? block.floor)) {
        block.indent ??= line.indent;
        const content = line.start + block.indent;
        if (content < line.end) emit(content, line.end, "string");
        continue;
      }
      if (spacesOnly) continue;
      block = undefined;
    }
    if (line.first === line.end) continue;

    if (source[line.first] === "#") {
      emit(line.first, line.end, "comment");
      continue;
    }

    let i = line.first;
    if (pending && line.indent <= pending.floor) pending = undefined;
    // A document root has no block parent, even on a line with leading spaces.
    let nodeFloor = pending?.floor ?? (atDocumentStart ? -1 : line.indent - 1);
    let explicitKey = pending?.explicitKey ?? false;
    let tagged = pending?.tagged ?? false;

    if (boundary) {
      atDocumentStart = true;
      flow.length = 0;
      pending = undefined;
      nodeFloor = line.indent - 1;
      explicitKey = tagged = false;
      emit(i, i + 3, "marker");
      i += 3;
    } else if (
      line.first === line.start &&
      source[i] === "%" &&
      !separated(source, i + 1, line.end)
    ) {
      // Reserved directives have opaque parameters, not nodes in the document.
      let end = i + 1;
      while (end < line.end && !space(source[end])) end++;
      const yamlVersion = source.slice(i, end) === "%YAML";
      emit(i, end, "keyword");
      const value = skipSpace(source, end, line.end);
      let next = value;
      while (
        next < line.end &&
        !(source[next] === "#" && (next === value || space(source[next - 1])))
      )
        next++;
      const tail = trimSpace(source, value, next);
      if (tail > value) emit(value, tail, yamlVersion ? "number" : "string");
      if (next < line.end) emit(next, line.end, "comment");
      flow.length = 0;
      pending = undefined;
      continue;
    } else if (flow.length && line.indent <= flowFloor && source[i] !== flow.at(-1)?.close) {
      // A dedent out of an unfinished flow value resumes block highlighting.
      flow.length = 0;
    }

    // A block key can start with node properties, or be an alias followed by a separated colon.
    let keyColumn: number | undefined;
    // An implicit collection key in a block must start and finish on the same line.
    let flowKeyColumn: number | undefined;
    while ((i = skipSpace(source, i, line.end)) < line.end) {
      const column = keyColumn ?? i - line.start;
      keyColumn = undefined;
      const c = source[i];
      const collection = flow.at(-1);
      const inFlow = collection !== undefined;
      if (c === "#" && (i === line.first || space(source[i - 1]))) {
        emit(i, line.end, "comment");
        break;
      }
      atDocumentStart = false;
      if (c === "[" || c === "{") {
        if (!inFlow) {
          flowFloor = nodeFloor;
          flowKeyColumn = column;
        }
        flow.push({ close: c === "[" ? "]" : "}", key: c === "{" });
        explicitKey = tagged = false;
        pending = undefined;
        emit(i, ++i, "punctuation");
        continue;
      }
      if (collection && (c === "]" || c === "}" || c === ",")) {
        if (c === ",") collection.key = collection.close === "}";
        else if (flow.pop()?.close !== c) flow.length = 0;
        tagged = explicitKey = false;
        pending = undefined;
        emit(i, ++i, "punctuation");
        const next = skipSpace(source, i, line.end);
        if (c !== "," && colon(source, next, line.end, true, true)) {
          const parent = flow.at(-1);
          if (parent) parent.key = false;
          else if (flowKeyColumn !== undefined) {
            nodeFloor = flowKeyColumn;
            pending = { floor: nodeFloor, tagged: false };
          }
          emit(next, next + 1, "punctuation");
          i = next + 1;
        }
        continue;
      }
      if (
        (!inFlow && c === "-" && separated(source, i + 1, line.end)) ||
        (c === "?" && separated(source, i + 1, line.end)) ||
        colon(source, i, line.end, inFlow)
      ) {
        explicitKey = c === "?";
        if (collection && c === ":") collection.key = false;
        const floor = inFlow ? flowFloor : (nodeFloor = column);
        pending = inFlow && !explicitKey ? undefined : { floor, tagged: false, explicitKey };
        tagged = false;
        emit(i, ++i, "punctuation");
        continue;
      }
      if (c === "&" || c === "*" || c === "!") {
        const end = propertyEnd(source, i, line.end);
        if (end > i + 1 || c === "!") {
          emit(i, end, c === "!" ? "tag" : "attribute");
          if (c === "!") tagged = true;
          if (!inFlow) keyColumn = column;
          // Properties can occupy separate physical lines before their actual value.
          pending =
            c === "*" ? undefined : { floor: inFlow ? flowFloor : nodeFloor, tagged, explicitKey };
          i = end;
          continue;
        }
      }
      if (!inFlow && (c === "|" || c === ">")) {
        let end = i + 1;
        while (end < line.end && !space(source[end])) end++;
        const header = source.slice(i, end);
        const next = skipSpace(source, end, line.end);
        if (scalarHeader.test(header) && (next === line.end || source[next] === "#")) {
          const relative = /[1-9]/u.exec(header);
          block = {
            floor: nodeFloor + 1,
            indent: relative ? Math.max(0, nodeFloor) + Number(relative[0]) : undefined,
          };
          pending = undefined;
          emit(i, end, "marker");
          i = end;
          continue;
        }
      }

      const start = i;
      let quoted = false;
      let closed = true;
      if (c === '"' || c === "'") {
        const span = quoteEnd(source, lines, line, i, inFlow ? flowFloor : nodeFloor);
        quoted = true;
        closed = span.closed;
        i = span.end;
        line = span.line;
        row = line.row;
      } else {
        do i++;
        while (
          i < line.end &&
          !(source[i] === "#" && space(source[i - 1])) &&
          !colon(source, i, line.end, inFlow) &&
          !(inFlow && flowMarks.has(source.charAt(i)))
        );
      }
      const next = skipSpace(source, i, line.end);
      const key = closed && colon(source, next, line.end, inFlow, quoted);
      const startRow = row;
      // Blank folding belongs to the scalar only when followed by its content.
      if (!key && !quoted && i === line.end) {
        for (let candidate = row + 1; ; candidate++) {
          const nextLine = lines[candidate];
          if (!nextLine) break;
          if (nextLine.first === nextLine.end) continue;
          const continuation = plainContinuationEnd(
            source,
            nextLine,
            inFlow ? flowFloor : nodeFloor,
            inFlow,
            explicitKey,
          );
          if (continuation === undefined) break;
          row = candidate;
          line = nextLine;
          i = continuation;
          if (i < line.end) break; // Leave the closing delimiter or comment for the next token.
        }
      }
      const end = quoted ? i : trimSpace(source, start, i);
      const value = source.slice(start, end);
      const core = !quoted && !tagged && row === startRow;
      const kind: TokenKind =
        key || explicitKey || collection?.key
          ? "property"
          : core && coreLiteral.test(value)
            ? "literal"
            : core && coreNumber.test(value)
              ? "number"
              : "string";
      emit(start, end, kind);
      explicitKey = tagged = false;
      pending = undefined;
      if (key) {
        if (collection) collection.key = false;
        else {
          nodeFloor = column;
          pending = { floor: nodeFloor, tagged: false };
        }
        emit(next, next + 1, "punctuation");
        i = next + 1;
      }
    }
  }
}

export const yaml: Language = {
  id: "yaml",
  extensions: [".yaml", ".yml"],
  aliases: ["yml"],
  scan,
};
