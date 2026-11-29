import { flowStatement, type Flow, type FlowEdge, type FlowNode } from "./flow.ts";
import { diagramLimits } from "./limits.ts";
import { sequenceStatement, type Message, type Participant, type Sequence } from "./sequence.ts";
import { noConfiguration, row } from "./syntax.ts";

export { diagramLimits } from "./limits.ts";
export type Diagram = Flow | Sequence;

export function parseDiagram(source: string): Diagram {
  const tooLarge = "Mermaidが大きすぎます（12,000文字・200行まで）。";
  if (source.length > diagramLimits.sourceCharacters) throw new Error(tooLarge);
  // Limit the split as well as the input length, before allocating parser state.
  const lines = source.replace(/^\uFEFF/u, "").split(/\r\n|[\r\n]/u, diagramLimits.sourceLines + 2);
  // A final newline terminates its physical row; it does not start a new one.
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > diagramLimits.sourceLines) throw new Error(tooLarge);

  let header: Pick<Flow, "kind" | "direction"> | Pick<Sequence, "kind"> | undefined;
  const nodes = new Map<string, FlowNode>();
  const participants = new Map<string, Participant>();
  const edges: FlowEdge[] = [];
  const messages: Message[] = [];

  for (const [index, line] of lines.entries()) {
    const input = row(line, index + 1);
    while (!input.end()) {
      if (input.take(";")) continue;
      if (header?.kind === "flow") flowStatement(input, nodes, edges);
      else if (header?.kind === "sequence") sequenceStatement(input, participants, messages);
      else {
        if (input.take("---")) throw new Error(noConfiguration);
        const kind = input.name();
        if (kind === "flowchart" || kind === "graph") {
          const value = input.name();
          const direction = value === "TD" ? "TB" : value;
          if (direction !== "LR" && direction !== "RL" && direction !== "TB" && direction !== "BT")
            return input.invalid();
          header = { kind: "flow", direction };
        } else if (kind === "sequenceDiagram") header = { kind: "sequence" };
        else return input.invalid();
      }
      input.finish();
    }
  }
  if (!header) throw new Error("Mermaidの内容が空です。");
  if (header.kind === "flow" && nodes.size) return { ...header, nodes: [...nodes.values()], edges };
  if (header.kind === "sequence" && participants.size)
    return { ...header, participants: [...participants.values()], messages };
  throw new Error("Mermaidに描画する項目がありません。");
}
