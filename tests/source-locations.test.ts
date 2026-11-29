import { expect, it } from "vite-plus/test";
import { locationReference, selectedLines, sourceLines } from "../src/web/reading/source-locations";

it("copies exact source lines including their original ends but exposes the display bounds separately", () => {
  const source = "先頭🐈\r\nlet changed = 1;\r\n\n末尾";
  const range = sourceLines(source, { from: 2, to: 3 })!;
  expect(source.slice(range.start, range.copyEnd)).toBe("let changed = 1;\r\n\n");
  expect(source.slice(range.start, range.contentEnd)).toBe("let changed = 1;\r\n");
  expect(sourceLines("a\r\n", { from: 2, to: 2 })).toEqual({ start: 3, contentEnd: 3, copyEnd: 3 });
  expect(sourceLines("", { from: 1, to: 1 })).toEqual({ start: 0, contentEnd: 0, copyEnd: 0 });
  expect(sourceLines("unchanged", { from: 2, to: 2 })).toBeUndefined();
  expect(sourceLines("x\n", { from: 2, to: 3 })).toBeUndefined();
  expect(sourceLines("x\n", { from: 0, to: 2 })).toBeUndefined();
  expect(sourceLines("x\n", { from: 2, to: 1 })).toBeUndefined();
});

it("does not count an unselected next line at the trailing boundary", () => {
  const source = "🦀\r\nlines\n";
  expect(selectedLines(source, 0, 4)).toEqual({ from: 1, to: 1 });
  expect(selectedLines(source, 4, 4)).toEqual({ from: 2, to: 2 });
  expect(selectedLines(source, 2, source.length)).toEqual({ from: 1, to: 2 });
  expect(selectedLines(source, source.length, source.length)).toEqual({ from: 3, to: 3 });
  expect(selectedLines(source, 4, 3)).toBeUndefined();
});

it("formats the same compact reference for the CLI and clipboard", () => {
  expect(locationReference("src/日本 語.ts", { from: 42, to: 48 })).toBe("src/日本 語.ts:42-48");
  expect(locationReference("src/file.ts", { from: 42, to: 42 })).toBe("src/file.ts:42");
});
