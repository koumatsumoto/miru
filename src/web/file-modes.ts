import type { ExternalKind, State } from "../shared/viewer-api";
import type { Mode } from "./tab-view";

export function externalKind(entry: State["selected"]): ExternalKind | null {
  if (!entry || entry.deleted) return null;
  if (entry.externalKind !== undefined) return entry.externalKind;
  if (/\.html?$/iu.test(entry.name)) return "html";
  if (/\.pdf$/iu.test(entry.name)) return "pdf";
  return null;
}
export function availableModes(entry: State["selected"]): readonly Mode[] {
  if (!entry) return [];
  if (entry.deleted) return ["diff"];
  const kind = externalKind(entry);
  return kind === "pdf"
    ? ["diff"]
    : kind === "html"
      ? ["code", "diff"]
      : ["preview", "code", "diff"];
}
export function displayMode(entry: State["selected"], mode: Mode | undefined): Mode | undefined {
  if (!entry) return undefined;
  if (entry.deleted || mode === "diff") return "diff";
  const kind = externalKind(entry);
  return kind === "pdf" ? undefined : kind === "html" ? "code" : mode;
}
