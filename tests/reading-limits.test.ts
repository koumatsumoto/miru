import { describe, expect, it, vi } from "vite-plus/test";
import { markdownLanguage } from "@koumatsumoto/miru-highlight-markdown";
import type { Request } from "../src/web/reading/worker";
import { isHighlightable, syntaxLimits } from "../src/web/reading/limits";

describe("the source highlighting limit", () => {
  it("leaves empty sources plain and caps total source length in UTF-16 units", () => {
    expect(isHighlightable("")).toBe(false);
    const shortLine = "x".repeat(Math.floor(syntaxLimits.line / 2)) + "🐈\n";
    const rows = shortLine.repeat(Math.floor(syntaxLimits.block / shortLine.length));
    const atLimit = rows + "x".repeat(syntaxLimits.block - rows.length);
    expect(isHighlightable(atLimit)).toBe(true);
    expect(isHighlightable(atLimit + "x")).toBe(false);
  });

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

  it("does not scan later fences after the display budget is spent, but resets it on a new message", async () => {
    const reply = vi.fn();
    vi.stubGlobal("postMessage", reply);
    vi.stubGlobal("onmessage", null);
    const scan = vi.spyOn(markdownLanguage, "scan");
    try {
      await import("../src/web/reading/worker");
      // Each of 6,000 separated delimiters contributes one colored and one uncolored interval.
      const csv = { source: (",B".repeat(100) + "\n").repeat(60), hint: { languageId: "csv" } };
      const markdown = { source: "**ready**", hint: { languageId: "markdown" } };
      const receive: ((event: MessageEvent<Request>) => void) | null = globalThis.onmessage;
      const send = (request: Request) => receive?.(new MessageEvent("message", { data: request }));
      send({ op: "highlight", id: 1, blocks: [csv, markdown] });
      expect(reply).toHaveBeenCalledWith({
        op: "highlight",
        id: 1,
        results: [expect.objectContaining({ status: "ok" }), { status: "plain", reason: "limit" }],
      });
      expect(scan).not.toHaveBeenCalled();
      send({ op: "highlight", id: 2, blocks: [markdown] });
      expect(scan).toHaveBeenCalledOnce();
      expect(reply).toHaveBeenLastCalledWith({
        op: "highlight",
        id: 2,
        results: [expect.objectContaining({ status: "ok" })],
      });
    } finally {
      scan.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("does not accept a source with a long line below the total line and source-size limits", () => {
    const line = "a".repeat(syntaxLimits.line);
    expect(isHighlightable(line)).toBe(true);
    expect(isHighlightable(line + "a")).toBe(false);
    expect(isHighlightable("a\r\n" + line + "a")).toBe(false);
  });
});
