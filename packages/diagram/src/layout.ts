import { layoutEr } from "./er-layout.ts";
import { layoutFlow } from "./flow-layout.ts";
import type { Layout, Measure } from "./geometry.ts";
import { diagramLimits } from "./limits.ts";
import type { Diagram } from "./model.ts";
import { layoutSequence } from "./sequence-layout.ts";

export { captionPadding, lineHeight, type Caption } from "./geometry.ts";

export function layoutDiagram(diagram: Diagram, measure: Measure): Layout {
  if (diagram.kind === "er") return layoutEr(diagram, measure);
  const count =
    diagram.kind === "flow"
      ? diagram.nodes.length + (diagram.groups?.length ?? 0)
      : diagram.participants.length;
  const connections = diagram.kind === "flow" ? diagram.edges : diagram.messages;
  if (!count) throw new Error("描画する図の内容がありません。");
  if (connections.length > diagramLimits.edges) throw new Error("図の接続数が上限を超えました。");
  if (diagram.kind === "sequence") return layoutSequence(diagram, measure);
  const layout = layoutFlow(diagram, measure) ?? layoutFlow(diagram, measure, true);
  if (!layout) throw new Error("図のラベルを重ねずに配置できません。");
  return layout;
}

export function diagramBitmapSize(width: number, height: number) {
  const ratio = Math.min(
    2,
    diagramLimits.maxDimension / width,
    diagramLimits.maxDimension / height,
    Math.sqrt(diagramLimits.pixels / (width * height)),
  );
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    ratio < 0.25
  )
    throw new Error("図の寸法が大きすぎるか不正です。");
  return {
    width: Math.max(1, Math.floor(width * ratio)),
    height: Math.max(1, Math.floor(height * ratio)),
    ratio,
  };
}
