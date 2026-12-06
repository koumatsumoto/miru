import { isRasterMime, type Content, type Stage, type State } from "../shared/viewer-api";
import type { TabStorage } from "./tab-storage";
import { readMode, type Mode } from "./tab-view";

const preferenceKey = "miru.preferredFileMode";
const modeOrder: Readonly<Record<Mode, readonly Mode[]>> = {
  preview: ["preview", "code", "diff"],
  code: ["code", "preview", "diff"],
  diff: ["diff", "preview", "code"],
};

export function createModePreference(storage: TabStorage) {
  let last: Mode = "preview";
  let writeDenied = false;
  return {
    read() {
      if (writeDenied) return last;
      try {
        last = readMode(storage().getItem(preferenceKey)) ?? "preview";
      } catch {
        // The last explicit choice remains usable within the tab.
      }
      return last;
    },
    write(mode: Mode) {
      last = mode;
      try {
        storage().setItem(preferenceKey, mode);
        writeDenied = false;
      } catch {
        writeDenied = true;
      }
    },
  };
}

export function externalKind(entry: State["selected"]) {
  if (!entry || entry.deleted) return null;
  if (entry.externalKind !== undefined) return entry.externalKind;
  if (/\.html?$/iu.test(entry.name)) return "html";
  if (/\.pdf$/iu.test(entry.name)) return "pdf";
  return null;
}

export type CodeSource =
  | { kind: "text"; text: string }
  | { kind: "svg"; data: string }
  | { kind: "unavailable"; text: string };
export type PreviewSource =
  | { kind: "markdown"; text: string }
  | { kind: "raster"; mime: string; data: string };
export type FileSource = {
  code?: CodeSource;
  preview?: PreviewSource;
  relativePath?: string;
  notice?: string;
};
type FileModes = FileSource & { stages: readonly Stage[] };

export function classifySource({ mime, binary, data, text, relativePath }: Content): FileSource {
  if (mime === "application/pdf") return {};
  if (binary) return { notice: "バイナリまたはUTF-8以外のテキストは表示できません。" };
  if (isRasterMime(mime))
    return data
      ? { preview: { kind: "raster", mime, data } }
      : { notice: "画像ファイルが空です。" };
  // A source response may carry bytes for an SVG, never for a plain-text Code view.
  const code: CodeSource =
    mime === "image/svg+xml"
      ? { kind: "svg", data }
      : data
        ? { kind: "unavailable", text: "この画像・バイナリのソースは表示できません。" }
        : { kind: "text", text };
  return {
    code,
    ...(relativePath !== undefined && { relativePath }),
    ...(mime === "text/markdown" && { preview: { kind: "markdown", text } }),
  };
}

export function supportsMode(capabilities: FileModes, mode: Mode) {
  return mode === "diff" ? capabilities.stages.length > 0 : capabilities[mode] !== undefined;
}

export function resolveMode(capabilities: FileModes, requested: Mode, stage: Stage) {
  for (const mode of modeOrder[requested]) {
    if (mode === "diff") {
      const availableStage = capabilities.stages.includes(stage) ? stage : capabilities.stages[0];
      if (availableStage) return { mode, stage: availableStage };
    } else if (mode === "code" && capabilities.code) return { mode, source: capabilities.code };
    else if (mode === "preview" && capabilities.preview)
      return { mode, source: capabilities.preview };
  }
  return undefined;
}
