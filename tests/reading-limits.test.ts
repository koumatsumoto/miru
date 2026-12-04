import { describe, expect, it } from "vite-plus/test";
import { isHighlightable, syntaxLimits } from "../src/web/reading/limits";

describe("the source highlighting limit", () => {
  it.each(["\n", "\r\n", "\r"])(
    "accepts only the supported number of physical lines with %j",
    (end) => {
      const allowed = Array.from({ length: syntaxLimits.lines }, () => "a").join(end);
      expect(isHighlightable(allowed)).toBe(true);
      expect(isHighlightable(allowed + end)).toBe(false);
      expect(isHighlightable(allowed + end + "a")).toBe(false);
    },
  );

  it("counts mixed physical endings the same way after repeated scans", () => {
    const endings = ["\r", "\n", "\r\n"] as const;
    const allowed =
      Array.from({ length: syntaxLimits.lines - 1 }, (_, i) => "a" + endings[i % 3]).join("") + "a";
    expect(isHighlightable(allowed)).toBe(true);
    expect(isHighlightable(allowed + "\r\n")).toBe(false);
    expect(isHighlightable(allowed)).toBe(true);
  });

  it("does not accept a source with a long line below the total line and source-size limits", () => {
    const line = "a".repeat(syntaxLimits.line);
    expect(isHighlightable(line)).toBe(true);
    expect(isHighlightable(line + "a")).toBe(false);
    expect(isHighlightable("a\r\n" + line + "a")).toBe(false);
  });
});
