import { describe, expect, it } from "vite-plus/test";
import { parseMarkdown, type Dialect } from "../src/index.ts";
import commonmark from "./spec/commonmark.json";
import gfm from "./spec/gfm.json";
import differences from "./spec/known-differences.json";
import { renderSpecHtml } from "./spec/render.ts";

const suites = [
  {
    dialect: "commonmark",
    version: "0.31.2",
    examples: commonmark,
    total: 652,
    mandatory: 505,
    ranges: [
      [62, 147],
      [192, 226],
      [228, 326],
      [328, 612],
    ],
  },
  {
    dialect: "gfm",
    version: "0.29-gfm",
    examples: gfm,
    total: 677,
    mandatory: 530,
    ranges: [
      [32, 117],
      [161, 196],
      [198, 306],
      [338, 635],
      [657, 657],
    ],
  },
] as const;
const exceptions = differences as {
  suite: Dialect;
  version: string;
  example: number;
  section: string;
  reason: string;
  userImpact: string;
}[];
const mandatory = (example: number, ranges: readonly (readonly [number, number])[]) =>
  ranges.some(([a, b]) => a <= example && example <= b);
it("contains every published example and only valid, individually documented optional exceptions", () => {
  const used = new Set<string>();
  for (const entry of exceptions) {
    const suite = suites.find((x) => x.dialect === entry.suite && x.version === entry.version);
    expect(suite?.examples.find((x) => x.example === entry.example)?.section).toBe(entry.section);
    expect(suite && !mandatory(entry.example, suite.ranges)).toBe(true);
    expect(entry.reason.trim()).not.toBe("");
    expect(entry.userImpact.trim()).not.toBe("");
    const key = entry.suite + ":" + entry.example;
    expect(used.has(key)).toBe(false);
    used.add(key);
  }
  for (const suite of suites) {
    expect(suite.examples.map((x) => x.example)).toEqual(
      Array.from({ length: suite.total }, (_, i) => i + 1),
    );
    expect(suite.examples.filter((x) => mandatory(x.example, suite.ranges))).toHaveLength(
      suite.mandatory,
    );
  }
});

for (const { dialect, version, examples, total, mandatory: required, ranges } of suites) {
  describe(
    dialect + " " + version + " (" + total + " examples; " + required + " mandatory)",
    () => {
      for (const { example, section, markdown, html } of examples) {
        it("#" + example + " " + section, () => {
          // The published core Autolinks and HTML blocks chapters illustrate the
          // base rules. Their extensions are tested in separate GFM chapters.
          const ast = parseMarkdown(markdown, {
            dialect,
            extendedAutolinks: section !== "Autolinks",
            tagFilter: section !== "HTML blocks",
          });
          const observed = renderSpecHtml(ast);
          const except = exceptions.find(
            (x) => x.suite === dialect && x.version === version && x.example === example,
          );
          if (except && !mandatory(example, ranges)) expect(observed, except.reason).not.toBe(html);
          else expect(observed).toBe(html);
        });
      }
    },
  );
}
