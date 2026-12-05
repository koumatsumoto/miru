export function moveMenuFocus(context: HTMLElement, event: KeyboardEvent) {
  const items = Array.from(context.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  if (!items.length) return;
  const focused = items.findIndex((item) => item === context.ownerDocument.activeElement);
  let index: number;
  switch (event.key) {
    case "ArrowDown":
      index = (focused + 1) % items.length;
      break;
    case "ArrowUp":
      index = focused <= 0 ? items.length - 1 : focused - 1;
      break;
    case "Home":
      index = 0;
      break;
    case "End":
      index = items.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  context.dataset["keyboard"] = "";
  items[index]?.focus();
}

// Keep the original pointer or keyboard anchor while the menu is open. Resizing a
// desktop window must not leave its focused command outside the new viewport.
export function createMenuPosition(menu: HTMLElement, minimumInset: number) {
  const view = menu.ownerDocument.defaultView!;
  let x = 0;
  let y = 0;
  const coordinate = (anchor: number, available: number, size: number) =>
    Math.max(minimumInset, Math.min(anchor, available - size - 4)) + "px";
  const place = () => {
    menu.style.left = coordinate(x, view.innerWidth, menu.offsetWidth);
    menu.style.top = coordinate(y, view.innerHeight, menu.offsetHeight);
    const focused = menu.ownerDocument.activeElement;
    if (focused && menu.contains(focused) && menu.scrollHeight > menu.clientHeight)
      focused.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  return {
    open(left: number, top: number) {
      x = left;
      y = top;
      place();
      view.addEventListener("resize", place);
    },
    close() {
      view.removeEventListener("resize", place);
    },
  };
}
