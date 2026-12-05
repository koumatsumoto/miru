import { diagramLimits } from "./limits.ts";
import { edgeBudget, noConfiguration, remember } from "./syntax.ts";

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

function invalid(line: number): never {
  throw new Error("対応していないMermaid構文です（" + line + "行目）。");
}

function visibleText(value: string, line: number) {
  if (!value.trim() || /<\/?[A-Za-z][^<>]*>|^\s*\x60[\s\S]*\x60\s*$/u.test(value))
    return invalid(line);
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
    else if (source.startsWith("%%", i)) {
      if (/^%%[ \t]*\{/u.test(source.slice(i))) throw new Error(noConfiguration);
      return source.slice(0, i);
    } else if (char === ";") return invalid(line);
  }
  if (quote) return invalid(line);
  return source;
}

function classRow(source: string, number: number) {
  let at = 0;
  function peek() {
    while (source[at] === " " || source[at] === "\t") at++;
    return source[at];
  }
  function take(value: string) {
    peek();
    if (!source.startsWith(value, at)) return false;
    at += value.length;
    return true;
  }
  function match(pattern: RegExp) {
    peek();
    pattern.lastIndex = at;
    const token = pattern.exec(source);
    if (!token) return;
    at = pattern.lastIndex;
    return token[0];
  }
  function quoted(delimiter = '"') {
    if (!take(delimiter)) return invalid(number);
    const end = source.indexOf(delimiter, at);
    if (end === -1) return invalid(number);
    const value = visibleText(source.slice(at, end), number);
    at = end + 1;
    return value;
  }
  function rest() {
    peek();
    const value = source.slice(at).trimEnd();
    at = source.length;
    return value;
  }
  return { peek, take, match, quoted, rest };
}

type ClassRow = ReturnType<typeof classRow>;

function identifier(input: ClassRow, number: number) {
  if (input.peek() === "\x60") return input.quoted("\x60");
  const id = input.match(idWord);
  return !id || reserved.test(id) ? invalid(number) : id;
}

function marker(input: ClassRow, side: "left" | "right"): ClassMarker | undefined {
  if (input.take(side === "left" ? "<|" : "|>")) return "triangle";
  if (input.take("*")) return "composition";
  if (input.match(side === "left" ? leftAggregation : rightAggregation)) return "aggregation";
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
  if (!/^[\p{L}\p{N}_\x60]/u.test(content)) return invalid(line);
  let parentheses = 0;
  let operation = false;
  let quote: string | undefined;
  for (const char of content) {
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "\x60") quote = char;
    else if (char === "{" || char === "}") return invalid(line);
    else if (char === "(") {
      parentheses++;
      operation = true;
    } else if (char === ")") {
      if (!parentheses) return invalid(line);
      parentheses--;
    }
  }
  if (parentheses) return invalid(line);
  return { value: { text, ...(visibility === undefined ? {} : { visibility }) }, operation };
}

export function classBody() {
  let direction: ClassDiagram["direction"] = "TB";
  let block: { node: ClassNode; line: number } | undefined;
  let memberCount = 0;
  const classes = new Map<string, ClassNode>();
  const relationships: ClassRelationship[] = [];

  function record(id: string) {
    const existing = classes.get(id);
    if (existing) return existing;
    const node: ClassNode = { id, label: id, attributes: [], operations: [] };
    remember(classes, node, false);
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

    const input = classRow(text, number);
    const literal = input.peek() === "\x60";
    const first = literal ? input.quoted("\x60") : input.match(idWord);
    if (!first) return invalid(number);
    if (!literal && first === "direction") {
      const next = input.match(idWord)?.toUpperCase();
      if ((next !== "TB" && next !== "BT" && next !== "LR" && next !== "RL") || input.peek())
        return invalid(number);
      direction = next;
      return;
    }

    if (!literal && first === "class") {
      const node = record(identifier(input, number));
      if (input.take("[")) {
        node.label = input.quoted();
        if (!input.take("]")) return invalid(number);
      }
      if (input.take("{")) {
        block = { node, line: number };
        return members(block, input.rest(), number);
      }
      if (input.peek()) return invalid(number);
      return;
    }

    if (!literal && reserved.test(first)) return invalid(number);
    if (input.take(":")) return append(record(first), input.rest(), number);
    const fromMultiplicity = input.peek() === '"' ? input.quoted() : undefined;
    const fromMarker = marker(input, "left");
    const stroke = input.take("--") ? "solid" : input.take("..") ? "dashed" : undefined;
    if (!stroke) return invalid(number);
    edgeBudget(relationships.length + 1);
    const toMarker = marker(input, "right");
    const toMultiplicity = input.peek() === '"' ? input.quoted() : undefined;
    const to = identifier(input, number);
    const label = input.take(":")
      ? input.peek() === '"'
        ? input.quoted()
        : visibleText(input.rest(), number)
      : undefined;
    if (input.peek()) return invalid(number);
    record(first);
    record(to);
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
    if (block) return invalid(block.line);
    if (!classes.size) return;
    return { kind: "class", direction, classes: [...classes.values()], relationships };
  }

  return { line, diagram };
}
