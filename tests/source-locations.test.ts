import { expect, it } from "vite-plus/test";
import {
  countSourceLines,
  locationReference,
  sourceLineContent,
} from "../src/web/reading/source-locations";

it.each(["\n", "\r\n", "\r"])(
  "counts each physical break and the last empty line (%j)",
  (ending) => {
    expect(countSourceLines("猫" + ending + ending + "二")).toBe(3);
    expect(countSourceLines("猫" + ending + "二" + ending)).toBe(3);
  },
);

it("counts an empty file as one line and a mixed CRLF pair as one break", () => {
  expect(countSourceLines("")).toBe(1);
  expect(countSourceLines("Unicode 🐈")).toBe(1);
  expect(countSourceLines("猫\rA\r\nB\n")).toBe(4);
});

it("formats the same compact reference for the CLI and clipboard", () => {
  expect(locationReference("src/日本 語.ts", { from: 42, to: 48 })).toBe("src/日本 語.ts:42-48");
  expect(locationReference("src/file.ts", { from: 42, to: 42 })).toBe("src/file.ts:42");
});

it("copies selected source lines with their original whitespace and interior line breaks", () => {
  const source = "first\r  second  \r\n\n\t猫\r\n";
  expect(sourceLineContent(source, { from: 2, to: 2 })).toBe("  second  ");
  expect(sourceLineContent(source, { from: 2, to: 4 })).toBe("  second  \r\n\n\t猫");
  expect(sourceLineContent(source, { from: 4, to: 5 })).toBe("\t猫\r\n");
  expect(sourceLineContent(source, { from: 5, to: 5 })).toBe("");
  expect(sourceLineContent("", { from: 1, to: 1 })).toBe("");
});

it("does not return the last line when the requested line no longer exists", () => {
  expect(sourceLineContent("only remaining match", { from: 2, to: 2 })).toBe("");
});
