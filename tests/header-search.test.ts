import { expect, it, vi } from "vite-plus/test";
import type { ContentSearch } from "../src/shared/viewer-api";
import { bindHeaderSearch } from "../src/web/header-search";

function node() {
  const attributes = new Map<string, string>();
  const children: unknown[] = [];
  return {
    value: "",
    textContent: "",
    hidden: true,
    onclick: undefined as (() => void) | undefined,
    get childElementCount() {
      return children.length;
    },
    append(...items: unknown[]) {
      children.push(...items);
    },
    replaceChildren() {
      children.length = 0;
    },
    setAttribute(key: string, value: string) {
      attributes.set(key, value);
    },
    getAttribute(key: string) {
      return attributes.get(key);
    },
    removeAttribute(key: string) {
      attributes.delete(key);
    },
    addEventListener() {},
  };
}

it("retries a failed full-text search from the selected mode without duplicating an active retry", async () => {
  const doc = { createElement: node, addEventListener() {} };
  const form = Object.assign(node(), { ownerDocument: doc });
  const query = Object.assign(node(), { value: "資料 [*]" });
  const paths = node();
  const contents = node();
  const results = node();
  const notify = vi.fn<(message: string) => void>();
  const busyMessage = "別の全文検索が処理中です。少し待って再実行してください。";
  let complete!: (result: ContentSearch) => void;
  const pending = new Promise<ContentSearch>((resolve) => {
    complete = resolve;
  });
  const searchContents = vi.fn<(value: string, signal: AbortSignal) => Promise<ContentSearch>>();
  searchContents.mockRejectedValueOnce(new Error(busyMessage)).mockReturnValueOnce(pending);
  const search = vi.fn(async () => ({ results: [], truncated: false }));

  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: form as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: paths as unknown as HTMLButtonElement,
      contents: contents as unknown as HTMLButtonElement,
      summary: node() as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      isBusy: () => false,
      search,
      searchContents,
      open: async () => {},
      notify,
    });

    contents.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenLastCalledWith(busyMessage);
    expect(contents.getAttribute("aria-pressed")).toBe("true");
    expect(searchContents).toHaveBeenCalledTimes(1);

    contents.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchContents).toHaveBeenCalledTimes(2);
    expect(searchContents.mock.calls[1]?.[0]).toBe("資料 [*]");
    contents.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchContents).toHaveBeenCalledTimes(2);
    expect(searchContents.mock.calls[1]?.[1].aborted).toBe(false);

    complete({
      results: [{ id: "local", displayPath: "資料.md", line: 3, snippet: "資料 [*]" }],
      truncated: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(results.childElementCount).toBe(1);
    contents.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchContents).toHaveBeenCalledTimes(2);
    expect(search).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
