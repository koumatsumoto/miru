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

export type FileModes = { preview: boolean; code: boolean; stages: readonly Stage[] };

export function sourceModes(file: Content | undefined): Pick<FileModes, "preview" | "code"> {
  const readable = !!file && !file.binary && file.mime !== "application/pdf";
  const raster = !!file && isRasterMime(file.mime);
  return {
    preview: readable && (file.mime === "text/markdown" || (raster && file.data !== "")),
    code: readable && !raster,
  };
}

export function unreadableContent(file: Content | undefined): string | undefined {
  if (!file || file.mime === "application/pdf") return undefined;
  if (file.binary) return "バイナリまたはUTF-8以外のテキストは表示できません。";
  if (isRasterMime(file.mime) && !file.data) return "画像ファイルが空です。";
  return undefined;
}

export function supportsMode(capabilities: FileModes, mode: Mode) {
  return mode === "diff" ? capabilities.stages.length > 0 : capabilities[mode];
}

export function resolveMode(capabilities: FileModes, requested: Mode, stage: Stage) {
  const mode = modeOrder[requested].find((mode) => supportsMode(capabilities, mode));
  if (mode === "diff") {
    const availableStage = capabilities.stages.includes(stage) ? stage : capabilities.stages[0];
    if (availableStage) return { mode, stage: availableStage };
  } else if (mode) return { mode };
  return undefined;
}
