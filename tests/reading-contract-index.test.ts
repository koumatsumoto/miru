import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";

const root = new URL("../", import.meta.url);
const id = /["'\x60]([CEGHMQSTDX]\d{2,3})(?=["'\x60 \t:])/gu;

function contractFiles(directory: URL) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /^(?:contract-|reading-contract-integration).*\.test\.ts$/u.test(entry.name),
    )
    .map((entry) => new URL(entry.name, directory));
}

it("keeps every documented reading contract ID connected to a test case, and conversely", () => {
  const doc = readFileSync(new URL("docs/reading-spec.md", root), "utf8");
  const rows = [...doc.matchAll(/^\|\s*`([CEGHMQSTDX]\d{2,3})`\s*\|/gmu)].map(([, value]) => value);
  expect(rows).not.toHaveLength(0);
  expect(new Set(rows).size, "duplicate documentation IDs").toBe(rows.length);

  const locations = [
    new URL("tests/", root),
    ...["highlight", "highlight-markdown", "markdown", "diagram", "diff"].map(
      (pkg) => new URL(`packages/${pkg}/test/`, root),
    ),
  ];
  const cases = locations
    .flatMap(contractFiles)
    .map((file) => readFileSync(file, "utf8"))
    .flatMap((input) => [...input.matchAll(id)].map(([, value]) => value));
  expect([...new Set(cases)].sort(), "unpaired spec or test IDs").toEqual([...rows].sort());
});
