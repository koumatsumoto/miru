import { diagramLimits } from "./limits.ts";
import { edgeBudget, rejectAt, remember, row, type Row } from "./syntax.ts";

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

function quoted(input: Row) {
  const value = input.literal();
  // Rich label syntax is outside the ER subset. Values that remain are text.
  if (/<\/?[A-Za-z][^<>]*>|^\s*\x60[\s\S]*\x60\s*$/u.test(value)) return input.invalid();
  return value;
}

function label(input: Row) {
  const value = input.peek() === '"' ? quoted(input) : input.name(nameWord);
  return value.trim() ? value : input.invalid();
}

function entityId(input: Row) {
  const isQuoted = input.peek() === '"';
  const id = label(input);
  return !isQuoted && reserved.test(id) ? input.invalid() : id;
}

function cardinality(input: Row, options: ReadonlyArray<readonly [string, ErCardinality]>) {
  return options.find(
    ([token]) => input.take(token) || (token.includes("o") && input.take(token.toUpperCase())),
  )?.[1];
}

function attribute(input: Row): ErAttribute {
  const type = input.name(attributeWord) + (input.take("?") ? "?" : "");
  const primary = input.take("*");
  const name = input.name(attributeWord);
  const keys: ErKey[] = [];
  let key = input.optionalName(keyWord);
  if (key !== undefined) {
    for (;;) {
      const upper = key.toUpperCase();
      if (upper !== "PK" && upper !== "FK" && upper !== "UK") return input.invalid();
      keys.push(upper);
      if (!input.take(",")) break;
      key = input.name(keyWord);
    }
  }
  if (primary && !keys.includes("PK")) keys.unshift("PK");
  const comment = input.peek() === '"' ? quoted(input) : undefined;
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

  function entity(id: string, number: number, alias?: string) {
    let value = entities.get(id);
    if (!value) {
      value = { id, attributes: [] };
      remember(entities, value, false, number);
    }
    // A declaration can add an alias after an earlier relationship.
    if (alias !== undefined) value.alias ??= alias;
    return value;
  }

  function attributes(input: Row, number: number) {
    while (!input.end()) {
      if (input.take("}")) {
        block = undefined;
        if (!input.end()) return rejectAt(number);
        return;
      }
      if (attributeCount >= diagramLimits.sourceLines)
        throw new Error("Mermaidの属性は200件までです（" + number + "行目）。");
      if (!block) return rejectAt(number);
      block.entity.attributes.push(attribute(input));
      attributeCount++;
    }
  }

  function line(text: string, number: number) {
    const input = row(text, number);
    if (input.end()) return;
    if (block) return attributes(input, number);

    const isQuoted = input.peek() === '"';
    const from = label(input);
    if (!isQuoted && from.toLowerCase() === "direction") {
      const next = input.name(nameWord).toUpperCase();
      if ((next !== "TB" && next !== "BT" && next !== "LR" && next !== "RL") || !input.end())
        return rejectAt(number);
      direction = next;
      return;
    }
    if (!isQuoted && reserved.test(from)) return rejectAt(number);

    const fromCardinality = cardinality(input, leftMarks);
    if (fromCardinality) {
      edgeBudget(relationships.length + 1, number);
      const identifying = input.take("--");
      if (!identifying && !input.take("..")) return rejectAt(number);
      const toCardinality = cardinality(input, rightMarks);
      if (!toCardinality) return rejectAt(number);
      const to = entityId(input);
      if (!input.take(":")) return rejectAt(number);
      const role = label(input);
      if (!input.end()) return rejectAt(number);
      entity(from, number);
      entity(to, number);
      relationships.push({ from, to, fromCardinality, toCardinality, identifying, label: role });
      return;
    }

    let alias: string | undefined;
    if (input.take("[")) {
      alias = label(input);
      if (!input.take("]")) return rejectAt(number);
    }
    if (input.take("{")) {
      block = { entity: entity(from, number, alias), line: number };
      return attributes(input, number);
    }
    if (!input.end()) return rejectAt(number);
    entity(from, number, alias);
  }

  function diagram(): Er | undefined {
    if (block) return rejectAt(block.line);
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
