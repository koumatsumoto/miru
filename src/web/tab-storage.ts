import { readViewContext, isRecord, type Launch } from "../shared/viewer-api";
import { diffStage, readMode, rememberedFolders, type TabView } from "./tab-view";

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
    if (!isRecord(saved)) return {};
    const { token, view, launch } = saved;
    if (!canReadToken(token)) return {};
    const context = isRecord(view) ? readViewContext(view["context"]) : undefined;
    if (!context || !isRecord(view)) {
      if (!isRecord(launch)) return { token };
      const { target, diffMode } = launch;
      return {
        token,
        launch: {
          ...(typeof target === "string" && { target }),
          ...(diffMode === true && { diffMode }),
        },
      };
    }
    const { mode, stage, expanded, filters } = view;
    return {
      token,
      view: {
        context,
        mode: readMode(mode) ?? "preview",
        stage: diffStage(stage),
        expanded: Array.isArray(expanded)
          ? expanded
              .slice(0, rememberedFolders)
              .filter((id): id is string => typeof id === "string")
          : [],
        ...readFilters(filters),
      },
    };
  } catch {
    // If the browser denies storage, the current page can still be used.
    return {};
  }
}

function readFilters(value: unknown): Pick<TabView, "filters"> {
  if (!isRecord(value)) return {};
  const { excludeGit, excludeIgnored, changedOnly } = value;
  if (typeof excludeIgnored !== "boolean" || typeof changedOnly !== "boolean") return {};
  return { filters: { excludeGit: excludeGit !== false, excludeIgnored, changedOnly } };
}

export function writeTab(storage: TabStorage, tab: SavedTab) {
  try {
    storage().setItem(storageKey, JSON.stringify(tab));
  } catch {
    // Browsers can deny storage while still allowing browsing in this page.
  }
}
