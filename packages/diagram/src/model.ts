import { classBody, type ClassDiagram } from "./class.ts";
import { erBody, type Er } from "./er.ts";
import { flowBody, flowDirection, type Flow } from "./flow.ts";
import { diagramLimits } from "./limits.ts";
import { parsePie, type Pie } from "./pie.ts";
import { sequenceBody, type Sequence } from "./sequence.ts";
import { stateBody, type State } from "./state.ts";
import { row, unsupportedConfiguration } from "./syntax.ts";
import { parseTimeline, type Timeline } from "./timeline.ts";

export { diagramLimits } from "./limits.ts";
export type Diagram = Flow | Sequence | Er | Pie | State | Timeline | ClassDiagram;

export function parseDiagram(source: string): Diagram {
  const tooLarge = "Mermaidが大きすぎます（12,000文字・200行まで）。";
  if (source.length > diagramLimits.sourceCharacters) throw new Error(tooLarge);
  // Limit the split as well as the input length, before allocating parser state.
  const lines = source.replace(/^\uFEFF/u, "").split(/\r\n|[\r\n]/u, diagramLimits.sourceLines + 2);
  // A final newline terminates its physical row; it does not start a new one.
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > diagramLimits.sourceLines) throw new Error(tooLarge);

  let body: ReturnType<typeof flowBody | typeof sequenceBody | typeof stateBody> | undefined;

  const rows = lines.entries();
  for (const [index, line] of rows) {
    const input = row(line, index + 1);
    while (!input.end()) {
      if (input.take(";")) continue;
      if (body) body.statement(input);
      else {
        if (input.take("---")) unsupportedConfiguration(input.number);
        const kind = input.name();
        if (kind === "flowchart" || kind === "graph") {
          body = flowBody(flowDirection(input));
        } else if (kind === "sequenceDiagram") body = sequenceBody();
        else if (kind === "pie") return parsePie(line, index + 1, rows);
        else if (kind === "stateDiagram" || kind === "stateDiagram-v2") body = stateBody();
        else if (kind === "timeline") {
          const direction = input.end() ? "LR" : input.name().toUpperCase();
          if ((direction !== "LR" && direction !== "TD") || !input.end()) return input.invalid();
          return parseTimeline(
            direction,
            Array.from(rows, ([lineIndex, text]) => ({ text, number: lineIndex + 1 })),
          );
        } else if (kind === "erDiagram" || kind === "classDiagram" || kind === "classDiagram-v2") {
          const isEr = kind === "erDiagram";
          if (!input.end() && (!isEr || !input.take(";") || !input.end())) return input.invalid();
          const body = isEr ? erBody() : classBody();
          for (const [lineIndex, text] of rows) body.line(text, lineIndex + 1);
          const diagram = body.diagram();
          if (!diagram) throw new Error("Mermaidに描画する項目がありません。");
          return diagram;
        } else return input.invalid();
      }
      input.finish();
    }
  }
  if (!body) throw new Error("Mermaidの内容が空です。");
  const diagram = body.diagram();
  if (diagram) return diagram;
  throw new Error("Mermaidに描画する項目がありません。");
}
