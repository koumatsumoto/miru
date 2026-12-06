import {
  diffStages,
  isStage,
  type Stage,
  type State,
  type TreeFilters,
  type ViewContext,
} from "../shared/viewer-api";

export type Mode = "preview" | "code" | "diff";
export function readMode(value: unknown): Mode | undefined {
  return value === "preview" || value === "code" || value === "diff" ? value : undefined;
}

export interface TabView {
  context: ViewContext;
  mode: Mode;
  stage: Stage;
  expanded: string[];
  filters?: TreeFilters;
}

export const rememberedFolders = 32;
export const diffStage = (value: unknown): Stage => (isStage(value) ? value : diffStages[0]);

export function createTabView(initial: TabView | undefined, persist: (view: TabView) => void) {
  let current = initial;
  let expanded = new Set(initial?.expanded);
  function save(view: TabView) {
    current = { ...view, expanded: [...expanded].slice(0, rememberedFolders) };
    persist(current);
    return current;
  }
  return {
    current: () => current,
    expanded: (): ReadonlySet<string> => expanded,
    apply(state: State, keepMode: boolean, preferred: () => Mode = () => "preview") {
      const previous = current;
      const context = {
        root: state.root?.displayPath ?? null,
        // A verified missing saved file may still be restored by Git.
        selected: state.selected?.id ?? state.pendingSelection ?? null,
        diffMode: state.diffMode,
      };
      const sameFolder =
        previous?.context.root === context.root && previous.context.diffMode === context.diffMode;
      const previousMode =
        keepMode &&
        sameFolder &&
        context.selected === previous?.context.selected &&
        context.selected !== null
          ? previous.mode
          : undefined;
      if (!sameFolder) expanded = new Set();
      const filters = previous?.filters ?? {
        excludeGit: true,
        excludeIgnored: false,
        changedOnly: state.diffMode,
      };
      const leavingDiff = previous?.context.diffMode === true && !context.diffMode;
      const view = save({
        context,
        mode:
          previousMode ?? (state.diffMode ? "diff" : context.selected ? preferred() : "preview"),
        stage: previous?.stage ?? diffStages[0],
        expanded: [],
        filters: leavingDiff ? { ...filters, changedOnly: false } : filters,
      });
      return {
        view,
        sameFolder,
        keepContent: previousMode !== undefined && state.selected !== null,
      };
    },
    update(patch: Partial<Omit<TabView, "expanded">>) {
      if (current) save({ ...current, ...patch });
    },
    rememberFolder(id: string, open: boolean) {
      if (!current) return;
      if (open) {
        if (expanded.has(id) || expanded.size >= 384) return;
        expanded.add(id);
        if (expanded.size > rememberedFolders) return;
      } else if (!expanded.delete(id) || !current.expanded.includes(id)) return;
      save(current);
    },
  };
}
