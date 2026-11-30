export const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function notify(message: string) {
  element("status").textContent = message;
}

/** Unknown promise rejections still need a readable status, never a second exception. */
export function errorMessage(reason: unknown): string {
  return reason instanceof Error && typeof reason.message === "string" && reason.message.trim()
    ? reason.message
    : "操作に失敗しました。";
}
