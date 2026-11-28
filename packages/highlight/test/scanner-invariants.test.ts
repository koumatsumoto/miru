import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
  type Language,
  type Token,
} from "@koumatsumoto/miru-highlight";
import { python, yaml } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([python, yaml]);
const emoji = "🐈";
const quoted = '"' + emoji + '"';
const languages = [
  {
    name: "Python",
    definition: python,
    file: "src/MAIN.PY",
    fence: "PY linenums",
    sample: 'def 名前():\r\n    return "🐈"  # メモ\r\n',
    row: "value = 42  # ",
    fragments: ["def ", "  return ", "r'未完", "'''", 'f"{猫}"', "0x1f", ".5e+2"],
  },
  {
    name: "YAML",
    definition: yaml,
    file: "config/BUILD.YML",
    fence: "YML linenums",
    sample: '名前: "🐈"  # メモ\r\nnext: true\r\n',
    row: "value: 42  # ",
    fragments: ["labels: ", "|-\n  ", "&note ", "*note", "!draft ", "a#b", "timeout: 1:20"],
  },
];
const tokenizeWith = (language: Language, source: string, maxTokens = 1_000) =>
  tokenize(registry, language, source, { maxTokens, maxEmbeddedDepth: 1 });

function colored(language: Language, source: string, maxTokens?: number): readonly Token[] {
  const result = tokenizeWith(language, source, maxTokens);
  if (result.status !== "ok") throw new Error(language.id + ": " + result.reason);
  return result.tokens;
}

function expectExactSource(source: string, tokens: readonly Token[]) {
  expect(validTokens(source, tokens)).toBe(true);
  let end = 0;
  const slices: string[] = [];
  for (const { from, to } of tokens) {
    slices.push(source.slice(end, from), source.slice(from, to));
    end = to;
  }
  expect(slices.join("") + source.slice(end)).toBe(source);
}

it.each(languages)(
  "$name uses the public definition for filenames and fences",
  ({ definition, file, fence, sample }) => {
    const byFile = registry.forFilename(file);
    const byFence = registry.forFence(fence);
    expect(byFile).toBe(definition);
    expect(byFence).toBe(definition);
    const tokens = colored(definition, sample);
    const from = sample.indexOf(quoted);
    expect(tokens).toContainEqual({ from, to: from + quoted.length, kind: "string" });
    expect(tokens.some(({ kind }) => kind === "comment")).toBe(true);
    expectExactSource(sample, tokens);
    expect(tokenize(registry, byFile, sample, { maxTokens: 1_000, maxEmbeddedDepth: 1 })).toEqual(
      tokenize(registry, byFence, sample, { maxTokens: 1_000, maxEmbeddedDepth: 1 }),
    );
  },
);

it.each(languages)(
  "$name emits deterministic ranges while a document is incomplete",
  ({ definition, fragments }) => {
    const atoms = [
      "",
      "x",
      "\r",
      "\n",
      "\r\n",
      "\t ",
      "🐈",
      "前後",
      "'",
      '"',
      "\\",
      " [",
      "{:",
      ")]",
      " # メモ",
      ":",
      "42",
      ...fragments,
    ];
    let state = 17;
    for (let sample = 0; sample < 96; sample++) {
      let source = "";
      for (let index = 0; index < 16; index++) {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        source += atoms[(state >>> 16) % atoms.length];
      }
      const tokens = colored(definition, source);
      expectExactSource(source, tokens);
      expect(colored(definition, source)).toEqual(tokens);
    }
  },
);

it.each(languages)(
  "$name honors the display budget on ordinary and near-limit input",
  ({ definition, row, sample }) => {
    const expected = colored(definition, sample);
    const budget = displayIntervals(sample, expected);
    expect(budget).toBeGreaterThan(expected.length);
    expect(colored(definition, sample, budget)).toEqual(expected);
    expect(tokenizeWith(definition, sample, budget - 1)).toEqual({
      status: "plain",
      reason: "limit",
    });

    // A large, still eligible viewer input without depending on the app's limit code.
    const line = row + emoji.repeat(35) + "\r\n";
    const source = line.repeat(Math.floor(31_900 / line.length));
    expect(source.length).toBeGreaterThan(31_000);
    const tokens = colored(definition, source, 12_000);
    expect(tokens.some(({ kind }) => kind === "number")).toBe(true);
    expect(tokens.some(({ kind }) => kind === "comment")).toBe(true);
    expectExactSource(source, tokens);
    expect(tokenizeWith(definition, source, 8)).toEqual({ status: "plain", reason: "limit" });
  },
);
