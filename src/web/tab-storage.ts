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
    const context = isRecord(saved.view) && readViewContext(saved.view.context);
    if (!isRecord(saved.view) || !context) {
      if (!isRecord(saved.launch)) return { token: saved.token };
      return {
        token: saved.token,
        launch: {
          ...(typeof saved.launch.target === "string" && { target: saved.launch.target }),
          ...(saved.launch.diffMode === true && { diffMode: true }),
        },
      };
    }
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
    return {
      token: saved.token,
      view: { context, mode, stage, expanded, ...(filters && { filters }) },
    };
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
