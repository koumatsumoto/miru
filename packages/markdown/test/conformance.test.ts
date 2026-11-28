import { writeSync } from "node:fs";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { parseMarkdown, type Dialect } from "../src/index.ts";
import commonmark from "./spec/commonmark.json";
import gfm from "./spec/gfm.json";
import differences from "./spec/known-differences.json";
import interactions from "./spec/gfm-extension-interactions.json";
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
const fullGfm = new Map(interactions.map((item) => [item.example, item]));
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

it("records exact combined-mode outputs only for examples of the two affected core rules", () => {
  expect(fullGfm.size).toBe(interactions.length);
  expect(
    interactions
      .filter(({ example }) => mandatory(example, suites[1].ranges))
      .map((item) => item.example),
  ).toEqual([617, 620, 621]);
  for (const { example, section, extension, combinedHtml } of interactions) {
    const published = gfm[example - 1];
    expect(published?.section).toBe(section);
    expect(
      (section === "Autolinks" && extension === "extendedAutolinks") ||
        (section === "HTML blocks" && extension === "tagFilter"),
    ).toBe(true);
    expect(combinedHtml).not.toBe(published.html);
  }
});

for (const { dialect, version, examples, total, mandatory: required, ranges } of suites) {
  describe(
    dialect + " " + version + " (" + total + " examples; " + required + " mandatory)",
    () => {
      let rulesPassed = 0;
      let mandatoryPassed = 0;
      let fullDialectMatches = 0;
      let fullDialectMandatory = 0;
      let interactionsPassed = 0;
      afterAll(() => {
        writeSync(
          1,
          `${dialect} ${version}: ${rulesPassed}/${total} published examples under their section rules (${mandatoryPassed}/${required} mandatory). Full dialect matches ${fullDialectMatches}/${total} published examples (${fullDialectMandatory}/${required} mandatory) with ${interactionsPassed} verified extension interactions.\n`,
        );
      });
      for (const { example, section, markdown, html } of examples) {
        it("#" + example + " " + section, () => {
          const combined = renderSpecHtml(parseMarkdown(markdown, { dialect }));
          const interaction = dialect === "gfm" ? fullGfm.get(example) : undefined;
          const except = exceptions.find(
            (x) => x.suite === dialect && x.version === version && x.example === example,
          );
          if (interaction) {
            expect(combined).toBe(interaction.combinedHtml);
            interactionsPassed++;
          } else if (except) expect(combined, except.reason).not.toBe(html);
          else expect(combined).toBe(html);
          if (combined === html) {
            fullDialectMatches++;
            if (mandatory(example, ranges)) fullDialectMandatory++;
          }

          // The core examples show their base rule even when the extension
          // subsequently changes the result in the combined dialect.
          const observed = interaction
            ? renderSpecHtml(parseMarkdown(markdown, { dialect, [interaction.extension]: false }))
            : combined;
          if (except) expect(observed, except.reason).not.toBe(html);
          else {
            expect(observed).toBe(html);
            rulesPassed++;
            if (mandatory(example, ranges)) mandatoryPassed++;
          }
        });
      }
    },
  );
}
