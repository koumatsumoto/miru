import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  Content,
  Resource,
  Stage,
  ViewContext,
  ViewerOperation,
} from "../src/shared/viewer-api";
import { ApiError, reconnect, type ViewerClient } from "../src/web/api";
import type { CodeSource, PreviewSource } from "../src/web/file-modes";
import { renderPreview } from "../src/web/preview/document";
import { createCodeRangeGutter } from "../src/web/reading/code-range-gutter";
import { renderSource } from "../src/web/reading/source-view";
import { createFilePane } from "../src/web/file-pane";
import { notify } from "../src/web/dom";
import type { TabView } from "../src/web/tab-view";

vi.mock("../src/web/diff", () => ({
  renderDiff: async (_before: string, after: string) => rendered(after).element,
}));

vi.mock("../src/web/reading/source-view", () => ({
  renderSource: vi.fn((source: CodeSource) =>
    source.kind === "text"
      ? { ...rendered(source.text), source: source.text }
      : rendered(source.kind === "svg" ? source.data : source.text),
  ),
}));

vi.mock("../src/web/preview/document", () => ({
  renderPreview: vi.fn(
    async (
      source: PreviewSource,
      _theme: string,
      resource: (reference: string) => Promise<Resource>,
    ) => {
      if (source.kind === "markdown") await resource("image.png");
      return rendered(source.kind === "markdown" ? source.text : source.data).element;
    },
  ),
}));

vi.mock("../src/web/reading/code-range-gutter", () => ({
  createCodeRangeGutter: vi.fn(),
}));
vi.mock("../src/web/theme", () => ({ currentTheme: () => "light" }));

function rendered(text: string) {
  const element = document.createElement("div");
  element.textContent = text;
  return { element };
}

function stubElement() {
  const attributes = new Map<string, string>();
  return {
    textContent: "",
    hidden: false,
    disabled: false,
    classList: { toggle: () => false },
    replaceChildren(...children: { textContent: string }[]) {
      this.textContent = children.map((child) => child.textContent).join("");
    },
    append(...children: { textContent: string }[]) {
      this.textContent += children.map((child) => child.textContent).join("");
    },
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    getAttribute: (name: string) => attributes.get(name),
    removeAttribute: (name: string) => attributes.delete(name),
  };
}

