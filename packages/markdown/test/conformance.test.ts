import { writeSync } from "node:fs";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { parseMarkdown } from "../src/index.ts";
import commonmark from "./spec/commonmark.json";
import gfm from "./spec/gfm.json";
import interactions from "./spec/gfm-extension-interactions.json";
import { renderSpecHtml } from "./spec/render.ts";

it("projects image descriptions as plain text in the reference HTML", () => {
  const source = "![*a*\nb  \nc\\\nd <i>x</i> `<b>` [y](inner.md)](outer.png)";
  const html = '<p><img src="outer.png" alt="a b c d &lt;i&gt;x&lt;/i&gt; &lt;b&gt; y" /></p>\n';
  for (const dialect of ["commonmark", "gfm"] as const) {
    expect(renderSpecHtml(parseMarkdown(source, { dialect }))).toBe(html);
  }
});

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
const mandatory = (example: number, ranges: readonly (readonly [number, number])[]) =>
  ranges.some(([a, b]) => a <= example && example <= b);
const fullGfm = new Map(interactions.map((item) => [item.example, item]));
it("contains every published example and the required coverage for each dialect", () => {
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
          if (interaction) {
            expect(combined).toBe(interaction.combinedHtml);
            interactionsPassed++;
          } else expect(combined).toBe(html);
          if (combined === html) {
            fullDialectMatches++;
            if (mandatory(example, ranges)) fullDialectMandatory++;
          }

          // The core examples show their base rule even when the extension
          // subsequently changes the result in the combined dialect.
          const observed = interaction
            ? renderSpecHtml(parseMarkdown(markdown, { dialect, [interaction.extension]: false }))
            : combined;
          expect(observed).toBe(html);
          rulesPassed++;
          if (mandatory(example, ranges)) mandatoryPassed++;
        });
      }
    },
  );
}
