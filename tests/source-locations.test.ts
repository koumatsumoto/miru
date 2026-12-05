import { expect, it } from "vite-plus/test";
import { countSourceLines, locationReference } from "../src/web/reading/source-locations";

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
