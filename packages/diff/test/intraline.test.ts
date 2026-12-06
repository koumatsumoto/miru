import { diffLines, diffLinesWithInlineChanges } from "@koumatsumoto/miru-diff";
import { expect, it } from "vite-plus/test";

it("returns separate UTF-16 intervals for edits separated by unchanged text", () => {
  const before = "名前: 猫、状態: 休憩中\r\n";
  const after = "名前: 犬、状態: 作業中\r\n";
  const ranges = (from: number, to: number) => ({ from, to });
  expect(diffLinesWithInlineChanges(before, after)).toEqual([
    {
      value: before,
      removed: true,
      inline: [{ line: 0, ranges: [ranges(4, 5), ranges(10, 12)] }],
    },
    {
      value: after,
      added: true,
      inline: [{ line: 0, ranges: [ranges(4, 5), ranges(10, 12)] }],
    },
  ]);
});

it("keeps complete grapheme clusters and includes an empty range list for an insertion", () => {
  const before = "表示: 👩‍🔧\n名前: Cafe\u0301";
  const after = "表示: 👨‍🔧\n名前: Cafe\u0301様";
  expect(diffLinesWithInlineChanges(before, after)).toEqual([
    {
      value: before,
      removed: true,
      inline: [
        { line: 0, ranges: [{ from: 4, to: 9 }] },
        { line: 1, ranges: [] },
      ],
    },
    {
      value: after,
      added: true,
      inline: [
        { line: 0, ranges: [{ from: 4, to: 9 }] },
        { line: 1, ranges: [{ from: 9, to: 10 }] },
      ],
    },
  ]);
});

it("pairs successive modified rows across neighboring insertions and deletions", () => {
  const before = "debug trace\nport = 8000\naddress = 127.0.0.1\n";
  const after = "port = 8001\nlog requests\naddress = 127.0.0.2\n";
  const parts = diffLinesWithInlineChanges(before, after);
  expect(parts?.map((part) => part.inline?.map(({ line }) => line))).toEqual([
    [1, 2],
    [0, 2],
  ]);
  expect(parts?.map((part) => part.value)).toEqual([before, after]);
});

it.each([
  ["\r\n", "\n"],
  ["\n", "\r\n"],
])(
  "uses equal text with changed endings to avoid highlighting unrelated adjacent rows",
  (oldEnd, newEnd) => {
    const before = ["id = 1", "id = 2", "port = 8000", "name = test", ""].join(oldEnd);
    const after = ["id = 2", "id = 3", "port = 8001", "name = test", ""].join(newEnd);
    expect(diffLinesWithInlineChanges(before, after)).toEqual([
      { value: before, removed: true, inline: [{ line: 2, ranges: [{ from: 10, to: 11 }] }] },
      { value: after, added: true, inline: [{ line: 2, ranges: [{ from: 10, to: 11 }] }] },
    ]);
  },
);

it("keeps line-ending-only matches uncolored when repeated row text moves", () => {
  const before = "id = 1\r\nid = 2\r\nid = 1\r\n";
  const after = "id = 2\nid = 1\nid = 3\n";
  expect(diffLinesWithInlineChanges(before, after)).toEqual([
    { value: before, removed: true },
    { value: after, added: true },
  ]);
});

it("still highlights a later code edit after a block of settings changes line endings", () => {
  const settings = Array.from(
    { length: 40 },
    (_, i) => `export const setting${i} = readSetting("service-${i}");`,
  );
  const oldSettings = settings.join("\r\n") + "\r\n";
  const newSettings = settings.join("\n") + "\n";
  const oldPort = "port = 8080\n";
  const newPort = "port = 8081\n";
  const inline = [{ line: 0, ranges: [{ from: 10, to: 11 }] }];
  expect(
    diffLinesWithInlineChanges(oldSettings + "\n" + oldPort, newSettings + "\n" + newPort),
  ).toEqual([
    { value: oldSettings, removed: true },
    { value: newSettings, added: true },
    { value: "\n" },
    { value: oldPort, removed: true, inline },
    { value: newPort, added: true, inline },
  ]);
});

it.each([
  ["same\nremoved\n", "same\n"],
  ["same\n", "same\nadded\n"],
  ["same\r\n", "same\n"],
  ["猫", "犬"],
  ["a".repeat(32_768) + "X", "a".repeat(32_768) + "Y"],
])("keeps line-only parts for unpaired, ending-only or oversized changes", (before, after) => {
  expect(diffLinesWithInlineChanges(before, after)).toEqual(diffLines(before, after));
});

it("falls back only for the long row and still marks editable neighbors in the same block", () => {
  // A single astral character occupies two UTF-16 code units.
  const prefix = "🐈".repeat(1_023);
  const oldRows = [prefix + "A0", prefix + "xx0", "port: 8000"];
  const newRows = [prefix + "A1", prefix + "xx1", "port: 8001"];
  const before = oldRows.join("\r\n") + "\r\n";
  const after = newRows.join("\n") + "\n";
  const marked = [
    { line: 0, ranges: [{ from: 2_047, to: 2_048 }] },
    { line: 2, ranges: [{ from: 9, to: 10 }] },
  ];
  expect(diffLinesWithInlineChanges(before, after)).toEqual([
    { value: before, removed: true, inline: marked },
    { value: after, added: true, inline: marked },
  ]);
});

it("bounds added ranges across the entire comparison and preserves later line changes", () => {
  const before = Array.from({ length: 750 }, (_, i) => `setting = 0\ncontext ${i}\n`).join("");
  const after = before.replaceAll("setting = 0", "setting = 1");
  const parts = diffLinesWithInlineChanges(before, after);
  expect(parts?.map(({ inline: _inline, ...part }) => part)).toEqual(diffLines(before, after));
  expect(parts?.[0]?.inline).toBeDefined();
  expect(parts?.at(-2)?.inline).toBeUndefined();
});

it("returns the completed line comparison when its deadline leaves no time for details", () => {
  const before = "port = 8000";
  const after = "port = 8001";
  let checks = 0;
  const expected = diffLines(before, after, () => {
    checks++;
    return false;
  });
  let remaining = checks;
  expect(diffLinesWithInlineChanges(before, after, () => remaining-- <= 0)).toEqual(expected);
});
