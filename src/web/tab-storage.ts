import { readViewContext, isRecord, type Launch } from "../shared/viewer-api";
import { diffStage, rememberedFolders, type TabView } from "./tab-view";

export type TabStorage = () => Pick<Storage, "getItem" | "setItem">;
interface SavedTab {
  token?: string;
  launch?: Launch;
  view?: TabView;
}
const storageKey = "miru.tab.v1";
export const canReadToken = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
export function readTab(storage: TabStorage): SavedTab {
  try {
    const raw = storage().getItem(storageKey);
    const saved: unknown = raw && JSON.parse(raw);
    if (!isRecord(saved) || !canReadToken(saved.token)) return {};
    const launch = isRecord(saved.launch)
      ? {
          target: typeof saved.launch.target === "string" ? saved.launch.target : undefined,
          diffMode: saved.launch.diffMode === true ? true : undefined,
        }
      : undefined;
    if (!isRecord(saved.view)) return { token: saved.token, launch };
    const context = readViewContext(saved.view.context);
    if (!context) return { token: saved.token, launch };
    const mode =
      saved.view.mode === "diff" || saved.view.mode === "code" ? saved.view.mode : "preview";
    const stage = diffStage(saved.view.stage);
    const expanded = Array.isArray(saved.view.expanded)
      ? saved.view.expanded
          .slice(0, rememberedFolders)
          .filter((id): id is string => typeof id === "string")
      : [];
    const preferences = saved.view.filters;
    const filters =
      isRecord(preferences) &&
      typeof preferences.excludeIgnored === "boolean" &&
      typeof preferences.changedOnly === "boolean"
        ? {
            excludeGit: preferences.excludeGit !== false,
            excludeIgnored: preferences.excludeIgnored,
            changedOnly: preferences.changedOnly,
          }
        : undefined;
    return { token: saved.token, view: { context, mode, stage, expanded, filters } };
  } catch {
    // If the browser denies storage, the current page can still be used.
    return {};
  }
}

export function writeTab(storage: TabStorage, tab: SavedTab) {
  try {
    storage().setItem(storageKey, JSON.stringify(tab));
  } catch {
    // Browsers can deny storage while still allowing browsing in this page.
  }
}
