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
