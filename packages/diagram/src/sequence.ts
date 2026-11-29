import { edgeBudget, remember, type Row } from "./syntax.ts";

export type Participant = { id: string; label: string };

export type Message = { from: string; to: string; label: string; style: "solid" | "dashed" };

export type Sequence = {
  kind: "sequence";
  participants: Participant[];
  messages: Message[];
};

export function sequenceStatement(
  input: Row,
  participants: Map<string, Participant>,
  messages: Message[],
) {
  const from = input.name();
  const style = input.take("-->>") ? "dashed" : input.take("->>") ? "solid" : undefined;
  if (style) {
    edgeBudget(messages.length + 1);
    const to = input.name();
    if (!input.take(":")) return input.invalid();
    const label = input.message();
    remember(participants, { id: from, label: from }, false);
    remember(participants, { id: to, label: to }, false);
    messages.push({ from, to, label, style });
    return;
  }
  if (from !== "participant" && from !== "actor") return input.invalid();
  const id = input.name();
  if (input.peek() === ";" || input.end()) {
    remember(participants, { id, label: id }, false);
    return;
  }
  if (input.name() !== "as") return input.invalid();
  const label = input.alias();
  if (!label) return input.invalid();
  remember(participants, { id, label }, true);
}
