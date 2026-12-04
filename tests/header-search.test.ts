import { expect, it, vi } from "vite-plus/test";
import type { ContentSearch, HeaderSearch } from "../src/shared/viewer-api";
import { bindHeaderSearch } from "../src/web/header-search";
import { notify as announce } from "../src/web/dom";

function node() {
  const attributes = new Map<string, string>();
  const children: unknown[] = [];
  const listeners = new Map<string, (event: object) => void>();
  return {
    value: "",
    textContent: "",
    hidden: true,
    onclick: undefined as (() => void) | undefined,
    onsubmit: undefined as ((event: Pick<SubmitEvent, "preventDefault">) => void) | undefined,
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
    addEventListener(type: string, callback: (event: object) => void) {
      listeners.set(type, callback);
    },
    emit(type: string, event: object = {}) {
      listeners.get(type)?.(event);
    },
  };
}

it("keeps a committed single supplementary character closed until a second character is typed", async () => {
  const doc = { createElement: node, addEventListener() {} };
  const form = Object.assign(node(), { ownerDocument: doc });
  const query = node();
  const panel = node();
  const none = { results: [], truncated: false };
  const search = vi.fn(async () => none);
  const searchContents = vi.fn(async () => none);
  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: form as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: panel as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: node() as unknown as HTMLButtonElement,
      summary: node() as unknown as HTMLElement,
      results: node() as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      isBusy: () => false,
      search,
      searchContents,
      open: async () => {},
      notify: () => () => {},
    });
    query.emit("compositionstart");
    query.value = "𠮷";
    query.emit("input", { isComposing: true });
    query.emit("compositionend");
    query.emit("focus");
    await vi.advanceTimersByTimeAsync(220);
    expect(panel.hidden).toBe(true);
    expect(search).not.toHaveBeenCalled();

    query.value += "野";
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(panel.hidden).toBe(false);
    expect(search).toHaveBeenCalledExactlyOnceWith("𠮷野", expect.any(AbortSignal));
    expect(searchContents).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("labels an empty partial filename search without claiming the result limit was reached", async () => {
  const doc = { createElement: node, addEventListener() {} };
  const query = Object.assign(node(), { value: "report" });
  const summary = node();
  const results = node();
  const notify = vi.fn<(message: string) => () => void>(() => () => {});
  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: Object.assign(node(), { ownerDocument: doc }) as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: node() as unknown as HTMLButtonElement,
      summary: summary as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      search: async () => ({ results: [], truncated: true }),
      searchContents: async () => ({ results: [], truncated: false }),
      isBusy: () => false,
      open: async () => {},
      notify,
    });
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(summary.textContent).toBe("0件 · 途中まで");
    expect(results.childElementCount).toBe(0);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      "検索結果は途中までです。必要に応じて検索範囲を絞ってください。",
    );
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([
  [
    { results: [], truncated: false, skipped: "excluded-root" },
    "検索対象外",
    "このフォルダは全文検索の対象外です。ファイル名検索は使えます。",
  ],
  [{ results: [], truncated: false }, "0行", "全文検索 0件"],
  [
    { results: [], truncated: true },
    "0行 · 途中まで",
    "全文検索 0件（途中まで。語句またはトップフォルダを絞ってください。）",
  ],
] as const)("announces why a full-text result is empty: %s", async (data, label, message) => {
  const doc = { createElement: node, addEventListener() {} };
  const query = Object.assign(node(), { value: "report" });
  const contents = node();
  const summary = node();
  const results = node();
  const notify = vi.fn<(message: string) => () => void>(() => () => {});
  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: Object.assign(node(), { ownerDocument: doc }) as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: contents as unknown as HTMLButtonElement,
      summary: summary as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      search: async () => ({ results: [], truncated: false }),
      searchContents: async () => ({ ...data, results: [] }),
      isBusy: () => false,
      open: async () => {},
      notify,
    });

    contents.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(summary.textContent).toBe(label);
    expect(notify).toHaveBeenCalledExactlyOnceWith(message);
    expect(results.hidden).toBe(true);
    expect(contents.getAttribute("aria-pressed")).toBe("true");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each(["path", "content"] as const)(
  "retries a failed %s search from the selected mode without duplicating an active retry",
  async (mode) => {
    const doc = { createElement: node, addEventListener() {} };
    const form = Object.assign(node(), { ownerDocument: doc });
    const query = Object.assign(node(), { value: "資料 [*]" });
    const paths = node();
    const contents = node();
    const results = node();
    const notify = vi.fn<(message: string) => () => void>(() => () => {});
    const failure = "一時的に検索できません。";
    const selected = mode === "path" ? paths : contents;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const acquire = vi.fn<(value: string, signal: AbortSignal) => Promise<void>>();
    acquire.mockRejectedValueOnce(new Error(failure)).mockReturnValueOnce(pending);
    const search = vi.fn(async (value: string, signal: AbortSignal) => {
      await acquire(value, signal);
      return {
        results: [{ id: "local", name: "資料.md", displayPath: "資料.md", directory: false }],
        truncated: false,
      };
    });
    const searchContents = vi.fn(async (value: string, signal: AbortSignal) => {
      await acquire(value, signal);
      return {
        results: [{ id: "local", displayPath: "資料.md", line: 3, snippet: "資料 [*]" }],
        truncated: false,
      };
    });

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

      if (mode === "path") query.emit("input");
      else selected.onclick?.();
      await vi.advanceTimersByTimeAsync(220);
      expect(notify).toHaveBeenLastCalledWith(failure);
      expect(selected.getAttribute("aria-pressed")).toBe("true");
      expect(acquire).toHaveBeenCalledTimes(1);

      selected.onclick?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(acquire.mock.calls[1]?.[0]).toBe("資料 [*]");
      selected.onclick?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(acquire.mock.calls[1]?.[1].aborted).toBe(false);

      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(results.childElementCount).toBe(1);
      selected.onclick?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(mode === "path" ? searchContents : search).not.toHaveBeenCalled();

      query.value = "";
      query.emit("input");
      selected.onclick?.();
      await vi.advanceTimersByTimeAsync(220);
      expect(acquire).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

const lateReplies = [
  {
    results: [{ id: "old", displayPath: "old.txt", line: 2, snippet: "old match" }],
    truncated: false,
  },
  { results: [], truncated: false, skipped: "excluded-root" },
  new Error("superseded search failed"),
] satisfies (ContentSearch | Error)[];

it.each(lateReplies)("ignores a late full-text reply after changing query: %s", async (reply) => {
  const doc = { createElement: node, addEventListener() {} };
  const form = Object.assign(node(), { ownerDocument: doc });
  const query = Object.assign(node(), { value: "original full text" });
  const paths = node();
  const contents = node();
  const summary = node();
  const results = node();
  const notify = vi.fn<(message: string) => () => void>(() => () => {});
  let complete!: (value: ContentSearch | Error) => void;
  const waiting = new Promise<ContentSearch>((resolve, reject) => {
    complete = (value) => {
      if (value instanceof Error) reject(value);
      else resolve(value);
    };
  });
  const searchContents = vi.fn<(value: string, signal: AbortSignal) => Promise<ContentSearch>>(
    () => waiting,
  );
  const search = vi.fn(async () => ({
    results: [{ id: "latest", name: "latest.txt", displayPath: "latest.txt", directory: false }],
    truncated: false,
  }));

  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: form as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: paths as unknown as HTMLButtonElement,
      contents: contents as unknown as HTMLButtonElement,
      summary: summary as unknown as HTMLElement,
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
    expect(searchContents).toHaveBeenCalledExactlyOnceWith(
      "original full text",
      expect.any(AbortSignal),
    );
    expect(searchContents.mock.calls[0]?.[1].aborted).toBe(false);

    for (const value of ["intermediate", "latest"]) {
      query.value = value;
      query.emit("input");
      await vi.advanceTimersByTimeAsync(220);
      expect(search).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
      expect(results.childElementCount).toBe(0);
      expect(paths.getAttribute("aria-pressed")).toBe("true");
    }
    expect(searchContents.mock.calls[0]?.[1].aborted).toBe(true);

    complete(reply);
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledExactlyOnceWith("latest", expect.any(AbortSignal));
    expect(notify).toHaveBeenCalledExactlyOnceWith("1件");
    expect(summary.textContent).toBe("1件");
    expect(results.childElementCount).toBe(1);
    expect(form.getAttribute("aria-busy")).toBeUndefined();
    paths.onclick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("cancels an obsolete filename lookup and releases its slot for the next query", async () => {
  const doc = { createElement: node, addEventListener() {} };
  const query = Object.assign(node(), { value: "older" });
  const results = node();
  const notify = vi.fn<(message: string) => () => void>(() => () => {});
  function waitForAbort(_value: string, signal: AbortSignal): Promise<HeaderSearch> {
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("obsolete")), { once: true });
    });
  }
  const search = vi
    .fn(waitForAbort)
    .mockImplementationOnce(waitForAbort)
    .mockResolvedValueOnce({
      results: [{ id: "latest", name: "latest.txt", displayPath: "latest.txt", directory: false }],
      truncated: false,
    });
  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    const controls = bindHeaderSearch({
      form: Object.assign(node(), { ownerDocument: doc }) as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: node() as unknown as HTMLButtonElement,
      summary: node() as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      isBusy: () => false,
      search,
      searchContents: async () => ({ results: [], truncated: false }),
      open: async () => {},
      notify,
    });
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    const first = search.mock.calls[0]?.[1];
    expect(first?.aborted).toBe(false);
    query.value = "latest";
    query.emit("input");
    expect(first?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(220);
    expect(search.mock.calls.map(([value]) => value)).toEqual(["older", "latest"]);
    expect(search.mock.calls[1]?.[1].aborted).toBe(false);
    expect(results.childElementCount).toBe(1);
    expect(notify).toHaveBeenCalledExactlyOnceWith("1件");
    query.value = "closed";
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    const closing = search.mock.calls[2]?.[1];
    expect(closing?.aborted).toBe(false);
    controls.clear();
    expect(closing?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(results.childElementCount).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("leaves newer actions visible when a search closes, becomes too short or starts loading", async () => {
  const status = node();
  const results = node();
  const doc = {
    createElement: node,
    getElementById: (id: string) => (id === "status" ? status : null),
    addEventListener() {},
  };
  const form = Object.assign(node(), { ownerDocument: doc });
  const query = Object.assign(node(), { value: "最初の検索", focus() {} });
  const panel = node();
  const noMatches = { results: [], truncated: false };
  let complete!: (result: HeaderSearch) => void;
  const pending = new Promise<HeaderSearch>((resolve) => {
    complete = resolve;
  });
  const search = vi.fn<(value: string) => Promise<HeaderSearch>>();
  search.mockResolvedValueOnce(noMatches).mockResolvedValueOnce(noMatches).mockReturnValue(pending);
  let busy = false;

  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    const controls = bindHeaderSearch({
      form: form as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: panel as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: node() as unknown as HTMLButtonElement,
      summary: node() as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      isBusy: () => busy,
      search,
      searchContents: vi.fn(async () => noMatches),
      open: async () => {},
      notify: announce,
    });

    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(status.textContent).toBe("0件");
    announce("他の操作が完了しました。");
    form.emit("keydown", { key: "Escape", preventDefault() {} });
    expect(panel.hidden).toBe(true);
    expect(query.value).toBe("");
    expect(status.textContent).toBe("他の操作が完了しました。");

    query.value = "もう一度検索";
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(status.textContent).toBe("0件");
    announce("別の操作が完了しました。");
    query.value = "一";
    query.emit("input");
    expect(panel.hidden).toBe(true);
    expect(status.textContent).toBe("別の操作が完了しました。");

    busy = true;
    controls.setBusy(true);
    query.value = "まだ開始しない";
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(search).toHaveBeenCalledTimes(2);
    expect(status.textContent).toBe("別の操作が完了しました。");

    busy = false;
    controls.setBusy(false);
    query.value = "正しいファイル";
    query.emit("input");
    await vi.advanceTimersByTimeAsync(220);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toBe("別の操作が完了しました。");
    complete({
      results: [
        {
          id: "file",
          name: "正しいファイル.txt",
          displayPath: "正しいファイル.txt",
          directory: false,
        },
      ],
      truncated: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(status.textContent).toBe("1件");
    expect(results.childElementCount).toBe(1);
    expect(form.getAttribute("aria-busy")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("finishes the current filename search before Enter can retry a completed empty result", async () => {
  const doc = { createElement: node, addEventListener() {} };
  const form = Object.assign(node(), { ownerDocument: doc });
  const query = Object.assign(node(), { value: "report" });
  const results = node();
  const summary = node();
  const none = { results: [], truncated: false };
  let complete!: (result: HeaderSearch) => void;
  const first = new Promise<HeaderSearch>((resolve) => {
    complete = resolve;
  });
  const search = vi.fn<(value: string) => Promise<HeaderSearch>>();
  search.mockReturnValueOnce(first).mockResolvedValueOnce({
    results: [{ id: "report", name: "report.txt", displayPath: "report.txt", directory: false }],
    truncated: false,
  });
  const searchContents = vi.fn(async () => none);
  const submit = () => form.onsubmit?.({ preventDefault() {} });

  vi.useFakeTimers();
  vi.stubGlobal("document", doc);
  try {
    bindHeaderSearch({
      form: form as unknown as HTMLFormElement,
      query: query as unknown as HTMLInputElement,
      panel: node() as unknown as HTMLElement,
      paths: node() as unknown as HTMLButtonElement,
      contents: node() as unknown as HTMLButtonElement,
      summary: summary as unknown as HTMLElement,
      results: results as unknown as HTMLElement,
      loading: node() as unknown as HTMLElement,
      isBusy: () => false,
      search,
      searchContents,
      open: async () => {},
      notify: () => () => {},
    });

    query.emit("input");
    await vi.advanceTimersByTimeAsync(100);
    expect(search).not.toHaveBeenCalled();
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledExactlyOnceWith("report", expect.any(AbortSignal));

    submit();
    submit();
    await vi.advanceTimersByTimeAsync(0);
    complete(none);
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledExactlyOnceWith("report", expect.any(AbortSignal));
    expect(summary.textContent).toBe("0件");
    expect(results.hidden).toBe(true);

    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledTimes(2);
    expect(summary.textContent).toBe("1件");
    expect(results.hidden).toBe(false);
    expect(searchContents).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
