import type { Entry, FileAction } from "../../shared/viewer-api";
import { element, notifyOnCompletion } from "../dom";
import { createMenuPosition, moveMenuFocus } from "../navigation-menu";

type ExpandAction = () => (() => Promise<void>) | undefined;

export function bindExplorerMenu({
  explorer,
  heading,
  fileAction,
  mutateEntry,
  retry,
}: {
  explorer: HTMLElement;
  heading: HTMLElement;
  fileAction: (op: FileAction, id: string) => Promise<void>;
  mutateEntry: (entry: Entry, change: { name: string; directory: boolean } | null) => Promise<void>;
  retry: () => (() => Promise<void>) | undefined;
}) {
  const context = element("context-menu");
  const menuPosition = createMenuPosition(context, 0);
  let rootPrefix = "";
  let menuTrigger: {
    element: HTMLElement;
    entry: Entry | null;
    scrollTop: number;
    scrollLeft: number;
  } | null = null;
  const close = (focus?: HTMLElement, preventScroll = false) => {
    if (context.hidden) return;
    menuPosition.close();
    menuTrigger = null;
    context.hidden = true;
    context.replaceChildren();
    if (focus?.isConnected) focus.focus({ preventScroll });
  };
  // Folder restoration and retained Git rows can move an otherwise unchanged
  // trigger. Keep the open menu only when it still belongs at that position.
  function beforeLayout() {
    const anchor = menuTrigger?.element;
    if (!anchor) return;
    const top = anchor.getBoundingClientRect().top;
    return () => {
      if (menuTrigger?.element === anchor && anchor.getBoundingClientRect().top !== top)
        close(context.contains(document.activeElement) ? anchor : undefined, true);
    };
  }
  // The menu follows viewport coordinates, not a row that just scrolled away.
  explorer.addEventListener(
    "scroll",
    () => {
      if (
        menuTrigger &&
        (menuTrigger.scrollTop !== explorer.scrollTop ||
          menuTrigger.scrollLeft !== explorer.scrollLeft)
      )
        close(context.contains(document.activeElement) ? menuTrigger.element : undefined, true);
    },
    { passive: true },
  );
  document.addEventListener("click", () => close());
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !context.contains(event.target)) close();
  });
  window.addEventListener("blur", () => close());
  document.addEventListener("keydown", (event) => {
    if (context.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(menuTrigger?.element);
    } else if (event.key === "Tab") close(menuTrigger?.element);
  });
  context.onpointermove = () => delete context.dataset["keyboard"];
  context.onkeydown = (event) => moveMenuFocus(context, event);
  function menu(
    event: MouseEvent | KeyboardEvent,
    entry: Entry | null,
    root = false,
    expand?: ExpandAction,
  ) {
    event.preventDefault();
    close();
    const trigger = event.currentTarget as HTMLElement;
    menuTrigger = {
      element: trigger,
      entry,
      scrollTop: explorer.scrollTop,
      scrollLeft: explorer.scrollLeft,
    };
    const rect = trigger.getBoundingClientRect();
    const x = event instanceof MouseEvent ? event.clientX : rect.left;
    const y = event instanceof MouseEvent ? event.clientY : rect.bottom;
    function addItem(label: string, action: () => Promise<void>) {
      const button = document.createElement("button");
      button.className = "navigation-item";
      button.type = "button";
      button.tabIndex = -1;
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      button.onclick = () => {
        close(trigger);
        void action();
      };
      context.append(button);
    }
    if (entry) {
      addItem("パスをコピー", async () => {
        const finish = notifyOnCompletion();
        try {
          await navigator.clipboard.writeText(entry.path);
          finish("パスをコピーしました。");
        } catch {
          finish(
            "パスをコピーできませんでした。ブラウザーのクリップボード設定を確認してください。",
          );
        }
      });
    }
    if (entry?.directory) {
      const action = expand?.();
      if (action) addItem("フォルダ内を全て展開", action);
      if (!entry.deleted) {
        addItem("ファイルマネージャーで開く", () => fileAction("open-folder", entry.id));
      }
      if (!entry.deleted && !entry.symlink) {
        for (const directory of [false, true]) {
          const kind = directory ? "フォルダ" : "ファイル";
          addItem(`${kind}を追加`, async () => {
            const name = window.prompt(`追加する${kind}の名前を入力してください。`);
            if (name) await mutateEntry(entry, { name, directory });
          });
        }
      }
    } else if (entry && !entry.deleted) {
      addItem("ファイルマネージャーで開く", () => fileAction("reveal", entry.id));
      addItem("ファイルを編集", () => fileAction("edit", entry.id));
    }
    if (entry && !root && !entry.deleted && !entry.symlink) {
      addItem(entry.directory ? "フォルダを削除" : "ファイルを削除", async () => {
        const contents = entry.directory ? "とその中身をすべて" : "を";
        const target = entry.path.startsWith(rootPrefix)
          ? entry.path.slice(rootPrefix.length)
          : entry.path;
        if (window.confirm(`「${target}」${contents}削除します。この操作は元に戻せません。`))
          await mutateEntry(entry, null);
      });
    }
    const recovery = root ? retry() : undefined;
    if (recovery) addItem("再試行", recovery);
    if (!context.childElementCount) return;
    context.setAttribute(
      "aria-label",
      !entry || entry.directory ? "フォルダの操作" : "ファイルの操作",
    );
    context.toggleAttribute("data-keyboard", !(event instanceof MouseEvent));
    context.hidden = false;
    menuPosition.open(x, y);
    context.querySelector<HTMLButtonElement>("button")?.focus();
  }
  function keyboardMenu(
    event: KeyboardEvent,
    entry: Entry | null,
    root = false,
    expand?: ExpandAction,
  ) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
      menu(event, entry, root, expand);
  }
  function bindHeading(entry: Entry | null, prefix = "", expand?: ExpandAction) {
    rootPrefix = prefix;
    heading.oncontextmenu = (event) => menu(event, entry, true, expand);
    heading.onkeydown = (event) => keyboardMenu(event, entry, true, expand);
  }
  bindHeading(null);
  function bindRow(button: HTMLButtonElement, entry: Entry, expand?: ExpandAction) {
    const kind = entry.directory ? "フォルダ" : "ファイル";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-description", `Shift+F10で${kind}の操作メニューを開きます。`);
    button.oncontextmenu = (event) => menu(event, entry, false, expand);
    button.onkeydown = (event) => keyboardMenu(event, entry, false, expand);
  }

  const hasFocus = () => context.contains(document.activeElement);
  return {
    bindHeading,
    bindRow,
    beforeLayout,
    hasFocus,
    close,
    prepareRowRemoval(group: HTMLElement) {
      const ownsMenu = menuTrigger !== null && group.contains(menuTrigger.element);
      const restoreFocus = group.contains(document.activeElement) || (ownsMenu && hasFocus());
      if (ownsMenu) close();
      return restoreFocus;
    },
    invalidateEntry(entry: Entry, replacement: HTMLElement) {
      if (menuTrigger?.entry === entry) close(hasFocus() ? replacement : undefined, true);
    },
  };
}
