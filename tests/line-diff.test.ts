import { afterEach, expect, it, vi } from "vite-plus/test";
import { renderDiff } from "../src/web/diff";
import { countDiffLines, diffLines, maxDiffLines } from "../src/web/line-diff";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("groups edits between unchanged runs and keeps the original line endings", () => {
  const before = "\r\n同じ\r\n古い🐈\r\nもう一行\r\n末尾";
  const after = "\r\n同じ\r\n新しい🐈\r\n末尾";
  expect(diffLines(before, after)).toEqual([
    { value: "\r\n同じ\r\n" },
    { value: "古い🐈\r\nもう一行\r\n", removed: true },
    { value: "新しい🐈\r\n", added: true },
    { value: "末尾" },
  ]);
});

it("treats LF, CRLF, a final LF, an empty file and blank rows distinctly", () => {
  expect(diffLines("", "")).toEqual([]);
  expect(diffLines("", "\r\n\n")).toEqual([{ value: "\r\n\n", added: true }]);
  expect(diffLines("\r\n\n", "")).toEqual([{ value: "\r\n\n", removed: true }]);
  for (const [before, after] of [
    ["one\r\n", "one\n"],
    ["one\n", "one"],
    ["ab\r cd", "ab\r ef"],
  ])
    expect(diffLines(before, after)).toEqual([
      { value: before, removed: true },
      { value: after, added: true },
    ]);
});

it("keeps deterministic alignment across duplicate lines and distant edits", () => {
  expect(diffLines("A\n", "B\nA\nA\n")).toEqual([
    { value: "B\nA\n", added: true },
    { value: "A\n" },
  ]);
  const context = "same\n".repeat(12_000);
  expect(
    diffLines("old first\n" + context + "old last", "new first\n" + context + "new last"),
  ).toEqual([
    { value: "old first\n", removed: true },
    { value: "new first\n", added: true },
    { value: context },
    { value: "old last", removed: true },
    { value: "new last", added: true },
  ]);
});

it("counts real rows, accepts 30,000 across both inputs, and rejects 30,001", () => {
  expect(["", "\n", "\r\n\n", "\r\nlast", "last", "cr\ronly"].map(countDiffLines)).toEqual([
    0, 1, 2, 2, 1, 1,
  ]);
  const context = "same\r\n".repeat(14_999);
  const before = context + "old\r\n";
  const after = context + "new\r\n";
  expect(countDiffLines(before) + countDiffLines(after)).toBe(maxDiffLines);
  expect(diffLines(before, after)).toEqual([
    { value: context },
    { value: "old\r\n", removed: true },
    { value: "new\r\n", added: true },
  ]);
  expect(diffLines(before, after + "\r\n")).toBeUndefined();
  expect(diffLines(before + "\r\n", after)).toBeUndefined();
});

it("handles a large rewrite without a trace when no line can match", () => {
  const before = "left\n".repeat(5_000);
  const after = "right\n".repeat(5_000);
  expect(diffLines(before, after)).toEqual([
    { value: before, removed: true },
    { value: after, added: true },
  ]);
  expect(diffLines(before + "extra\n", after)).toBeUndefined();
});

it("stops at edit, memory and elapsed-time limits without returning partial runs", () => {
  const atLimit = "new\n".repeat(10_000);
  expect(diffLines("", atLimit)).toEqual([{ value: atLimit, added: true }]);
  expect(diffLines(atLimit, "")).toEqual([{ value: atLimit, removed: true }]);
  expect(diffLines("", atLimit + "extra\n")).toBeUndefined();
  expect(diffLines(atLimit + "extra\n", "")).toBeUndefined();

  // Even without an elapsed-time limit, the backtrace cannot grow unbounded.
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const middle = (line: string) => line.repeat(550) + "shared\n" + line.repeat(550);
  expect(diffLines(middle("left\n"), middle("right\n"))).toBeUndefined();
  clock.mockReturnValueOnce(0).mockReturnValue(1_000);
  expect(diffLines("left\n", "right\n")).toBeUndefined();
});

function minimumEdits(left: string[], right: string[]) {
  // Independent one-row dynamic-programming oracle for small inputs only.
  const cost = right.map((_, i) => i + 1);
  cost.unshift(0);
  for (const [i, old] of left.entries()) {
    cost[0] = i + 1;
    let previous = i;
    for (const [j, next] of right.entries()) {
      const above = cost[j + 1];
      cost[j + 1] = old === next ? previous : Math.min(cost[j], above) + 1;
      previous = above;
    }
  }
  return cost.at(-1);
}

it("reconstructs both inputs with a minimum edit count across small repeated-line cases", () => {
  const inputs: string[][] = [[]];
  for (let length = 0; length < 4; length++) {
    const current = inputs.filter((rows) => rows.length === length);
    for (const rows of current) inputs.push([...rows, "a\n"], [...rows, "猫\r\n"]);
  }
  for (const left of inputs) {
    for (const right of inputs) {
      const before = left.join("");
      const after = right.join("");
      const result = diffLines(before, after);
      if (!result) throw new Error("small diff exceeded its budget");
      expect(
        result
          .filter((part) => !part.added)
          .map((part) => part.value)
          .join(""),
      ).toBe(before);
      expect(
        result
          .filter((part) => !part.removed)
          .map((part) => part.value)
          .join(""),
      ).toBe(after);
      const changed = result
        .filter((part) => part.added || part.removed)
        .reduce((total, part) => total + part.value.split("\n").length - 1, 0);
      expect(changed).toBe(minimumEdits(left, right));
    }
  }
});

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
