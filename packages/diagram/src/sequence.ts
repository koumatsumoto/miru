import { diagramLimits } from "./limits.ts";
import { edgeBudget, remember, type Row } from "./syntax.ts";

export type Participant = { id: string; label: string };

export type Message = {
  from: string;
  to: string;
  label: string;
  style: "solid" | "dashed";
  number?: string;
};

type SequenceNote = {
  kind: "note";
  from: string;
  to: string;
  placement: "left" | "right" | "over";
  label: string;
};

type Frame = "alt" | "opt" | "loop";
type Activation = {
  kind: "activation";
  actor: string;
  change: "start" | "end";
  depth: number;
  inline?: true;
};

type Annotation =
  | SequenceNote
  | Activation
  | { kind: "open"; frame: Frame; label: string }
  | { kind: "else"; label: string }
  | { kind: "end" };

type LocatedAnnotation = Annotation & { afterMessages: number };

export type Sequence = {
  kind: "sequence";
  participants: Participant[];
  messages: Message[];
  annotations?: LocatedAnnotation[];
};

const nestingLimit = 16;

function note(input: Row): SequenceNote {
  const placement = input.name().toLowerCase();
  if (placement === "left" || placement === "right") {
    if (input.name().toLowerCase() !== "of") return input.invalid();
  } else if (placement !== "over") return input.invalid();
  const from = input.name();
  const to = placement === "over" && input.take(",") ? input.name() : from;
  if (!input.take(":")) return input.invalid();
  return { kind: "note", from, to, placement, label: input.message() };
}

function hundredths(value: string, input: Row) {
  if (!/^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$/u.test(value)) return input.invalid();
  const [whole, fraction = ""] = value.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(result)) return input.invalid();
  return result;
}

function numberLabel(value: number) {
  const whole = String(Math.floor(value / 100));
  const fraction = value % 100;
  return fraction ? whole + "." + String(fraction).padStart(2, "0").replace(/0$/u, "") : whole;
}

export function sequenceBody() {
  const participants = new Map<string, Participant>();
  const messages: Message[] = [];
  const annotations: LocatedAnnotation[] = [];
  const frames: { kind: Frame; row: number }[] = [];
  const active = new Map<string, number>();
  const activationRows = new Map<string, number>();
  let standalone = 0;
  let showNumbers = false;
  let nextNumber: number | undefined = 100;
  let increment = 100;

  function recordParticipant(id: string, number: number, alias?: string) {
    remember(participants, { id, label: alias ?? id }, alias !== undefined, number);
  }

  function autonumber(input: Row) {
    if (input.peek() === '"') return input.invalid();
    const args = input.alias();
    showNumbers = args.toLowerCase() !== "off";
    if (!args || !showNumbers) return;
    const [start, step = "1", extra] = args.split(/[ \t]+/u);
    if (start === undefined || extra !== undefined) return input.invalid();
    // As in Mermaid, zero leaves the corresponding value unchanged.
    nextNumber = hundredths(start, input) || nextNumber;
    increment = hundredths(step, input) || increment;
  }

  function record(input: Row, annotation: Annotation) {
    if (annotation.kind !== "activation" || !annotation.inline) {
      if (standalone >= diagramLimits.sourceLines)
        return input.invalid("Mermaidの注釈・活性・区画は200件までです");
      standalone++;
    }
    annotations.push({ ...annotation, afterMessages: messages.length });
  }

  function activate(input: Row, actor: string, change: Activation["change"], inline?: true) {
    const previous = active.get(actor) ?? 0;
    if (change === "end" && !previous) return input.invalid("非活性の参加者は非活性化できません");
    if (change === "start" && previous >= nestingLimit)
      return input.invalid("Mermaidの活性は16段までです");
    const depth = previous + (change === "start" ? 1 : 0);
    active.set(actor, change === "start" ? depth : depth - 1);
    if (!activationRows.has(actor)) activationRows.set(actor, input.number);
    record(input, { kind: "activation", actor, change, depth, ...(inline ? { inline } : {}) });
  }

  function statement(input: Row) {
    const from = input.name();
    const style = input.take("-->>") ? "dashed" : input.take("->>") ? "solid" : undefined;
    if (style) {
      edgeBudget(messages.length + 1, input.number);
      const change = input.take("+") ? "start" : input.take("-") ? "end" : undefined;
      const to = input.name();
      if (!input.take(":")) return input.invalid();
      const ordinal = showNumbers ? nextNumber : undefined;
      if (showNumbers && ordinal === undefined)
        return input.invalid("シーケンス図の連番が上限を超えています");
      const label = input.message();
      recordParticipant(from, input.number);
      recordParticipant(to, input.number);
      const message: Message = { from, to, label, style };
      if (ordinal !== undefined) message.number = numberLabel(ordinal);
      // Count while hidden, but do not carry an imprecise number. Once the
      // positive step exceeds the range, only an explicit start can reset it.
      if (nextNumber !== undefined) {
        const advanced = nextNumber + increment;
        nextNumber = Number.isSafeInteger(advanced) ? advanced : undefined;
      }
      messages.push(message);
      if (change) activate(input, change === "start" ? to : from, change, true);
      return;
    }

    const keyword = from.toLowerCase();
    switch (keyword) {
      case "note": {
        const value = note(input);
        recordParticipant(value.from, input.number);
        recordParticipant(value.to, input.number);
        return record(input, value);
      }
      case "autonumber":
        return autonumber(input);
      case "activate":
      case "deactivate":
        return activate(input, input.name(), keyword === "activate" ? "start" : "end");
      case "alt":
      case "opt":
      case "loop": {
        if (frames.length >= nestingLimit) return input.invalid("Mermaidの区画は16段までです");
        frames.push({ kind: keyword, row: input.number });
        return record(input, { kind: "open", frame: keyword, label: input.message(true) });
      }
      case "else":
        if (frames.at(-1)?.kind !== "alt") return input.invalid("elseには対応するaltが必要です");
        return record(input, { kind: "else", label: input.message(true) });
      case "end":
        if (!frames.pop()) return input.invalid("endには対応する区画が必要です");
        return record(input, { kind: "end" });
    }

    if (keyword !== "participant" && keyword !== "actor") return input.invalid();
    const id = input.name();
    if (input.peek() === ";" || input.end()) return recordParticipant(id, input.number);
    if (input.name().toLowerCase() !== "as") return input.invalid();
    const alias = input.message(true);
    if (!alias) return input.invalid();
    recordParticipant(id, input.number, alias);
  }

  function diagram(): Sequence | undefined {
    const frame = frames.at(-1);
    if (frame)
      throw new Error("Mermaidの" + frame.kind + "にendが必要です（" + frame.row + "行目）。");
    for (const [actor, row] of activationRows) {
      if (!participants.has(actor))
        throw new Error("活性の参加者が見つかりません（" + row + "行目）。");
    }
    if (!participants.size) return;
    return {
      kind: "sequence",
      participants: [...participants.values()],
      messages,
      ...(annotations.length ? { annotations } : {}),
    };
  }

  return { statement, diagram };
}
