export const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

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

/** Publish an async result only while this action still owns the status. */
export function notifyOnCompletion(): (message: string) => void {
  notify("");
  const owner = noticeRevision;
  return (message) => {
    if (noticeRevision === owner) notify(message);
  };
}

/** Unknown promise rejections still need a readable status, never a second exception. */
export function errorMessage(reason: unknown): string {
  return reason instanceof Error && typeof reason.message === "string" && reason.message.trim()
    ? reason.message
    : "操作に失敗しました。";
}
