import type { HighlightBlock, Reply, Request } from "./worker";
const requestTimeoutMs = 4_000;

let sequence = 0;
let worker: Worker | undefined;
let cancel: (() => void) | undefined;

export function cancelReading() {
  cancel?.();
}
function request(
  input:
    | Omit<Extract<Request, { op: "parse" }>, "id">
    | Omit<Extract<Request, { op: "highlight" }>, "id">
    | Omit<Extract<Request, { op: "diff" }>, "id">,
) {
  cancelReading();
  try {
    worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.resolve(undefined);
  }
  const active = worker;
  const id = ++sequence;
  return new Promise<Reply | undefined>((resolve) => {
    function finish(reply?: Reply) {
      clearTimeout(timeout);
      active.onmessage = active.onerror = active.onmessageerror = null;
      cancel = undefined;
      if (!reply) {
        active.terminate();
        worker = undefined;
      }
      resolve(reply);
    }
    const timeout = setTimeout(() => finish(), requestTimeoutMs);
    cancel = () => finish();
    active.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data?.id !== id || event.data.op !== input.op) finish();
      else finish(event.data);
    };
    active.onerror = (event) => {
      event.preventDefault();
      finish();
    };
    active.onmessageerror = () => finish();
    try {
      active.postMessage({ ...input, id });
    } catch {
      finish();
    }
  });
}
export async function parseDocument(source: string) {
  const reply = await request({ op: "parse", source });
  return reply?.op === "parse" &&
    "document" in reply &&
    reply.document?.kind === "document" &&
    Array.isArray(reply.document.children) &&
    Array.isArray(reply.fences)
    ? reply
    : undefined;
}
export async function highlightBlocks(blocks: HighlightBlock[]) {
  if (!blocks.length) return [];
  const reply = await request({ op: "highlight", blocks });
  return reply?.op === "highlight" &&
    Array.isArray(reply.results) &&
    reply.results.length === blocks.length
    ? reply.results
    : [];
}

export async function compareLines(before: string, after: string) {
  const reply = await request({ op: "diff", before, after });
  if (reply?.op !== "diff") return { status: "unavailable" } as const;
  return Array.isArray(reply.parts)
    ? ({ status: "ok", parts: reply.parts } as const)
    : ({ status: "limit" } as const);
}
