import type { ViewerInput, ViewerOperation, ViewerOutput, ViewContext } from "../shared/viewer-api";

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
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
) => Promise<ViewerOutput<K>>;

export async function request<K extends ViewerOperation>(
  session: string,
  op: K,
  input: ViewerInput<NoInfer<K>>,
  context?: ViewContext | null,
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
    });
  } catch {
    throw new Error("MIRUに接続できません。サーバーが起動しているか確認してください。");
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? reconnect
        : record(result) && typeof result.error === "string"
          ? result.error
          : "読み込みに失敗しました。フォルダを更新してください。",
      response.status,
    );
  if (!record(result)) throw new Error("MIRUから有効な応答がありませんでした。");
  return result as ViewerOutput<K>;
}
