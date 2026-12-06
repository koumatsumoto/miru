import {
  countDiffLines,
  diffLines,
  diffPartRows,
  maxDiffLines,
  type DiffPart,
} from "@koumatsumoto/miru-diff";
import { describe, expect, it } from "vite-plus/test";

type LineComparison = {
  scenario: string;
  before: string;
  after: string;
  rows: [number, number];
  parts: DiffPart[];
};

const same = (value: string): DiffPart => ({ value });
const added = (value: string): DiffPart => ({ value, added: true });
const removed = (value: string): DiffPart => ({ value, removed: true });
function expectExactOriginals(parts: readonly DiffPart[], before: string, after: string) {
  for (const part of parts) {
    expect(part.value).not.toBe("");
    expect(part.added && part.removed).not.toBe(true);
  }
  expect(
    parts
      .filter((part) => !part.added)
      .map((part) => part.value)
      .join(""),
  ).toBe(before);
  expect(
    parts
      .filter((part) => !part.removed)
      .map((part) => part.value)
      .join(""),
  ).toBe(after);
}

function expectComparison({ before, after, rows, parts }: LineComparison) {
  expect([countDiffLines(before), countDiffLines(after)]).toEqual(rows);
  const actual = diffLines(before, after);
  expect(actual).toEqual(parts);
  if (!actual) throw new Error("expected a complete line comparison");
  expectExactOriginals(actual, before, after);
}