interface Request {
  op: ViewerOperation;
  input: unknown;
  signal: AbortSignal | undefined;
  respond(value: unknown): void;
  fail(reason: Error): void;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function fixture(stages: Stage[] | "manual" = []) {
  const content = stubElement();
  const fileName = stubElement();
  const status = stubElement();
  const diffOptions = { ...stubElement(), contains: () => false };
  const stage = {
    ...stubElement(),
    value: "unstaged",
    options: [
      { value: "unstaged", disabled: false },
      { value: "staged", disabled: false },
    ],
  };
  const buttons = {
    preview: { ...stubElement(), dataset: { mode: "preview" } },
    code: { ...stubElement(), dataset: { mode: "code" } },
    diff: { ...stubElement(), dataset: { mode: "diff" } },
  };
  const elements = new Map([
    ["content", content],
    ["file-bar", stubElement()],
    ["file-name", fileName],
    ["external", stubElement()],
    ["diff-options", diffOptions],
    ["stage", stage],
    ["status", status],
  ]);
  vi.stubGlobal("document", {
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelectorAll: () => Object.values(buttons),
    createElement: stubElement,
  });

  // A simulated transport can still settle after abort; the pane must ignore it.
  const requests: Request[] = [];
  const waiting: { op: ViewerOperation | undefined; resolve: (request: Request) => void }[] = [];
  const api = (
    op: ViewerOperation,
    input: unknown,
    _context?: ViewContext | null,
    signal?: AbortSignal,
  ) => {
    if (op === "diff-stages" && stages !== "manual") return Promise.resolve({ stages });
    const { promise, resolve, reject } = deferred<unknown>();
    const request = { op, input, signal, respond: resolve, fail: reject };
    const waiter = waiting.findIndex((wait) => !wait.op || wait.op === op);
    if (waiter >= 0) waiting.splice(waiter, 1)[0]?.resolve(request);
    else requests.push(request);
    return promise;
  };
  function next(op?: ViewerOperation) {
    const match = requests.findIndex((request) => !op || request.op === op);
    const request = match < 0 ? undefined : requests.splice(match, 1)[0];
    if (request) return Promise.resolve(request);
    const wait = deferred<Request>();
    waiting.push({ op, resolve: wait.resolve });
    return wait.promise;
  }
  return {
    pane: createFilePane(api as unknown as ViewerClient),
    next,
    content,
    fileName,
    status,
    buttons,
    diffOptions,
    stage,
  };
}

const entry = (name: string) => ({ name, id: name });
const text = (text: string, mime = "text/plain"): Content => ({
  text,
  mime,
  data: "",
  binary: false,
});
function view(mode: TabView["mode"] = "preview"): TabView {
  return {
    context: { root: "/view", selected: null, diffMode: mode === "diff" },
    stage: "unstaged",
    mode,
    expanded: [],
  };
}
afterEach(() => vi.unstubAllGlobals());

it("aborts an obsolete file read without clearing the replacement's loading state", async () => {
  const { pane, next, content, fileName, status } = fixture();
  const previous = pane.show(entry("old.txt"), view());
  const old = await next();
  const current = pane.show(entry("new.txt"), view());
  const fresh = await next();

  old.fail(new Error("stale read"));
  await previous;
  const busyBeforeCompletion = content.getAttribute("aria-busy");
  fresh.respond(text("new text"));
  await current;

  expect(old.op).toBe("read");
  expect(old.signal?.aborted).toBe(true);
  expect(fresh.signal?.aborted).toBe(false);
  expect(busyBeforeCompletion).toBe("true");
  expect(content.getAttribute("aria-busy")).toBeUndefined();
  expect(fileName.textContent).toBe("new.txt");
  expect(content.textContent).toBe("new text");
  expect(status.textContent).toBe("");
});

it("aborts a pending diff when the pane's selection is cleared", async () => {
  const { pane, next, content, fileName } = fixture(["unstaged"]);
  const previous = pane.show(entry("old.txt"), view("diff"));
  const source = await next();
  const diff = await next();
  await pane.show(null, view());
  diff.respond({ before: "before", after: "obsolete diff", binary: false });
  await previous;

  expect(diff.op).toBe("diff");
  expect(diff.signal?.aborted).toBe(true);
  expect(source.signal?.aborted).toBe(true);
  expect(content.textContent).toBe("");
  expect(fileName.textContent).toBe("");
  expect(content.getAttribute("aria-busy")).toBeUndefined();
});

it("aborts an obsolete Markdown image when the selection changes", async () => {
  const { pane, next, content } = fixture();
  const previous = pane.show(entry("old.md"), view());
  const markdown = await next();
  markdown.respond(text("old document", "text/markdown"));
  const image = await next();

  const current = pane.show(entry("new.txt"), view());
  const fresh = await next();
  fresh.respond(text("latest pane"));
  await current;
  image.respond({ mime: "image/png", data: "example" });
  await previous;

  expect(image.op).toBe("resource");
  expect(markdown.signal?.aborted).toBe(true);
  expect(image.signal?.aborted).toBe(true);
  expect(fresh.signal?.aborted).toBe(false);
  expect(content.textContent).toBe("latest pane");
});

it("retires the last rendered view on a mode change without throwing away the file read", async () => {
  const { pane, next, content } = fixture();
  const file = entry("notes.md");
  const code = pane.show(file, view("code"));
  const source = await next("read");
  source.respond(text("notes", "text/markdown"));
  await code;
  const codeSignal = vi.mocked(renderSource).mock.lastCall?.[2];
  expect(codeSignal?.aborted).toBe(false);

  const display = pane.show(file, view("preview"), "redisplay");
  const image = await next("resource");
  const previewSignal = vi.mocked(renderPreview).mock.lastCall?.[3];
  expect(codeSignal?.aborted).toBe(true);
  expect(source.signal?.aborted).toBe(false);
  expect(image.signal).toBe(previewSignal);
  image.respond({ mime: "image/png", data: "example" });
  await display;
  expect(content.textContent).toBe("notes");
  expect(previewSignal?.aborted).toBe(false);

  await pane.show(null, view());
  expect(previewSignal?.aborted).toBe(true);
  expect(source.signal?.aborted).toBe(true);
});

it("shows a single encoding notice for unreadable Markdown without attempting preview or resources", async () => {
  const { pane, next, content, buttons } = fixture();
  const file = entry("notes.md");
  const preview = vi.mocked(renderPreview);
  preview.mockClear();
  pane.updateControls(file, false);
  const read = pane.show(file, view());
  (await next("read")).respond({ ...text("", "text/markdown"), binary: true });
  await read;
  expect(content.textContent).toBe("バイナリまたはUTF-8以外のテキストは表示できません。");
  expect(buttons.preview.hidden).toBe(true);
  expect(buttons.code.hidden).toBe(true);
  expect(preview).not.toHaveBeenCalled();
});

it("still reports the active read's error and clears it on the next selection", async () => {
  const { pane, next, content, status } = fixture();
  const failing = pane.show(entry("gone.txt"), view());
  (await next()).fail(new Error("Cannot read this file"));
  await failing;
  expect(content.textContent).toBe("Cannot read this file");
  expect(status.textContent).toBe("Cannot read this file");

  const current = pane.show(entry("new.txt"), view());
  (await next()).respond(text("recovered"));
  await current;
  expect(content.textContent).toBe("recovered");
  expect(status.textContent).toBe("");
});

it.each(["read", "diff"] as const)(
  "shows a late %s error in its pane without replacing a newer action's status",
  async (op) => {
    const { pane, next, content, status } = fixture(op === "diff" ? ["unstaged"] : []);
    const opening = pane.show(entry("report.txt"), view(op === "diff" ? "diff" : "code"));
    if (op === "diff") (await next("read")).respond(text("working copy"));
    const pending = await next(op);
    notify("パスをコピーしました。");
    pending.fail(new Error("File is no longer available"));
    await opening;
    expect(content.textContent).toBe("File is no longer available");
    expect(status.textContent).toBe("パスをコピーしました。");
    await pane.show(null, view());
    expect(status.textContent).toBe("パスをコピーしました。");
  },
);

it("distinguishes an explained diff fallback from no changes and respects newer notices", async () => {
  const { pane, next, content, status } = fixture("manual");
  const reason = "競合が未解決です。Miruの外で解決してください。";
  const conflicted = pane.show(entry("conflicted.txt"), view("diff"));
  (await next("read")).respond(text("working copy"));
  (await next("diff-stages")).respond({ stages: [], message: reason });
  await conflicted;
  expect(content.textContent).toBe("working copy");
  expect(status.textContent).toBe(reason);

  const clean = pane.show(entry("clean.txt"), view("diff"));
  (await next("read")).respond(text("clean contents"));
  (await next("diff-stages")).respond({ stages: [] });
  await clean;
  expect(status.textContent).toBe("");

  const later = pane.show(entry("slow.txt"), view("diff"));
  (await next("read")).respond(text("available"));
  notify("パスをコピーしました。");
  (await next("diff-stages")).fail(new Error("internal transport detail"));
  await later;
  expect(content.textContent).toBe("available");
  expect(status.textContent).toBe("パスをコピーしました。");
});

it.each([
  ["code", false, false],
  ["preview", false, false],
  ["code", true, false],
  ["code", false, true],
  ["diff", false, false],
] as const)(
  "reports why %s fell back to Git (line request: %s, later notice: %s)",
  async (mode, atLine, laterNotice) => {
    const { pane, next, content, status } = fixture(["staged"]);
    const reason = "原文を取得できませんでした。";
    const shown = pane.show(
      entry("report.md"),
      view(mode),
      "select",
      atLine ? { from: 2, to: 2 } : undefined,
    );
    (await next("read")).fail(new Error(reason));
    const diff = await next("diff");
    if (laterNotice) notify("パスをコピーしました。");
    const gitNotice = laterNotice ? "Gitでファイル名が変わりました。" : "";
    diff.respond({ before: "", after: "staged contents", binary: false, notice: gitNotice });
    await shown;
    expect(content.textContent).toBe(
      (mode === "diff" ? "" : `原文の代わりにGitの差分を表示しています。${reason}`) +
        gitNotice +
        "staged contents",
    );
    expect(status.textContent).toBe(
      laterNotice ? "パスをコピーしました。" : mode === "diff" ? "" : reason,
    );
  },
);

it("keeps the reconnection instructions when the diff-stage request loses its session", async () => {
  const { pane, next, content, status } = fixture("manual");
  const shown = pane.show(entry("readable.txt"), view("diff"));
  (await next("read")).respond(text("already available"));
  (await next("diff-stages")).fail(new ApiError("internal detail", 403));
  await shown;
  expect(content.textContent).toBe("already available");
  expect(status.textContent).toBe(reconnect);
});

it("does not publish a delayed diff fallback after the user selects another file", async () => {
  const { pane, next, content, status } = fixture("manual");
  const previous = pane.show(entry("slow.txt"), view("diff"));
  (await next("read")).respond(text("old"));
  const stale = await next("diff-stages");
  const latest = pane.show(entry("current.txt"), view("code"));
  (await next("read")).respond(text("current"));
  (await next("diff-stages")).respond({ stages: [] });
  await latest;
  stale.respond({ stages: [], message: "以前のファイルは比較できません。" });
  await previous;
  expect(stale.signal?.aborted).toBe(true);
  expect(content.textContent).toBe("current");
  expect(status.textContent).toBe("");
});

it("reselects the same row to retry the file and Git, but reuses both when changing its view", async () => {
  const { pane, next, content, buttons } = fixture("manual");
  const file = entry("notes.md");
  pane.updateControls(file, false);
  const first = pane.show(file, view("code"), "select");
  (await next("read")).fail(new Error("File busy"));
  (await next("diff-stages")).respond({ stages: [] });
  await first;
  expect(content.textContent).toBe("File busy");

  const retry = pane.show(file, view("code"), "select");
  (await next("read")).respond(text("fresh Markdown", "text/markdown"));
  (await next("diff-stages")).respond({ stages: ["staged"] });
  await retry;
  expect(content.textContent).toBe("fresh Markdown");
  expect(buttons.diff.disabled).toBe(false);

  const sameFile = { ...file };
  pane.updateControls(sameFile, false);
  const preview = pane.show(sameFile, view("preview"), "redisplay");
  (await next("resource")).respond({ mime: "image/png", data: "preview" });
  await preview;
  expect(content.textContent).toBe("fresh Markdown");
  const compare = pane.show(sameFile, view("diff"), "redisplay");
  const diff = await next("diff");
  expect(diff.input).toEqual({ id: file.id, stage: "staged", knownCandidates: ["staged"] });
  diff.respond({ before: "old", after: "changed", binary: false });
  await compare;
  expect(content.textContent).toBe("changed");
});

it("disables removed file modes without switching the pane", async () => {
  const { pane, next, content, buttons, diffOptions, stage } = fixture("manual");
  const file = entry("old.txt");
  pane.updateControls(file, false);
  const reading = pane.show(file, view());
  (await next("read")).respond(text("snapshot"));
  (await next("diff-stages")).respond({ stages: [] });
  await reading;
  expect(buttons.preview.disabled).toBe(true);
  expect(buttons.code.disabled).toBe(false);
  expect(buttons.code.getAttribute("aria-pressed")).toBe("true");

  const deleted = { ...file, deleted: true };
  pane.updateControls(deleted, false);
  pane.observeDeletion(deleted, view());
  const deletion = await next("diff-stages");
  deletion.respond({ stages: ["staged"] });
  await vi.waitFor(() => expect(buttons.diff.disabled).toBe(false));
  expect(buttons.preview.disabled).toBe(true);
  expect(buttons.code.disabled).toBe(true);
  expect(buttons.code.getAttribute("aria-pressed")).toBe("true");
  expect(buttons.diff.getAttribute("aria-pressed")).toBe("false");
  expect(diffOptions.hidden).toBe(true);

  expect(content.textContent).toBe("snapshot");
  expect(content.getAttribute("aria-busy")).toBeUndefined();

  const compare = pane.show(deleted, view("diff"), "redisplay");
  const diff = await next("diff");
  expect(diff.input).toEqual({ id: file.id, stage: "staged", knownCandidates: ["staged"] });
  diff.respond({ before: "before", after: "", binary: false });
  await compare;
  expect(buttons.code.getAttribute("aria-pressed")).toBe("false");
  expect(buttons.diff.getAttribute("aria-pressed")).toBe("true");
  expect(diffOptions.hidden).toBe(false);
  expect(stage.value).toBe("staged");
  expect(stage.options.map((option) => option.disabled)).toEqual([true, false]);
});

it("switches a pending source read to the available diff when deletion is discovered", async () => {
  const { pane, next, content, status } = fixture("manual");
  const file = entry("pending.txt");
  pane.updateControls(file, false);
  const reading = pane.show(file, view());
  const read = await next("read");
  const originalGit = await next("diff-stages");
  const deleted = { ...file, deleted: true };
  pane.updateControls(deleted, false);
  pane.observeDeletion(deleted, view());
  expect(read.signal?.aborted).toBe(true);
  expect(originalGit.signal?.aborted).toBe(true);

  (await next("diff-stages")).respond({ stages: ["unstaged"] });
  (await next("diff")).respond({
    before: "before deletion",
    after: "",
    binary: false,
  });
  read.fail(new Error("Cannot read the removed file"));
  originalGit.respond({ stages: [] });
  await reading;
  await vi.waitFor(() => expect(pane.isShowing("diff")).toBe(true));
  expect(content.getAttribute("aria-busy")).toBeUndefined();
  expect(status.textContent).toBe("");
});

it("renders source while Git checks run and ignores a late Git reply after selection changes", async () => {
  const { pane, next, content, buttons, stage } = fixture("manual");
  const old = entry("old.txt");
  pane.updateControls(old, false);
  const reading = pane.show(old, view());
  const oldGit = await next("diff-stages");
  (await next("read")).respond(text("old text"));
  await reading;
  expect(content.textContent).toBe("old text");
  expect(buttons.diff.disabled).toBe(true);

  const fresh = entry("fresh.txt");
  pane.updateControls(fresh, false);
  const opened = pane.show(fresh, view("diff"));
  const freshGit = await next("diff-stages");
  const freshRead = await next("read");
  freshGit.respond({ stages: ["staged"] });
  const diff = await next("diff");
  expect(diff.input).toEqual({ id: fresh.id, stage: "staged", knownCandidates: ["staged"] });
  diff.respond({ before: "before", after: "fresh diff", binary: false });
  await opened;
  expect(content.textContent).toBe("fresh diff");
  expect(buttons.code.disabled).toBe(true);

  oldGit.respond({ stages: ["unstaged"] });
  freshRead.respond(text("fresh source"));
  await vi.waitFor(() => expect(buttons.code.disabled).toBe(false));
  expect(oldGit.signal?.aborted).toBe(true);
  expect(content.textContent).toBe("fresh diff");
  expect(stage.options.map((option) => option.disabled)).toEqual([true, false]);
});

it("explains when a deleted file has no usable comparison", async () => {
  const { pane, next, content, buttons, diffOptions } = fixture("manual");
  const file = { ...entry("deleted.txt"), deleted: true };
  pane.updateControls(file, false);
  const opened = pane.show(file, view());
  const git = await next();
  expect(git.op).toBe("diff-stages");
  git.respond({ stages: [] });
  await opened;
  expect(buttons.diff.disabled).toBe(true);
  expect(diffOptions.hidden).toBe(true);
  expect(content.textContent).toBe("表示できる差分がありません。");
});

function mockGutter(outOfRange = false) {
  return vi
    .mocked(createCodeRangeGutter)
    .mockClear()
    .mockImplementation(() => ({
      element: document.createElement("div"),
      locationOutOfRange: outOfRange,
      selection: () => undefined,
      reveal() {},
      dispose() {},
    }));
}

it.each([
  { name: "same-file sync", nextFile: "read.ts", newer: undefined, expected: { from: 2, to: 3 } },
  { name: "another file", nextFile: "other.ts", newer: undefined, expected: undefined },
  {
    name: "a new explicit location",
    nextFile: "read.ts",
    newer: { from: 1, to: 1 },
    expected: { from: 1, to: 1 },
  },
])(
  "keeps only the applicable pending source range across $name",
  async ({ nextFile, newer, expected }) => {
    const { pane, next } = fixture();
    const makeGutter = mockGutter();
    const opened = pane.show(entry("read.ts"), view("code"), "select", { from: 2, to: 3 });
    const original = await next();
    const first = pane.show(
      entry(nextFile),
      view("code"),
      nextFile === "read.ts" ? "sync" : "select",
      newer,
    );
    const firstRead = await next();
    const last = pane.show(entry(nextFile), view("code"), "sync");
    const lastRead = await next();
    const fileContent = { ...text("one\r\ntwo\r\nthree"), relativePath: nextFile };
    lastRead.respond(fileContent);
    await last;
    firstRead.respond(fileContent);
    original.respond(fileContent);
    await Promise.all([opened, first]);
    expect(makeGutter).toHaveBeenCalledTimes(1);
    expect(makeGutter.mock.calls[0]?.[1].location).toEqual(expected);

    // A new page owns a new pane. Re-reading the same file must not replay the old hint.
    const reload = fixture();
    const reread = reload.pane.show(entry(nextFile), view("code"), "sync");
    (await reload.next()).respond(fileContent);
    await reread;
    expect(makeGutter).toHaveBeenCalledTimes(2);
    expect(makeGutter.mock.calls[1]?.[1].location).toBeUndefined();
  },
);

it.each([
  { nextFile: "read.ts", nextMode: "code" as const, sameView: true, expected: { from: 2, to: 3 } },
  { nextFile: "other.ts", nextMode: "code" as const, sameView: false, expected: undefined },
  { nextFile: "read.ts", nextMode: "preview" as const, sameView: false, expected: undefined },
])(
  "recovers only an unread explicit range on a manual sync: $nextFile $nextMode",
  async ({ nextFile, nextMode, sameView, expected }) => {
    const { pane, next, content, status } = fixture();
    const makeGutter = mockGutter();
    const location = { from: 2, to: 3 };
    const opened = pane.show(entry("read.ts"), view("code"), "select", location);
    (await next()).fail(new Error("Unreadable"));
    await opened;
    expect(content.textContent).toBe("Unreadable");
    expect(makeGutter).not.toHaveBeenCalled();
    const reopened = pane.show(entry(nextFile), view(nextMode), sameView ? "sync" : "select");
    const mime = nextMode === "preview" ? "text/markdown" : "text/plain";
    const file = { ...text("one\ntwo\nthree", mime), relativePath: nextFile };
    (await next()).respond(file);
    if (nextMode === "preview")
      (await next("resource")).respond({ mime: "image/png", data: "example" });
    await reopened;
    expect(status.textContent).toBe("");
    if (nextMode === "code") {
      expect(makeGutter).toHaveBeenCalledTimes(1);
      expect(makeGutter.mock.calls[0]?.[1].location).toEqual(expected);
    } else {
      expect(makeGutter).not.toHaveBeenCalled();
    }
    // A successful display consumes the old hint. Future syncs follow the reader, not the CLI.
    const synced = pane.show(
      entry(nextFile),
      view("code"),
      nextMode === "code" ? "sync" : "select",
    );
    (await next()).respond(file);
    await synced;
    expect(makeGutter.mock.lastCall?.[1].location).toBeUndefined();
  },
);

it.each([
  ["short.txt", "指定された行はファイルの範囲外です。"],
  ["data.bin", "行番号はUTF-8のコード表示でのみ指定できます。"],
  ["image.png", "行番号はUTF-8のコード表示でのみ指定できます。"],
  ["manual.pdf", "行番号はUTF-8のコード表示でのみ指定できます。"],
])("only the current action owns a delayed location notice for %s", async (name, message) => {
  for (const newer of ["none", "before completion", "after completion"]) {
    const { pane, next, content, status } = fixture();
    const file = entry(name);
    const copied = "パスをコピーしました。";
    mockGutter(name === "short.txt");
    const opened = pane.show(file, view("code"), "select", { from: 88, to: 88 });
    if (newer === "before completion") notify(copied);
    if (name !== "manual.pdf") {
      (await next()).respond({
        ...text("short"),
        ...(name === "image.png" && { mime: "image/png", data: "image" }),
        binary: name === "data.bin",
        relativePath: name,
      });
    }
    await opened;
    const expected = newer === "before completion" ? copied : message;
    expect(status.textContent).toBe(expected);
    pane.updateControls(file, false);
    expect(status.textContent).toBe(expected);
    if (newer === "after completion") notify(message); // Identical text can belong to a new action.
    const latest = pane.show(entry("other.txt"), view("code"));
    (await next()).respond(text("valid other file"));
    await latest;
    expect(content.textContent).toBe("valid other file");
    expect(status.textContent).toBe(newer === "none" ? "" : expected);
  }
});
