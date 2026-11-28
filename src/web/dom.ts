export const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function notify(message: string) {
  element("status").textContent = message;
}
