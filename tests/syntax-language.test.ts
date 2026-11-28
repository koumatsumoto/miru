import { describe, expect, it } from "vite-plus/test";
import { languages } from "../src/web/reading/languages";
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

describe("app language registration", () => {
  it.each([
    ["task.PY", "pY attributes", "python"],
    ["window.pyw", "python", "python"],
    ["module.pyi", "PYTHON", "python"],
    [".github/workflows/check.YAML", "yMl title", "yaml"],
    ["config.yml", "YAML", "yaml"],
  ])("uses one language definition for %s and fence %s", (filename, fence, language) => {
    expect(languages.forFilename(filename)?.id).toBe(language);
    expect(languages.forFilename(filename)).toBe(languages.forFence(fence));
  });
  it("does not guess unrelated filenames or fence identifiers", () => {
    expect(languages.forFilename("notes.txt")).toBeUndefined();
    expect(languages.forFilename("bad.yaml.bak")).toBeUndefined();
    expect(languages.forFence("pythonish")).toBeUndefined();
    expect(languages.forFence("yaml-like")).toBeUndefined();
  });
});
