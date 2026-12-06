import { diagramLimits } from "./limits.ts";
import { diagramComment, edgeBudget, rejectAt, remember, row, type Row } from "./syntax.ts";

export type ClassVisibility = "+" | "-" | "#" | "~";

export type ClassMember = {
  text: string;
  visibility?: ClassVisibility;
};

export type ClassNode = {
  id: string;
  label: string;
  attributes: ClassMember[];
  operations: ClassMember[];
};

export type ClassMarker = "triangle" | "arrow" | "composition" | "aggregation";

export type ClassRelationship = {
  from: string;
  to: string;
  fromMarker?: ClassMarker;
  toMarker?: ClassMarker;
  fromMultiplicity?: string;
  toMultiplicity?: string;
  stroke: "solid" | "dashed";
  label?: string;
};

export type ClassDiagram = {
  kind: "class";
  direction: "TB" | "BT" | "LR" | "RL";
  classes: ClassNode[];
  relationships: ClassRelationship[];
};

const idWord = /[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*(?:[.-][\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)*/uy;
const reserved =
  /^(?:classDiagram(?:-v2)?|class|namespace|direction|style|classDef|cssClass|click|call|href|callback|link|note|accTitle|accDescr)$/u;
const leftAggregation = /o(?=[ \t]*(?:--|\.\.))/y;
const rightAggregation = /o(?=$|[ \t:"\x60]|%%)/y;

function visibleText(value: string, line: number) {
  if (!value.trim() || /<\/?[A-Za-z][^<>]*>|^\s*\x60[\s\S]*\x60\s*$/u.test(value))
    return rejectAt(line);
  return value;
}

// Delimiters inside quotes are text. Outside quotes, a comment ends the row
// and a semicolon would introduce a statement this subset does not support.
function withoutComment(source: string, line: number) {
  let quote: string | undefined;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "\x60") quote = char;
    else if (diagramComment(source, i, line)) return source.slice(0, i);
    else if (char === ";") return rejectAt(line);
  }
  if (quote) return rejectAt(line);
  return source;
}

function quoted(input: Row, delimiter = '"') {
  return visibleText(input.literal(delimiter), input.number);
}

function identifier(input: Row) {
  if (input.peek() === "\x60") return quoted(input, "\x60");
  const id = input.optionalName(idWord);
  return !id || reserved.test(id) ? input.invalid() : id;
}

function marker(input: Row, side: "left" | "right"): ClassMarker | undefined {
  if (input.take(side === "left" ? "<|" : "|>")) return "triangle";
  if (input.take("*")) return "composition";
  if (input.optionalName(side === "left" ? leftAggregation : rightAggregation))
    return "aggregation";
  if (input.take(side === "left" ? "<" : ">")) return "arrow";
  return undefined;
}

function member(source: string, line: number): { value: ClassMember; operation: boolean } {
  const text = visibleText(source.trim(), line);
  const prefix = text[0];
  const visibility =
    prefix === "+" || prefix === "-" || prefix === "#" || prefix === "~" ? prefix : undefined;
  const content = visibility ? text.slice(1).trimStart() : text;
  // An annotation is not a member. Do not make a stereotype look like a field.
  if (!/^[\p{L}\p{N}_\x60]/u.test(content)) return rejectAt(line);
  let parentheses = 0;
  let operation = false;
  let quote: string | undefined;
  for (const char of content) {
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "\x60") quote = char;
    else if (char === "{" || char === "}") return rejectAt(line);
    else if (char === "(") {
      parentheses++;
      operation = true;
    } else if (char === ")") {
      if (!parentheses) return rejectAt(line);
      parentheses--;
    }
  }
  if (parentheses) return rejectAt(line);
  return { value: { text, ...(visibility === undefined ? {} : { visibility }) }, operation };
}

export function classBody() {
  let direction: ClassDiagram["direction"] = "TB";
  let block: { node: ClassNode; line: number } | undefined;
  let memberCount = 0;
  const classes = new Map<string, ClassNode>();
  const relationships: ClassRelationship[] = [];

  function record(id: string, number: number) {
    const existing = classes.get(id);
    if (existing) return existing;
    const node: ClassNode = { id, label: id, attributes: [], operations: [] };
    remember(classes, node, false, number);
    return node;
  }

  function append(node: ClassNode, source: string, line: number) {
    if (memberCount >= diagramLimits.sourceLines)
      throw new Error("Mermaidのメンバーは200件までです（" + line + "行目）。");
    const { value, operation } = member(source, line);
    (operation ? node.operations : node.attributes).push(value);
    memberCount++;
  }

  function members(current: { node: ClassNode; line: number }, source: string, number: number) {
    // Quotes have already been balanced and comments removed. A closing brace
    // inside a quoted member cannot be the last non-space character on the row.
    const text = source.trimEnd();
    const closesBlock = text.endsWith("}");
    const value = closesBlock ? text.slice(0, -1) : text;
    if (value.trim()) append(current.node, value, number);
    if (closesBlock) block = undefined;
  }

  function line(source: string, number: number) {
    const text = withoutComment(source, number);
    if (!text.trim()) return;
    if (block) return members(block, text, number);

    const input = row(text, number);
    const literal = input.peek() === "\x60";
    const first = literal ? quoted(input, "\x60") : input.optionalName(idWord);
    if (!first) return rejectAt(number);
    if (!literal && first === "direction") {
      const next = input.optionalName(idWord)?.toUpperCase();
      if ((next !== "TB" && next !== "BT" && next !== "LR" && next !== "RL") || input.peek())
        return rejectAt(number);
      direction = next;
      return;
    }

    if (!literal && first === "class") {
      const node = record(identifier(input), number);
      if (input.take("[")) {
        node.label = quoted(input);
        if (!input.take("]")) return rejectAt(number);
      }
      if (input.take("{")) {
        block = { node, line: number };
        return members(block, input.rest(), number);
      }
      if (input.peek()) return rejectAt(number);
      return;
    }

    if (!literal && reserved.test(first)) return rejectAt(number);
    if (input.take(":")) return append(record(first, number), input.rest(), number);
    const fromMultiplicity = input.peek() === '"' ? quoted(input) : undefined;
    const fromMarker = marker(input, "left");
    const stroke = input.take("--") ? "solid" : input.take("..") ? "dashed" : undefined;
    if (!stroke) return rejectAt(number);
    edgeBudget(relationships.length + 1, number);
    const toMarker = marker(input, "right");
    const toMultiplicity = input.peek() === '"' ? quoted(input) : undefined;
    const to = identifier(input);
    const label = input.take(":")
      ? input.peek() === '"'
        ? quoted(input)
        : visibleText(input.rest(), number)
      : undefined;
    if (input.peek()) return rejectAt(number);
    record(first, number);
    record(to, number);
    relationships.push({
      from: first,
      to,
      stroke,
      ...(fromMarker === undefined ? {} : { fromMarker }),
      ...(toMarker === undefined ? {} : { toMarker }),
      ...(fromMultiplicity === undefined ? {} : { fromMultiplicity }),
      ...(toMultiplicity === undefined ? {} : { toMultiplicity }),
      ...(label === undefined ? {} : { label }),
    });
  }

  function diagram(): ClassDiagram | undefined {
    if (block) return rejectAt(block.line);
    if (!classes.size) return;
    return { kind: "class", direction, classes: [...classes.values()], relationships };
  }

  return { line, diagram };
}
