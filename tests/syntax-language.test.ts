import { describe, expect, it } from "vite-plus/test";
import { isHighlightable, syntaxLimits } from "../src/web/reading/limits";
describe("syntax highlighting eligibility", () => {
  it("rejects empty and oversized inputs or long lines before creating a worker", () => {
    expect(isHighlightable("")).toBe(false);
    expect(isHighlightable("x".repeat(syntaxLimits.line))).toBe(true);
    expect(isHighlightable("x".repeat(syntaxLimits.line + 1))).toBe(false);
    expect(isHighlightable("x\r\n".repeat(syntaxLimits.lines))).toBe(false);
    expect(isHighlightable("x".repeat(syntaxLimits.block + 1))).toBe(false);
  });
});
