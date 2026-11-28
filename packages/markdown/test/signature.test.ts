import { expect, it } from "vite-plus/test";
import { originalCodeWithMap, parseMarkdown } from "../src/index.ts";

it("ignores an initial UTF-8 signature for structure without changing original coordinates", () => {
  const body = ".x{content:'芽\uFEFF'}\r\n";
  const source = "\uFEFF~~~css\r\n" + body + "~~~\r\n";
  for (const dialect of ["commonmark", "gfm"] as const) {
    const doc = parseMarkdown(source, { dialect });
    expect(doc.range).toEqual({ from: 0, to: source.length });
    expect(doc.children).toHaveLength(1);
    const [fence] = doc.children;
    if (fence.kind !== "codeBlock") throw new Error("opening fence was not recognized");
    expect(fence.info).toBe("css");
    expect(fence.range.from).toBe(1);
    expect(fence.marks.map((m) => source.slice(m.range.from, m.range.to))).toEqual([
      "~~~",
      "css",
      "~~~",
    ]);
    expect(originalCodeWithMap(fence, source).value).toBe(body);
    expect(parseMarkdown("\uFEFF\uFEFF# not a heading", { dialect }).children).toMatchObject([
      { kind: "paragraph", children: [{ kind: "text", value: "\uFEFF# not a heading" }] },
    ]);
  }
});

it("starts inline parsing after a leading signature but preserves an internal U+FEFF", () => {
  const source = "\uFEFF**芽** と\uFEFF記録\r\n";
  for (const dialect of ["commonmark", "gfm"] as const) {
    const doc = parseMarkdown(source, { dialect });
    expect(doc.children).toMatchObject([
      {
        kind: "paragraph",
        range: { from: 1, to: source.length },
        children: [
          { kind: "strong", range: { from: 1, to: 6 }, children: [{ value: "芽" }] },
          { kind: "text", value: " と\uFEFF記録" },
        ],
      },
    ]);
  }
});
