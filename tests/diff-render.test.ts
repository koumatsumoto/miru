import { afterEach, expect, it, vi } from "vite-plus/test";
import { diffLines } from "@koumatsumoto/miru-diff";
import { bindDiffNavigation } from "../src/web/diff-navigation";
import { renderDiff } from "../src/web/diff";

afterEach(() => vi.unstubAllGlobals());

class ElementFixture {
  readonly children: ElementFixture[] = [];
  readonly attributes = new Map<string, string>();
  className = "";
  private text = "";
  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.text = value;
    this.children.length = 0;
  }
  onclick?: () => void;
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null;
  }
  append(...nodes: (ElementFixture | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") {
        const text = new ElementFixture();
        text.textContent = node;
        this.children.push(text);
      } else {
        this.children.push(node);
      }
    }
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
}

it("preserves pane numbering, blank lines, gap alignment, and refusal messages at the renderer", async () => {
  vi.stubGlobal("document", { createElement: () => new ElementFixture() });
  const render = async (before: string, after: string) =>
    (await renderDiff(before, after, async (a, b) => {
      const parts = diffLines(a, b);
      return parts ? { status: "ok", parts } : { status: "limit" };
    })) as unknown as ElementFixture;
  const context = "line\r\n\r\n".repeat(2_000);
  const grid = await render(context + "old", context + "new");
  expect(grid.className).toBe("diff-grid");
  const [left, right] = grid.children;
  expect(left.attributes.get("aria-label")).toBe("変更前");
  expect(right.attributes.get("aria-label")).toBe("変更後");
  expect(left.children.slice(1).map((row) => row.className.trim())).toEqual([
    "diff-line",
    "diff-line removed",
    "diff-line gap",
  ]);
  expect(right.children.slice(1).map((row) => row.className.trim())).toEqual([
    "diff-line",
    "diff-line gap",
    "diff-line added",
  ]);
  for (const pane of [left, right]) {
    const [numbers, text] = pane.children[1].children;
    expect(numbers.textContent.split("\n").at(-1)).toBe("4000");
    expect(text.textContent.split("\n").slice(0, 4)).toEqual(["line", " ", "line", " "]);
  }
  expect(left.children[2].children[0].textContent).toBe("4001");
  expect(right.children[3].children[0].textContent).toBe("4001");
  expect((await render("a\n".repeat(15_000), "a\n".repeat(15_000))).className).toBe("diff-grid");
  expect((await render("a\n".repeat(15_000), "a\n".repeat(15_001))).textContent).toContain("3万行");
  expect((await render("", "a\n".repeat(10_001))).textContent).toContain("複雑すぎる");
  const unavailable = (await renderDiff("a", "b", async () => ({
    status: "unavailable",
  }))) as unknown as ElementFixture;
  expect(unavailable.textContent).toContain("ファイルを開き直してください");
});

it("labels different final line endings without changing body text or numbering", async () => {
  vi.stubGlobal("document", { createElement: () => new ElementFixture() });
  for (const [before, after, oldHeading, newHeading] of [
    ["line  ", "line  \n", "変更前（末尾改行: なし）", "変更後（末尾改行: LF）"],
    ["line\r\n", "line\n", "変更前（末尾改行: CRLF）", "変更後（末尾改行: LF）"],
    ["line\r", "line\n", "変更前（末尾改行: CR）", "変更後（末尾改行: LF）"],
    ["line\r", "line", "変更前（末尾改行: CR）", "変更後（末尾改行: なし）"],
    ["line", "line\r", "変更前（末尾改行: なし）", "変更後（末尾改行: CR）"],
    ["old", "new", "変更前", "変更後"],
    ["", "new\n", "変更前", "変更後"],
  ]) {
    const grid = (await renderDiff(before, after, async () => ({
      status: "ok",
      parts: diffLines(before, after)!,
    }))) as unknown as ElementFixture;
    const [left, right] = grid.children;
    expect(left.children[0].textContent).toBe(oldHeading);
    expect(right.children[0].textContent).toBe(newHeading);
    const added = right.children.at(-1)!;
    expect(added.children.map((span) => span.textContent)).toEqual([
      "1",
      after.replace(/\r?\n$/u, ""),
    ]);
  }
});

it("makes neighboring insertion and deletion one stop and separates changes at shared lines", async () => {
  vi.stubGlobal("document", { createElement: () => new ElementFixture() });
  const grid = (await renderDiff(
    "one\r\nbefore\r\nshared\r\nremove\r\n\r\nlast",
    "one\r\nafter\r\nshared\r\n\r\nlast\r\nappend",
    async (before, after) => ({ status: "ok", parts: diffLines(before, after)! }),
  )) as unknown as ElementFixture;
  for (const side of grid.children) {
    const stops = side.children
      .slice(1)
      .filter((row) => row.attributes.has("data-diff-hunk"))
      .map((row) => row.attributes.get("data-diff-hunk"));
    expect(stops).toEqual(["1", "1", "2", "3", "3"]);
  }

  const identical = (await renderDiff("one\n", "one\n", async () => ({
    status: "ok",
    parts: [{ value: "one\n" }],
  }))) as unknown as ElementFixture;
  expect(
    identical.children.map((side) =>
      side.children.slice(1).map((row) => row.children[1].textContent),
    ),
  ).toEqual([["one"], ["one"]]);
  expect(
    identical.children.every((side) =>
      side.children.every((row) => !row.attributes.has("data-diff-hunk")),
    ),
  ).toBe(true);
});

