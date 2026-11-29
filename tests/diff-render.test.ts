import { afterEach, expect, it, vi } from "vite-plus/test";
import { diffLines } from "@koumatsumoto/miru-diff";
import { renderDiff } from "../src/web/diff";

afterEach(() => vi.unstubAllGlobals());

class ElementFixture {
  readonly children: ElementFixture[] = [];
  readonly attributes = new Map<string, string>();
  className = "";
  textContent = "";
  append(...nodes: ElementFixture[]) {
    this.children.push(...nodes);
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
    identical.children.every((side) =>
      side.children.every((row) => !row.attributes.has("data-diff-hunk")),
    ),
  ).toBe(true);
});
