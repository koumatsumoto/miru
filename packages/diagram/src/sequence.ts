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

export type SequenceNote = {
  from: string;
  to: string;
  placement: "left" | "right" | "over";
  label: string;
  afterMessages: number;
};

export type Sequence = {
  kind: "sequence";
  participants: Participant[];
  messages: Message[];
  notes?: SequenceNote[];
};

function note(input: Row, afterMessages: number): SequenceNote {
  const placement = input.name().toLowerCase();
  if (placement === "left" || placement === "right") {
    if (input.name().toLowerCase() !== "of") return input.invalid();
  } else if (placement !== "over") return input.invalid();
  const from = input.name();
  const to = placement === "over" && input.take(",") ? input.name() : from;
  if (!input.take(":")) return input.invalid();
  return { from, to, placement, label: input.message(), afterMessages };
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
  const notes: SequenceNote[] = [];
  let showNumbers = false;
  let nextNumber = 100;
  let increment = 100;

  function recordParticipant(id: string, alias?: string) {
    remember(participants, { id, label: alias ?? id }, alias !== undefined);
  }

  function autonumber(input: Row) {
    if (input.peek() === '"') return input.invalid();
    const args = input.alias();
    showNumbers = args.toLowerCase() !== "off";
    if (!args || !showNumbers) return;
    const [start, step = "1", extra] = args.split(/[ \t]+/u);
    if (extra !== undefined) return input.invalid();
    // As in Mermaid, zero leaves the corresponding value unchanged.
    nextNumber = hundredths(start, input) || nextNumber;
    increment = hundredths(step, input) || increment;
  }

  function statement(input: Row) {
    const from = input.name();
    const style = input.take("-->>") ? "dashed" : input.take("->>") ? "solid" : undefined;
    if (style) {
      edgeBudget(messages.length + 1);
      const to = input.name();
      if (!input.take(":") || !Number.isSafeInteger(nextNumber)) return input.invalid();
      const label = input.message();
      recordParticipant(from);
      recordParticipant(to);
      const message: Message = { from, to, label, style };
      if (showNumbers) message.number = numberLabel(nextNumber);
      nextNumber += increment;
      messages.push(message);
      return;
    }

    switch (from.toLowerCase()) {
      case "note": {
        if (notes.length >= diagramLimits.sourceLines)
          throw new Error("Mermaidの注釈は200件までです。");
        const value = note(input, messages.length);
        recordParticipant(value.from);
        recordParticipant(value.to);
        notes.push(value);
        return;
      }
      case "autonumber":
        return autonumber(input);
    }

    if (from !== "participant" && from !== "actor") return input.invalid();
    const id = input.name();
    if (input.peek() === ";" || input.end()) return recordParticipant(id);
    if (input.name() !== "as") return input.invalid();
    const alias = input.alias();
    if (!alias) return input.invalid();
    recordParticipant(id, alias);
  }

  function diagram(): Sequence | undefined {
    if (!participants.size) return;
    return {
      kind: "sequence",
      participants: [...participants.values()],
      messages,
      ...(notes.length ? { notes } : {}),
    };
  }

  return { statement, diagram };
}