it("aligns matched replacement rows and keeps unchanged text around inline edits selectable", async () => {
  vi.stubGlobal("document", { createElement: () => new ElementFixture() });
  const before = "old only\n<line a>\n\nvalue\n";
  const after = "<line b>\nextra\n\nvalue!\n";
  const grid = (await renderDiff(before, after, async () => ({
    status: "ok",
    parts: [
      {
        value: before,
        removed: true,
        inline: [
          { line: 1, ranges: [{ from: 6, to: 7 }] },
          { line: 2, ranges: [] },
          { line: 3, ranges: [] },
        ],
      },
      {
        value: after,
        added: true,
        inline: [
          { line: 0, ranges: [{ from: 6, to: 7 }] },
          { line: 2, ranges: [] },
          { line: 3, ranges: [{ from: 5, to: 6 }] },
        ],
      },
    ],
  }))) as unknown as ElementFixture;
  const [left, right] = grid.children.map((pane) => pane.children.slice(1));
  const blocks = (rows: ElementFixture[]) =>
    rows.map((row) => row.children.map((span) => span.textContent));
  expect(blocks(left)).toEqual([
    ["1", "old only"],
    ["2", "<line a>"],
    ["", " "],
    ["3\n4", " \nvalue"],
  ]);
  expect(blocks(right)).toEqual([
    ["", " "],
    ["1", "<line b>"],
    ["2", "extra"],
    ["3\n4", " \nvalue!"],
  ]);
  const marked = (rows: ElementFixture[]) =>
    rows.flatMap((row) =>
      row.children[1].children
        .filter((span) => span.className === "diff-inline")
        .map((span) => span.textContent),
    );
  expect(marked(left)).toEqual(["a"]);
  expect(marked(right)).toEqual(["b", "!"]);
  expect([...left, ...right].map((row) => row.getAttribute("data-diff-hunk"))).toEqual(
    Array<string>(8).fill("1"),
  );
});

it("updates changed-file controls when shown, without scanning Explorer mutations while hidden", () => {
  const options = Object.assign(new ElementFixture(), { hidden: true });
  const content = Object.assign(new ElementFixture(), {
    hasAttribute: () => false,
    querySelector: () => null,
  });
  const tree = new ElementFixture();
  const watched = new Map<ElementFixture, Set<() => void>>();
  vi.stubGlobal(
    "MutationObserver",
    class {
      private readonly update: () => void;
      constructor(update: () => void) {
        this.update = update;
      }
      observe(target: ElementFixture, config: MutationObserverInit) {
        if (
          target === options &&
          (!config.attributes ||
            (config.attributeFilter && !config.attributeFilter.includes("hidden")))
        )
          return;
        if (target === tree && !config.childList) return;
        const callbacks = watched.get(target) ?? new Set();
        callbacks.add(this.update);
        watched.set(target, callbacks);
      }
    },
  );
  vi.stubGlobal("document", { createElement: () => new ElementFixture() });
  // Browsers deliver all mutations observed by the same observer in one callback.
  const deliver = (...targets: ElementFixture[]) => {
    for (const callback of new Set(targets.flatMap((target) => [...(watched.get(target) ?? [])])))
      callback();
  };
  let neighbours = { previous: false, next: true };
  const availability = vi.fn(() => neighbours);
  const move = vi.fn();
  bindDiffNavigation(
    options as unknown as HTMLElement,
    content as unknown as HTMLElement,
    tree as unknown as HTMLElement,
    { availability, move },
  );
  const [previous, next] = options.children[1].children;
  deliver(tree);
  deliver(tree);
  expect(availability).not.toHaveBeenCalled();
  options.hidden = false;
  deliver(options, tree);
  expect(availability).toHaveBeenCalledOnce();
  expect(next.getAttribute("aria-disabled")).toBe("false");
  previous.onclick?.();
  next.onclick?.();
  expect(move.mock.calls).toEqual([["next"]]);
  // A queued Explorer mutation reaches the observer after this toolbar was hidden.
  options.hidden = true;
  neighbours = { previous: true, next: false };
  deliver(tree, options);
  expect(availability).toHaveBeenCalledOnce();
  options.hidden = false;
  deliver(options);
  expect(previous.getAttribute("aria-disabled")).toBe("false");
  expect(next.getAttribute("aria-disabled")).toBe("true");
  previous.onclick?.();
  next.onclick?.();
  expect(move.mock.calls).toEqual([["next"], ["previous"]]);
  neighbours = { previous: false, next: false };
  deliver(tree);
  expect(previous.getAttribute("aria-disabled")).toBe("true");
});
