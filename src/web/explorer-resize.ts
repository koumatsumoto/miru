const preference = "miru.explorer-width";

export function bindExplorerResize(handle: HTMLElement, focusFallback: HTMLElement) {
  const layout = handle.parentElement!;
  const styles = getComputedStyle(layout);
  const minimum = Number.parseInt(styles.getPropertyValue("--explorer-min"), 10);
  const defaultWidth = Number.parseInt(styles.getPropertyValue("--explorer-default"), 10);
  const maximum = () =>
    Math.max(minimum, Math.floor(Math.min(layout.clientWidth * 0.6, layout.clientWidth - 320)));
  let preferred = defaultWidth;
  try {
    const saved = Number(localStorage.getItem(preference));
    if (Number.isFinite(saved) && saved >= minimum) preferred = saved;
  } catch {
    // The splitter still works when browser storage is unavailable.
  }
  let drag: { id: number; startX: number; startWidth: number; requested: number } | undefined;
  const clamp = (requested: number, max: number) =>
    Math.round(Math.max(minimum, Math.min(max, requested)));
  function display(requested: number, max = maximum()) {
    const width = clamp(requested, max);
    document.body.style.setProperty("--explorer-width", width + "px");
    handle.setAttribute("aria-valuemin", String(minimum));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(width));
  }
  function commit(requested: number, previous: number, max = maximum()) {
    const next = clamp(requested, max);
    if (next !== clamp(previous, max)) {
      preferred = next;
      try {
        localStorage.setItem(preference, String(next));
      } catch {
        // Keep the in-memory preference.
      }
    }
    display(preferred, max);
  }
  function cancelDrag() {
    if (!drag) return;
    const { id } = drag;
    drag = undefined;
    delete layout.dataset["resizing"];
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    display(preferred);
  }
  window.addEventListener("resize", () => {
    if (drag && !handle.getClientRects().length) cancelDrag();
    else display(drag?.requested ?? preferred);
  });
  display(preferred);
  handle.addEventListener("focusout", (event) => {
    if (event.relatedTarget) return;
    // A narrow viewport can hide a focused separator before the resize event.
    // Only return to the Explorer if the browser did not focus another control.
    queueMicrotask(() => {
      if (
        document.activeElement === document.body &&
        document.hasFocus() &&
        !handle.getClientRects().length
      )
        focusFallback.focus({ preventScroll: true });
    });
  });
  handle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    const startWidth = clamp(preferred, maximum());
    drag = { id: event.pointerId, startX: event.clientX, startWidth, requested: startWidth };
    layout.dataset["resizing"] = "";
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    drag.requested = drag.startWidth + event.clientX - drag.startX;
    display(drag.requested);
  });
  handle.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return;
    // The narrow layout hides the divider; release can precede its resize event.
    if (!handle.getClientRects().length) return cancelDrag();
    const { startWidth, startX } = drag;
    drag = undefined;
    delete layout.dataset["resizing"];
    commit(startWidth + event.clientX - startX, startWidth);
  });
  // Losing capture before release cancels the preview, not the saved preference.
  handle.addEventListener("lostpointercapture", (event) => {
    if (drag?.id === event.pointerId) cancelDrag();
  });
  handle.addEventListener("keydown", (event) => {
    if (drag) return;
    const max = maximum();
    const current = clamp(preferred, max);
    const step = event.shiftKey ? 48 : 12;
    const next =
      event.key === "ArrowLeft"
        ? current - step
        : event.key === "ArrowRight"
          ? current + step
          : event.key === "Home"
            ? minimum
            : event.key === "End"
              ? max
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    commit(next, current, max);
  });
}