describe("diffLines", () => {
  it("keeps real blank rows without counting line endings as part of inline changes", () => {
    expect(diffPartRows(" const 名前 = '猫';\r\n\r\nexport { 名前 };\n")).toEqual([
      " const 名前 = '猫';",
      "",
      "export { 名前 };",
    ]);
    expect(diffPartRows("")).toEqual([]);
    expect(diffPartRows("\n")).toEqual([""]);
  });

  describe("raw line identity", () => {
    const equalText = "\uFEFF港\r\n\n配置";
    const separatorText = "A\u2028猫\u2029B\r";

    it.each<LineComparison>([
      {
        scenario: "represents two empty inputs as success without parts",
        before: "",
        after: "",
        rows: [0, 0],
        parts: [],
      },
      {
        scenario: "preserves one common run for identical mixed text",
        before: equalText,
        after: equalText,
        rows: [3, 3],
        parts: [same(equalText)],
      },
      {
        scenario: "distinguishes zero rows from one newline-only row",
        before: "",
        after: "\n",
        rows: [0, 1],
        parts: [added("\n")],
      },
      {
        scenario: "counts a real blank row without inventing a trailing row",
        before: "start\r\nend\n",
        after: "start\r\n\nend\n",
        rows: [2, 3],
        parts: [same("start\r\n"), added("\n"), same("end\n")],
      },
      {
        scenario: "retains Unicode separators and lone CR as literal content of one line",
        before: separatorText,
        after: "A 猫 B",
        rows: [1, 1],
        parts: [removed(separatorText), added("A 猫 B")],
      },
      {
        scenario: "does not trim an unchanged prefix or coalesce spaces and tabs",
        before: "prefix\n item  =\t7 \nlast",
        after: "prefix\nitem = 7\nlast",
        rows: [3, 3],
        parts: [same("prefix\n"), removed(" item  =\t7 \n"), added("item = 7\n"), same("last")],
      },
      {
        scenario: "compares the absence of final LF even after the same trailing space",
        before: "尾\t ",
        after: "尾\t \n",
        rows: [1, 1],
        parts: [removed("尾\t "), added("尾\t \n")],
      },
      {
        scenario: "marks an interior-only line-ending difference",
        before: "head\n邊\r\ntail\n",
        after: "head\n邊\ntail\n",
        rows: [3, 3],
        parts: [same("head\n"), removed("邊\r\n"), added("邊\n"), same("tail\n")],
      },
      {
        scenario: "does not normalize equivalent spellings or split an astral character",
        before: "🦊\nCafe\u0301\nkeep",
        after: "🦉\nCafé\nkeep",
        rows: [3, 3],
        parts: [removed("🦊\nCafe\u0301\n"), added("🦉\nCafé\n"), same("keep")],
      },
      {
        scenario: "compares whole JSON source lines without normalization or intraline edits",
        before: '{"value": 4}\r\n',
        after: '{"value":4}\n',
        rows: [1, 1],
        parts: [removed('{"value": 4}\r\n'), added('{"value":4}\n')],
      },
    ])("$scenario", expectComparison);
  });

  describe("edit runs", () => {
    it.each<LineComparison>([
      {
        scenario: "lists contiguous deletion then addition without inventing replacement parts",
        before: "keep\none\ntwo\nend",
        after: "keep\nnew\nend",
        rows: [4, 3],
        parts: [same("keep\n"), removed("one\ntwo\n"), added("new\n"), same("end")],
      },
      {
        scenario: "represents a moved line as a removal and an addition",
        before: "top\nfirst\nsecond\nmove\nbottom\n",
        after: "top\nmove\nfirst\nsecond\nbottom\n",
        rows: [5, 5],
        parts: [
          same("top\n"),
          added("move\n"),
          same("first\nsecond\n"),
          removed("move\n"),
          same("bottom\n"),
        ],
      },
    ])("$scenario", expectComparison);

    it("chooses a minimum deterministic alignment for repeated ambiguous lines", () => {
      const before = "open\nred\nblue\nred\nclose\n";
      const after = "open\nred\nred\nblue\nclose\n";
      const result = diffLines(before, after)!;
      expectExactOriginals(result, before, after);
      // Neither equal-length input equals the other, so at least one delete and one add are necessary.
      // Moving either color can attain that two-edit bound; do not depend on the tie choice.
      expect(
        result
          .filter((part) => part.added || part.removed)
          .map((part) => countDiffLines(part.value)),
      ).toEqual([1, 1]);
      expect(diffLines(before, after)).toEqual(result);
    });
  });

  describe("cancellation", () => {
    it.each([
      ["unequal", "one\r\nold\n", "one\r\nnew\n"],
      ["equal", "same\r\nlast", "same\r\nlast"],
      ["empty", "", ""],
    ])("returns no parts on an immediate stop for %s input", (_, before, after) => {
      expect(diffLines(before, after, () => true)).toBeUndefined();
    });

    it("returns no partial result when the caller requests a stop after the initial check", () => {
      let checks = 0;
      const prefix = "共同\r\n".repeat(1_500);
      expect(diffLines(prefix + "old", prefix + "new", () => ++checks > 1)).toBeUndefined();
      expect(checks).toBeGreaterThan(1);
    });
  });

  describe("work limits", () => {
    it("accepts a cheap edit at the combined row cap and refuses an extra row", () => {
      expect(maxDiffLines).toBe(30_000);
      const head = "開始\r\n".repeat(7_400);
      const tail = "終わり\n".repeat(7_599);
      const before = head + "旧\n" + tail;
      const after = head + "新\n" + tail;
      expect(countDiffLines(before) + countDiffLines(after)).toBe(maxDiffLines);
      const result = diffLines(before, after)!;
      expect(result).toEqual([same(head), removed("旧\n"), added("新\n"), same(tail)]);
      expectExactOriginals(result, before, after);
      expect(diffLines(before, after + "余分")).toBeUndefined();
    });

    it("preserves one shared line between large insertions or deletions on both sides", () => {
      const middle = "marker\n";
      const head = "before\n".repeat(1_000);
      const tail = "after\n".repeat(1_000);
      expect(diffLines(middle, head + middle + tail)).toEqual([
        added(head),
        same(middle),
        added(tail),
      ]);
      expect(diffLines(head + middle + tail, middle)).toEqual([
        removed(head),
        same(middle),
        removed(tail),
      ]);
    });

    it("keeps the shared line of a balanced rewrite which fits the reachable trace", () => {
      const left = "left\n".repeat(520);
      const right = "right\n".repeat(520);
      const middle = "common\n";
      expect(diffLines(left + middle + left, right + middle + right)).toEqual([
        removed(left),
        added(right),
        same(middle),
        removed(left),
        added(right),
      ]);
    });

    it("distinguishes a cheap rewrite from a costly alignment with the same row count", () => {
      const rows = (name: string) =>
        Array.from({ length: 750 }, (_, i) => name + i + "\r\n").join("");
      const left = rows("左");
      const right = rows("右");
      const before = left + "common\n" + left;
      const cheap = right + "独立\n" + right;
      const costly = right + "common\n" + right;
      expect(countDiffLines(cheap)).toBe(countDiffLines(costly));
      expect(diffLines(before, cheap)).toEqual([removed(before), added(cheap)]);
      // Preserving the shared row would still exceed two million reachable trace cells.
      expect(diffLines(before, costly)).toBeUndefined();
    });

    it("enforces the separate edit budget for a single one-sided change", () => {
      const before = "BEGIN\nEND";
      const inserted = "walk\n".repeat(10_000);
      const after = "BEGIN\n" + inserted + "END";
      expect(diffLines(before, after)).toEqual([same("BEGIN\n"), added(inserted), same("END")]);
      expect(diffLines(before, "BEGIN\n" + inserted + "extra\r\nEND")).toBeUndefined();
    });
  });
});
