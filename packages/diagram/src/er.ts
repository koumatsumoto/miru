import { diagramLimits } from "./limits.ts";
import { edgeBudget, noConfiguration, remember } from "./syntax.ts";

export type ErCardinality = "one" | "zero-or-one" | "one-or-many" | "zero-or-many";
export type ErKey = "PK" | "FK" | "UK";

export type ErAttribute = {
  type: string;
  name: string;
  keys: ErKey[];
  comment?: string;
};

export type ErEntity = {
  id: string;
  label: string;
  attributes: ErAttribute[];
};

export type ErRelationship = {
  from: string;
  to: string;
  fromCardinality: ErCardinality;
  toCardinality: ErCardinality;
  identifying: boolean;
  label: string;
};

export type Er = {
  kind: "er";
  direction: "TB" | "BT" | "LR" | "RL";
  entities: ErEntity[];
  relationships: ErRelationship[];
};

type DraftEntity = Omit<ErEntity, "label"> & { alias?: string };

const nameWord = /[\p{L}\p{N}_][-.\p{L}\p{M}\p{N}_]*/uy;
const attributeWord = /[\p{L}_][-.,()\p{L}\p{M}\p{N}_[\]]*/uy;
const keyWord = /(?:PK|FK|UK)(?=$|[ \t,}"%])/iy;
const reserved =
  /^(?:erDiagram|direction|style|classDef|class|subgraph|end|title|accTitle|accDescr)$/iu;

const leftMarks: ReadonlyArray<readonly [string, ErCardinality]> = [
  ["||", "one"],
  ["|o", "zero-or-one"],
  ["}|", "one-or-many"],
  ["}o", "zero-or-many"],
];
const rightMarks: ReadonlyArray<readonly [string, ErCardinality]> = [
  ["||", "one"],
  ["o|", "zero-or-one"],
  ["|{", "one-or-many"],
  ["o{", "zero-or-many"],
];

function invalid(line: number): never {
  throw new Error("対応していないMermaid構文です（" + line + "行目）。");
}

// Unlike the flowchart cursor, ER uses braces both in attributes and in
// cardinality markers. Consume them in the current grammar context.
function erRow(text: string, line: number) {
  let at = 0;
  function peek() {
    while (text[at] === " " || text[at] === "\t") at++;
    return text[at];
  }
  function take(value: string) {
    peek();
    if (!text.startsWith(value, at)) return false;
    at += value.length;
    return true;
  }
  function match(pattern: RegExp) {
    peek();
    pattern.lastIndex = at;
    const token = pattern.exec(text);
    if (!token) return;
    at = pattern.lastIndex;
    return token[0];
  }
  function word(pattern: RegExp) {
    return match(pattern) ?? invalid(line);
  }
  function end() {
    if (!peek()) return true;
    if (!text.startsWith("%%", at)) return false;
    if (/^%%[ \t]*\{/u.test(text.slice(at))) throw new Error(noConfiguration);
    return true;
  }
  function quoted() {
    if (!take('"')) return invalid(line);
    const closing = text.indexOf('"', at);
    if (closing === -1) return invalid(line);
    const value = text.slice(at, closing);
    at = closing + 1;
    // Rich label syntax is outside the ER subset. Values that remain are text.
    if (/<\/?[A-Za-z][^<>]*>|^\s*\x60[\s\S]*\x60\s*$/u.test(value)) return invalid(line);
    return value;
  }
  function label() {
    const value = peek() === '"' ? quoted() : word(nameWord);
    return value.trim() ? value : invalid(line);
  }
  return { peek, take, match, word, end, quoted, label };
}

type ErRow = ReturnType<typeof erRow>;

function entityId(input: ErRow, line: number) {
  const quoted = input.peek() === '"';
  const id = input.label();
  return !quoted && reserved.test(id) ? invalid(line) : id;
}

function cardinality(input: ErRow, options: ReadonlyArray<readonly [string, ErCardinality]>) {
  return options.find(
    ([token]) => input.take(token) || (token.includes("o") && input.take(token.toUpperCase())),
  )?.[1];
}

function attribute(input: ErRow, line: number): ErAttribute {
  const type = input.word(attributeWord) + (input.take("?") ? "?" : "");
  const primary = input.take("*");
  const name = input.word(attributeWord);
  const keys: ErKey[] = [];
  let key = input.match(keyWord);
  if (key !== undefined) {
    for (;;) {
      const upper = key.toUpperCase();
      if (upper !== "PK" && upper !== "FK" && upper !== "UK") return invalid(line);
      keys.push(upper);
      if (!input.take(",")) break;
      key = input.word(keyWord);
    }
  }
  if (primary && !keys.includes("PK")) keys.unshift("PK");
  const comment = input.peek() === '"' ? input.quoted() : undefined;
  return { type, name, keys, ...(comment === undefined ? {} : { comment }) };
}

// The public parser checks source length and physical-line limits before
// giving uninterrupted rows to the ER body.
export function erBody() {
  let direction: Er["direction"] = "TB";
  let block: { entity: DraftEntity; line: number } | undefined;
  let attributeCount = 0;
  const entities = new Map<string, DraftEntity>();
  const relationships: ErRelationship[] = [];

  function entity(id: string, alias?: string) {
    let value = entities.get(id);
    if (!value) {
      value = { id, attributes: [] };
      remember(entities, value, false);
    }
    // A declaration can add an alias after an earlier relationship.
    if (alias !== undefined) value.alias ??= alias;
    return value;
  }

  function attributes(input: ErRow, number: number) {
    while (!input.end()) {
      if (input.take("}")) {
        block = undefined;
        if (!input.end()) return invalid(number);
        return;
      }
      if (attributeCount >= diagramLimits.sourceLines)
        throw new Error("Mermaidの属性は200件までです（" + number + "行目）。");
      if (!block) return invalid(number);
      block.entity.attributes.push(attribute(input, number));
      attributeCount++;
    }
  }

  function line(text: string, number: number) {
    const input = erRow(text, number);
    if (input.end()) return;
    if (block) return attributes(input, number);

    const quoted = input.peek() === '"';
    const from = input.label();
    if (!quoted && from.toLowerCase() === "direction") {
      const next = input.word(nameWord).toUpperCase();
      if ((next !== "TB" && next !== "BT" && next !== "LR" && next !== "RL") || !input.end())
        return invalid(number);
      direction = next;
      return;
    }
    if (!quoted && reserved.test(from)) return invalid(number);

    const fromCardinality = cardinality(input, leftMarks);
    if (fromCardinality) {
      edgeBudget(relationships.length + 1);
      const identifying = input.take("--");
      if (!identifying && !input.take("..")) return invalid(number);
      const toCardinality = cardinality(input, rightMarks);
      if (!toCardinality) return invalid(number);
      const to = entityId(input, number);
      if (!input.take(":")) return invalid(number);
      const label = input.label();
      if (!input.end()) return invalid(number);
      entity(from);
      entity(to);
      relationships.push({ from, to, fromCardinality, toCardinality, identifying, label });
      return;
    }

    let alias: string | undefined;
    if (input.take("[")) {
      alias = input.label();
      if (!input.take("]")) return invalid(number);
    }
    if (input.take("{")) {
      block = { entity: entity(from, alias), line: number };
      return attributes(input, number);
    }
    if (!input.end()) return invalid(number);
    entity(from, alias);
  }

  function diagram(): Er | undefined {
    if (block) return invalid(block.line);
    if (!entities.size) return;
    return {
      kind: "er",
      direction,
      entities: Array.from(entities.values(), ({ id, alias, attributes }) => ({
        id,
        label: alias ?? id,
        attributes,
      })),
      relationships,
    };
  }

  return { line, diagram };
}
