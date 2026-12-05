import { notifyOnCompletion } from "../dom";
import { moveMenuFocus } from "../menu-keyboard";
import {
  countSourceLines,
  locationReference,
  sourceLineContent,
  type LineLocation,
} from "./source-locations";
import "./code-range-gutter.css";

export interface SourceSelection {
  anchor: number;
  active: number;
}

interface Options {
  source: string;
  relativePath: string;
  location?: LineLocation;
  selection?: SourceSelection;
  clipboard(text: string): void | Promise<void>;
}

export function createCodeRangeGutter(pre: HTMLPreElement, options: Options) {
  const doc = pre.ownerDocument;
  const window = doc.defaultView!;
  const scope = new AbortController();
  const { signal } = scope;

  const lineCount = countSourceLines(options.source);
  const { location, selection } = options;
  const validLine = (line: number) => Number.isSafeInteger(line) && line > 0 && line <= lineCount;
  const initial =
    location && validLine(location.from) && validLine(location.to) && location.from <= location.to
      ? location
      : undefined;
  const restored =
    selection && validLine(selection.anchor) && validLine(selection.active) ? selection : undefined;

  const element = doc.createElement("div");
  element.className = "code-range-view";
  element.style.setProperty("--code-range-lines", String(lineCount));
  element.style.setProperty("--code-range-digits", String(lineCount).length.toString());

  const gutter = doc.createElement("div");
  gutter.className = "code-range-gutter";
  gutter.tabIndex = 0;
  gutter.setAttribute("role", "group");
  gutter.setAttribute("aria-label", "コードの行番号");
  gutter.setAttribute(
    "aria-description",
    "上下キーで行を選択、Shiftキーで範囲を変更、Shift+F10キーでコピー操作を開きます。",
  );
  gutter.setAttribute("aria-haspopup", "menu");

  const numbers = doc.createElement("div");
  numbers.className = "code-range-numbers";
  numbers.setAttribute("aria-hidden", "true");
  const status = doc.createElement("span");
  status.className = "code-range-status";
  status.setAttribute("aria-live", "polite");
  function highlight() {
    const layer = doc.createElement("div");
    layer.className = "code-range-highlight";
    layer.setAttribute("aria-hidden", "true");
    return layer;
  }
  gutter.append(highlight(), numbers, status);
  element.append(gutter, highlight(), pre);

  const menu = doc.createElement("div");
  menu.className = "popover-surface navigation-popover code-range-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "行の操作");
  menu.hidden = true;
  let scroller: HTMLElement | undefined;
  let observer: ResizeObserver | undefined;
  let step = 0;
  let padding = 0;
  let frame = 0;
  let firstDrawn = 0;
  let lastDrawn = 0;
  let menuScrollTop = 0;
  let menuScrollLeft = 0;
  let anchor = initial?.to ?? restored?.anchor ?? 0;
  let active = initial?.from ?? restored?.active ?? 0;
  // Only an explicit location asks to scroll. A restored selection may be well offscreen.
  let revealLine = initial?.from;
  let drag:
    | {
        pointer: number;
        anchor: number;
        deselectOnClick: boolean;
        mouse: boolean;
        x: number;
        y: number;
        nextStep: number;
      }
    | undefined;
  const clampLine = (value: number) => Math.max(1, Math.min(value, lineCount));
  const selected = (): LineLocation | undefined =>
    active ? { from: Math.min(anchor, active), to: Math.max(anchor, active) } : undefined;

  function offset(line: number) {
    return padding + (line - 1) * step;
  }
  function paintSelection() {
    const range = selected();
    element.style.setProperty("--code-range-start", range ? offset(range.from) + "px" : "0px");
    element.style.setProperty(
      "--code-range-size",
      range ? (range.to - range.from + 1) * step + "px" : "0px",
    );
    status.textContent = range
      ? range.from === range.to
        ? `${range.from}行を選択`
        : `${range.from}〜${range.to}行を選択`
      : "";
  }
  function select(start: number, end: number) {
    if (anchor === start && active === end) return;
    anchor = start;
    active = end;
    paintSelection();
  }
  function extendDrag(line: number | undefined) {
    if (!drag || line === undefined) return;
    if (line !== drag.anchor) drag.deselectOnClick = false;
    select(drag.anchor, line);
  }
  function viewport() {
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const top = rect.top + scroller.clientTop;
    return { top, bottom: top + scroller.clientHeight, left: rect.left, right: rect.right };
  }
  function lineAt(y: number) {
    return Math.floor((y - element.getBoundingClientRect().top - padding) / step) + 1;
  }
  function pointerLine(y: number, duringDrag = false, view = viewport()) {
    if (!step || !view) return;
    if (duringDrag) return clampLine(lineAt(Math.max(view.top, Math.min(y, view.bottom - 1))));
    if (y < view.top || y >= view.bottom) return;
    const line = lineAt(y);
    return line >= 1 && line <= lineCount ? line : undefined;
  }
  function schedule() {
    if (!frame) frame = window.requestAnimationFrame(draw);
  }
  function draw(now = performance.now()) {
    frame = 0;
    const view = viewport();
    if (!step || !view || view.bottom <= view.top) return;
    // A file may finish loading while Settings hides its pane.
    if (revealLine !== undefined) {
      const line = revealLine;
      revealLine = undefined;
      scrollToLine(line, true);
    }
    if (drag) {
      // Keep extending a mouse drag beyond the pane, but not outside the browser window.
      if (
        scroller &&
        drag.mouse &&
        gutter.hasPointerCapture(drag.pointer) &&
        drag.x >= view.left &&
        drag.x < view.right &&
        drag.y >= 0 &&
        drag.y < window.innerHeight
      ) {
        const direction = drag.y < view.top ? -1 : drag.y >= view.bottom ? 1 : 0;
        const edge = direction < 0 ? 0 : scroller.scrollHeight - scroller.clientHeight;
        if (direction && Math.abs(scroller.scrollTop - edge) >= 1) {
          if (now >= drag.nextStep) {
            scroller.scrollTop += direction * step;
            drag.nextStep = now + 50; // One physical line per interval, independent of refresh rate.
          }
          schedule();
        }
      }
      extendDrag(pointerLine(drag.y, true, view));
    }
    // Reuse one white-space-preserving text block and materialize only the viewport.
    const first = clampLine(lineAt(view.top) - 1);
    const last = clampLine(lineAt(view.bottom) + 1);
    if (first === firstDrawn && last === lastDrawn) return;
    firstDrawn = first;
    lastDrawn = last;
    numbers.style.top = offset(first) + "px";
    const labels = [];
    for (let line = first; line <= last; line++) labels.push(line);
    numbers.textContent = labels.join("\n");
  }

  function closeMenu(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.remove();
    if (restoreFocus && gutter.isConnected) gutter.focus({ preventScroll: true });
  }
  function menuFor(x: number, y: number, keyboard = false) {
    if (!active) return;
    menu.toggleAttribute("data-keyboard", keyboard);
    doc.body.append(menu);
    menu.hidden = false;
    menuScrollTop = scroller?.scrollTop ?? 0;
    menuScrollLeft = scroller?.scrollLeft ?? 0;
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4)) + "px";
    copyPath.focus({ preventScroll: true });
  }
  function addCopyAction(
    label: string,
    text: (range: LineLocation) => string,
    success: string,
    failure: string,
  ) {
    const button = doc.createElement("button");
    button.className = "navigation-item";
    button.type = "button";
    button.tabIndex = -1;
    button.textContent = label;
    button.setAttribute("role", "menuitem");
    menu.append(button);
    button.addEventListener(
      "click",
      async () => {
        const range = selected();
        closeMenu(true);
        if (!range) return;
        const finish = notifyOnCompletion();
        try {
          await options.clipboard(text(range));
          if (!signal.aborted) finish(success);
        } catch {
          if (!signal.aborted)
            finish(failure + "ブラウザーのクリップボード設定を確認してください。");
        }
      },
      { signal },
    );
    return button;
  }
  const copyPath = addCopyAction(
    "行のパスをコピー",
    (range) => locationReference(options.relativePath, range),
    "閲覧トップからの相対パスと行番号をコピーしました。",
    "行の参照をコピーできませんでした。",
  );
  addCopyAction(
    "行の内容をコピー",
    (range) => sourceLineContent(options.source, range),
    "行の内容をコピーしました。",
    "行の内容をコピーできませんでした。",
  );
  menu.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") event.preventDefault();
      if (event.key === "Escape" || event.key === "Tab") closeMenu(true);
      else moveMenuFocus(menu, event);
    },
    { signal },
  );
  menu.addEventListener("pointermove", () => delete menu.dataset["keyboard"], { signal });

  function scrollToLine(line: number, align = false) {
    const view = viewport();
    if (!scroller || !view) return;
    const top = element.getBoundingClientRect().top + offset(line);
    if (align || top < view.top) scroller.scrollTop += top - view.top - (align ? padding : 0);
    else if (top + step > view.bottom) scroller.scrollTop += top + step - view.bottom;
  }

  gutter.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || event.ctrlKey || drag) return;
      const line = pointerLine(event.clientY);
      if (line === undefined) return;
      event.preventDefault();
      gutter.focus({ preventScroll: true });
      const start = event.shiftKey && anchor ? anchor : line;
      const deselectOnClick = !event.shiftKey && anchor === line && active === line;
      select(start, line);
      drag = {
        pointer: event.pointerId,
        anchor: start,
        deselectOnClick,
        mouse: event.pointerType === "mouse" && event.isPrimary,
        x: event.clientX,
        y: event.clientY,
        nextStep: 0,
      };
      gutter.setPointerCapture(event.pointerId);
    },
    { signal },
  );
  gutter.addEventListener(
    "pointermove",
    (event) => {
      if (drag?.pointer !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      schedule();
      extendDrag(pointerLine(event.clientY, true));
    },
    { signal },
  );
  const endDrag = (event: PointerEvent) => {
    if (drag?.pointer === event.pointerId) drag = undefined;
  };
  gutter.addEventListener(
    "pointerup",
    (event) => {
      if (drag?.pointer !== event.pointerId) return;
      const { left, right } = gutter.getBoundingClientRect();
      const releasedOnLine =
        event.clientX >= left &&
        event.clientX < right &&
        pointerLine(event.clientY) === drag.anchor;
      if (drag.deselectOnClick && releasedOnLine) select(0, 0);
      endDrag(event);
    },
    { signal },
  );
  gutter.addEventListener("pointercancel", endDrag, { signal });
  gutter.addEventListener("lostpointercapture", endDrag, { signal });

  gutter.addEventListener(
    "contextmenu",
    (event) => {
      const line = pointerLine(event.clientY);
      if (line === undefined) return;
      event.preventDefault();
      const range = selected();
      if (!range || line < range.from || line > range.to) select(line, line);
      menuFor(event.clientX, event.clientY);
    },
    { signal },
  );

  gutter.addEventListener(
    "keydown",
    (event) => {
      const current = active || clampLine(lineAt(viewport()?.top ?? 0));
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        if (!active) select(current, current);
        scrollToLine(current);
        const rect = gutter.getBoundingClientRect();
        menuFor(rect.right, rect.top + offset(current) + step, true);
        return;
      }
      const next =
        event.key === "ArrowUp"
          ? (active || current + 1) - 1
          : event.key === "ArrowDown"
            ? (active || current - 1) + 1
            : event.key === "Home"
              ? 1
              : event.key === "End"
                ? lineCount
                : undefined;
      if (next !== undefined) {
        event.preventDefault();
        const line = clampLine(next);
        select(event.shiftKey ? anchor || current : line, line);
        scrollToLine(line, line === 1);
      } else if (event.key === "Escape" && active) {
        event.preventDefault();
        select(0, 0);
      }
    },
    { signal },
  );

  doc.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof Node) || !menu.contains(event.target)) closeMenu();
    },
    { signal },
  );
  window.addEventListener(
    "blur",
    () => {
      drag = undefined;
      closeMenu();
    },
    { signal },
  );

  return {
    element,
    locationOutOfRange: location !== undefined && initial === undefined,
    selection: (): SourceSelection | undefined => (active ? { anchor, active } : undefined),
    reveal() {
      if (signal.aborted || scroller || !element.parentElement) return;
      scroller = element.parentElement;
      const style = window.getComputedStyle(pre);
      step = Number.parseFloat(style.lineHeight);
      padding = Number.parseFloat(style.paddingTop);
      paintSelection();
      draw();
      scroller.addEventListener(
        "scroll",
        () => {
          if (menuScrollTop !== scroller?.scrollTop || menuScrollLeft !== scroller.scrollLeft)
            closeMenu(menu.contains(doc.activeElement));
          schedule();
        },
        { signal, passive: true },
      );
      observer = new ResizeObserver(schedule);
      observer.observe(scroller);
    },
    dispose() {
      scope.abort();
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      if (drag && gutter.hasPointerCapture(drag.pointer))
        gutter.releasePointerCapture(drag.pointer);
      closeMenu();
    },
  };
}
