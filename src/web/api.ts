import { isTheme } from "../shared/theme";
import {
  isNavigationState,
  isRecord,
  type State,
  type ViewerInput,
  type ViewerOperation,
  type ViewerOutput,
  type ViewContext,
} from "../shared/viewer-api";

type OperationsReturning<T> = {
  [K in ViewerOperation]: ViewerOutput<K> extends T ? K : never;
}[ViewerOperation];
const navigation = {
  state: true,
  refresh: true,
  home: true,
  parent: true,
  top: true,
  openEntry: true,
  openSearch: true,
} satisfies Record<OperationsReturning<State>, true>;
const completedActions = {
  "create-entry": true,
  "delete-entry": true,
  edit: true,
  reveal: true,
  "open-folder": true,
  external: true,
} satisfies Record<OperationsReturning<{ ok: true }>, true>;

function validReply(op: ViewerOperation, result: unknown): boolean {
  if (Object.hasOwn(navigation, op)) return isNavigationState(result);
  if (!isRecord(result)) return false;
  if (Object.hasOwn(completedActions, op)) return result["ok"] === true;
  if (op === "read") {
    const { relativePath, mime, binary, text, data } = result;
    return (
      (relativePath === undefined || typeof relativePath === "string") &&
      typeof mime === "string" &&
      typeof binary === "boolean" &&
      typeof text === "string" &&
      typeof data === "string"
    );
  }
  if (op === "diff-stages") {
    const { stages, message } = result;
    return (
      Array.isArray(stages) &&
      stages.length <= 2 &&
      stages.every((stage) => stage === "unstaged" || stage === "staged") &&
      (message === undefined || typeof message === "string")
    );
  }
  if (op === "set-theme" || (op === "preferences" && Object.hasOwn(result, "theme")))
    return isTheme(result["theme"]);
  return true;
}

export const reconnect =
  "ターミナルから miru <path> をもう一度実行し、表示されたURLを開いてください。";
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
export type ViewerClient = <K extends ViewerOperation>(
  op: K,
  input: ViewerInput<NoInfer<K>>,
  context?: ViewContext | null,
  signal?: AbortSignal,
) => Promise<ViewerOutput<K>>;

export async function request<K extends ViewerOperation>(
  session: string,
  op: K,
  input: ViewerInput<NoInfer<K>>,
  context?: ViewContext | null,
  signal?: AbortSignal,
): Promise<ViewerOutput<K>> {
  let response: Response;
  try {
    response = await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EV-Session": session },
      body: JSON.stringify({ op, ...input, ...(context ? { context } : {}) }),
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      ...(signal && { signal }),
    });
  } catch {
    throw new Error(
      "Miruに接続できません。起動中なら再試行し、終了していたら同じコマンドで開き直してください。",
    );
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? reconnect
        : isRecord(result) && typeof result["error"] === "string"
          ? result["error"]
          : "読み込みに失敗しました。ページを再読み込みしてください。",
      response.status,
    );
  if (!validReply(op, result)) throw new Error("Miruから有効な応答がありませんでした。");
  return result as ViewerOutput<K>;
}
