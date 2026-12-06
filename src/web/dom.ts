export const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

export function contentNotice(text: string) {
  const element = document.createElement("p");
  element.className = "message";
  element.textContent = text;
  return element;
}

let noticeRevision = 0;
export function notify(message: string): () => void {
  const status = element("status");
  const owner = ++noticeRevision;
  status.textContent = message;
  status.tabIndex = message ? 0 : -1;
  return () => {
    if (noticeRevision !== owner) return;
    noticeRevision++;
    status.textContent = "";
    status.tabIndex = -1;
  };
}

/** A deferred diagnostic must not displace the result of a newer action. */
export function notifyIfUnchanged() {
  const owner = noticeRevision;
  return (message: string) => (noticeRevision === owner ? notify(message) : undefined);
}

export function notifyOnCompletion(): (message: string) => void {
  notify("");
  return notifyIfUnchanged();
}

/** Unknown promise rejections still need a readable status, never a second exception. */
export function errorMessage(reason: unknown): string {
  return reason instanceof Error && typeof reason.message === "string" && reason.message.trim()
    ? reason.message
    : "操作に失敗しました。";
}
