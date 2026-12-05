import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
  type Language,
  type Token,
} from "@koumatsumoto/miru-highlight";
import * as grammars from "@koumatsumoto/miru-highlight/languages";

const { python, yaml } = grammars;

const registry = createRegistry(Object.values(grammars));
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
  slices.push(source.slice(end));
  expect(slices.join("")).toBe(source);
  return slices.filter((slice) => slice.length > 0).length;
}

// One short, editable example per built-in grammar. The keys identify public exports,
// not all the different filename and fence aliases covered by each language's tests.
const examples = new Map(
  Object.entries({
    csharp: 'record 値(string X); var n = $"🐈{1}";',
    css: ".🌿 { --theme: { paper: #fff }; color: red }",
    csv: '件名,"🐈,\r\n葉""つぎ",3,',
    dotenv: 'export NAME="🐈#前\r\n葉" #末',
    gitattributes: '"日本 語🐈.txt" text eol=lf',
    gitignore: "# メモ🐈\n!/日本 語*/\n",
    html: '<!-- 見本 --!><p 名前="🐈 &amp;">次</p>',
    javascript: 'function 計算(x = "🐈") { return x?.length / 5 }',
    json: '{"🐈":"改\\n行","list":[3,true,null]}',
    jsonc: '{/* 🐈 */"list":[7, true]}',
    jsx: 'const e = <絵 key="🐈">{v && <b>{v}</b>}</絵>;',
    python: '@計測\r\ndef 行(x="🐈"):\r\n  return f"{x:>{4}}"',
    shell: 'case "$1" in (*) echo "🐈";; esac',
    sql: "select '🐈' as 見出し, :score, .5e2;",
    toml: '["画像"]\nvalue = """前🐈\n後"""',
    tsv: "見出し🐈\t値\r\n次\t3",
    tsx: 'const e = <Panel<Foo> name="🐈" value={.5} />;',
    typescript: "const 名前 = (v: {n: number}) => v.n ?? 0; // 🐈",
    xml: '<額 率="🐈 &amp;"><![CDATA[<note/>]]></額>',
    yaml: 'rows: [true, "🐈"]\r\nnote: |\r\n  # 値',
  } satisfies Record<keyof typeof grammars, string>),
);

it.each(Object.entries(grammars))(
  "%s preserves the original source at every editing boundary and falls back without partial colors",
  (name, language) => {
    const example = examples.get(name);
    if (example === undefined) throw new Error("Missing source example for " + name);
    let source = "";
    for (const step of ["", ...example]) {
      source += step;
      const tokens = colored(language, source);
      const intervals = expectExactSource(source, tokens);
      expect(displayIntervals(source, tokens)).toBe(intervals);
      expect(colored(language, source, intervals)).toEqual(tokens);
      if (intervals > 0)
        expect(tokenizeWith(language, source, intervals - 1)).toEqual({
          status: "plain",
          reason: "limit",
        });
    }
  },
);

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

it("counts the trailing plain span at the display ceiling without charging CRLF or emoji units separately", () => {
  const source = Array.from({ length: 15 }, () => "葉,".repeat(400)).join("\r\n");
  const budget = 12_000;
  const tokens = colored(grammars.csv, source, budget);
  expect(tokens).toHaveLength(6_000);
  expect(expectExactSource(source, tokens)).toBe(budget);
  expect(displayIntervals(source, tokens)).toBe(budget);
  expect(tokenizeWith(grammars.csv, source + "🐈", budget)).toEqual({
    status: "plain",
    reason: "limit",
  });
  expect(tokenizeWith(grammars.csv, source + "🐈", budget + 1)).toEqual({ status: "ok", tokens });
});

it.each([
  { from: 1, to: 2, reason: "overlaps the first token" },
  { from: 2, to: 3, reason: "splits a surrogate pair" },
])("does not expose earlier colors when a later range $reason", ({ from, to }) => {
  const definition: Language = {
    id: "invalid-range",
    extensions: [],
    aliases: [],
    scan({ emit }) {
      emit(0, 2, "string");
      emit(from, to, "comment");
    },
  };
  expect(tokenizeWith(definition, "葉次🐈")).toEqual({
    status: "plain",
    reason: "invalid-tokens",
  });
});
