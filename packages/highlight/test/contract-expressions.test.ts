import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
  type TokenKind,
} from "../src/index.ts";
import { javascript, jsx, python, tsx, typescript } from "../src/languages/index.ts";

const registry = createRegistry([javascript, jsx, python, tsx, typescript]);
const options = { maxTokens: 4_000, maxEmbeddedDepth: 0 };
type Excerpt = readonly [text: string, kind: TokenKind | "plain", occurrence?: number];
type Fixture = {
  id: string;
  name: string;
  filename: string;
  fence: string;
  source: string;
  excerpts: readonly Excerpt[];
};

function offset(source: string, text: string, occurrence = 1): number {
  let from = -text.length;
  for (let n = 0; n < occurrence; n++) {
    from = source.indexOf(text, from + text.length);
    expect(from, "fixture excerpt: " + text).toBeGreaterThanOrEqual(0);
  }
  return from;
}

const ticks = (content: string) => String.fromCharCode(96) + content + String.fromCharCode(96);

const fixtures: Fixture[] = [
  {
    id: "E02",
    name: "original Unicode spelling and UTF-16 property offsets",
    filename: "module.CJS",
    fence: "js",
    source: "const 𐐀name = item.\\u0064efault; /* 原文🐈 */",
    excerpts: [
      ["𐐀name", "plain"],
      ["\\u0064efault", "property"],
      ["/* 原文🐈 */", "comment"],
    ],
  },
  {
    id: "E03",
    name: "regex in expression position versus division",
    filename: "calculation.mjs",
    fence: "mjs",
    source: "const scale = batch / size; const expr = /[/]🐾/u;",
    excerpts: [
      ["/", "operator"],
      ["/[/]🐾/u", "regexp"],
    ],
  },
  {
    id: "E04",
    name: "prefix and same-line postfix update contexts",
    filename: "cursor.ts",
    fence: "ts title",
    source: "const slope = index++ / limit; stage\u2028--/市/u.lastIndex;",
    excerpts: [
      ["/", "operator"],
      ["/市/u", "regexp"],
      ["lastIndex", "property"],
    ],
  },
  {
    id: "E05",
    name: "restricted jump newline survives its label and comment",
    filename: "loop.js",
    fence: "javascript",
    source:
      "walk: while (ready) { continue walk /* done\r\n */ /狐/u.test(text); }\r\nconst q = obj.break / gap;",
    excerpts: [
      ["continue", "keyword"],
      ["/* done\r\n */", "comment"],
      ["/狐/u", "regexp"],
      ["break", "property"],
    ],
  },
  {
    id: "E06",
    name: "template with nested template and expression",
    filename: "layout.js",
    fence: "js",
    source:
      "const view = " +
      ticks("先🐈 " + "$" + "{item.name} " + "$" + "{" + ticks("中 " + "$" + "{2}") + "} 後") +
      ";",
    excerpts: [
      ["name", "property"],
      ["2", "number"],
    ],
  },
  {
    id: "E07",
    name: "optional chain stops before a decimal digit",
    filename: "size.ts",
    fence: "typescript",
    source: "const a = source?.[name]?.(3); const amount = enabled?.25:4;",
    excerpts: [
      ["?.", "operator"],
      ["?.", "operator", 2],
      ["?", "operator", 3],
      [".25", "number"],
      ["4", "number"],
    ],
  },
  {
    id: "E08",
    name: "typed names and postfix non-null before division",
    filename: "model.cts",
    fence: "cts",
    source: "type Unit = number; const f = (old: Stock) => old! / divisor;",
    excerpts: [
      ["type", "keyword"],
      ["Unit", "type"],
      ["number", "type"],
      ["Stock", "type"],
      ["!", "operator"],
      ["/", "operator"],
    ],
  },
  {
    id: "E09",
    name: "TSX generic arrow parameters versus a typed JSX tag",
    filename: "cover.tsx",
    fence: "tsx",
    source:
      "const page = <const T extends Readonly<unknown>,>(data: T) => <Panel<Map<string, T>> item={data} />;",
    excerpts: [
      ["extends", "keyword"],
      ["Panel", "tag"],
      ["Map", "type"],
      ["item", "attribute"],
    ],
  },
  {
    id: "E10",
    name: "JSX namespaces, fragments, and non-decoded child text",
    filename: "body.jsx",
    fence: "jsx",
    source: 'const card = <><ui:badge note="top">A&amp;B 🐈{state?.ready ? 9 : 2}</ui:badge></>;',
    excerpts: [
      ["<><", "punctuation"],
      ["></>;", "punctuation"],
      ["ui:badge", "tag"],
      ["ui:badge", "tag", 2],
      ["note", "attribute"],
      ["A&amp;B 🐈", "plain"],
      ["9", "number"],
    ],
  },
  {
    id: "E11",
    name: "JSX starts an operand after spread without losing member context",
    filename: "layout.tsx",
    fence: "tsx",
    source: "const row = {...<Shelf count={1}/>}; const price = store.current;",
    excerpts: [
      ["...", "operator"],
      ["Shelf", "tag"],
      ["count", "attribute"],
      ["current", "property"],
    ],
  },
  {
    id: "E12",
    name: "unfinished JSX remains readable and does not validate source",
    filename: "reading.tsx",
    fence: "tsx",
    source: 'const view = <labeled title="unfinished🐈',
    excerpts: [
      ["labeled", "tag"],
      ['"unfinished🐈', "string"],
    ],
  },
  {
    id: "E13",
    name: "arbitrary return types retain source despite lexical ambiguity",
    filename: "typed.ts",
    fence: "ts",
    source: "function make(): {readonly n: number} { return {n: 1}; }\r\n/後/u.test(raw);",
    // Do not lock in a particular choice for the ambiguous slash.
    excerpts: [
      ["readonly", "keyword"],
      ["1", "number"],
      ["test", "property"],
    ],
  },
  {
    id: "E14",
    name: "byte/raw literals and triple-quoted CRLF remain opaque",
    filename: "display.pyw",
    fence: "python",
    source: 'data = rb\'\\x2a#\'; note = """春🐈\r\n# source"""\r\n# remark',
    excerpts: [
      ["rb'\\x2a#'", "string"],
      ['"""春🐈\r\n# source"""', "string"],
      ["# remark", "comment"],
    ],
  },
  {
    id: "E15",
    name: "named escape and nested f-string format are distinct",
    filename: "formatting.py",
    fence: "py linenos",
    source: 'shown = f"\\N{SNOWMAN} {5:{2}.{1}}"',
    excerpts: [
      ['f"\\N{SNOWMAN} ', "string"],
      ["5", "number"],
      ["2", "number"],
      ["1", "number"],
    ],
  },
  {
    id: "E16",
    name: "modern f-strings can reuse quotes and contain a physical expression comment",
    filename: "shape.py",
    fence: "py",
    source: 'name = f"{"優🐈"} {3 # 中身\r\n}"\r\nnext_name = 6',
    excerpts: [
      ['"優🐈"', "string"],
      ["# 中身", "comment"],
      ["3", "number"],
      ["6", "number"],
    ],
  },
  {
    id: "E17",
    name: "t-string raw prefix and conversion use lexical interpolation without evaluation",
    filename: "template.py",
    fence: "python",
    source: 'value = tr"look {user!r:{8}}"; after = 6',
    excerpts: [
      ['tr"look ', "string"],
      ["user", "plain"],
      ["!r", "operator"],
      ["8", "number"],
      ["6", "number"],
    ],
  },
  {
    id: "E18",
    name: "match subject, nested lambda, case guard and ordinary annotation contexts",
    filename: "matching.py",
    fence: "py",
    source:
      "match lambda n=1: n:\r\n    case [item, *_] if lambda rule=2: rule: pass\r\nmatch.title: str",
    excerpts: [
      ["match", "keyword"],
      ["case", "keyword"],
      ["_", "keyword"],
      ["lambda", "keyword", 2],
      ["match", "plain", 2],
    ],
  },
  {
    id: "E19",
    name: "compact literal pattern with no mandatory whitespace",
    filename: "compact.py",
    fence: "python",
    source: 'match"海🐈":\r\n    case.25: pass\r\n    case-2: pass',
    excerpts: [
      ["match", "keyword"],
      ['"海🐈"', "string"],
      ["case", "keyword"],
      [".25", "number"],
      ["case", "keyword", 2],
      ["-", "operator"],
      ["2", "number", 2],
    ],
  },
  {
    id: "E20",
    name: "decorator expression and dotted name versus infix matrix multiply",
    filename: "pipeline.py",
    fence: "python",
    source: "@(build()[7])\r\n@tools.keep\r\ndef combine(x):\r\n    return x @ raw",
    excerpts: [
      ["@", "attribute"],
      ["@tools.keep", "attribute"],
      ["combine", "function"],
      ["@", "operator", 3],
    ],
  },
  {
    id: "E21",
    name: "type alias and deliberately ordinary identifiers",
    filename: "index.pyi",
    fence: "py",
    source: "type Ring[T] = tuple[T, T]\r\nitems = (3_000.0_5e+1, 2.1e-2j)\r\nmatch = 8",
    excerpts: [
      ["type", "keyword"],
      ["Ring", "type"],
      ["items", "plain"],
      ["3_000.0_5e+1", "number"],
      ["2.1e-2j", "number"],
      ["match", "plain"],
    ],
  },
  {
    id: "E22",
    name: "edited short string stops at its physical line and does not claim syntax validity",
    filename: "edit.py",
    fence: "py",
    source: "good = '続\\\r\nく'\r\nbad1 = '未完🐈\r\nbad2 = \"未完\r\nresult = 8 # still here",
    excerpts: [
      ["'続\\\r\nく'", "string"],
      ["'未完🐈", "string"],
      ['"未完', "string"],
      ["8", "number"],
      ["# still here", "comment"],
    ],
  },
];

it.each(fixtures)("$id $name", ({ filename, fence, source, excerpts }) => {
  const chosen = registry.forFilename(filename);
  expect(chosen).toBeDefined();
  expect(registry.forFence(fence)).toBe(chosen);
  const result = tokenize(registry, chosen, source, options);
  expect(tokenize(registry, registry.forFence(fence), source, options)).toEqual(result);
  if (result.status !== "ok") throw Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  let after = 0;
  const rebuilt =
    result.tokens
      .map(({ from, to }) => {
        const content = source.slice(after, from) + source.slice(from, to);
        after = to;
        return content;
      })
      .join("") + source.slice(after);
  expect(rebuilt).toBe(source);
  for (const [text, kind, occurrence] of excerpts) {
    const from = offset(source, text, occurrence);
    const to = from + text.length;
    if (kind === "plain")
      expect(
        result.tokens.filter((t) => t.from < to && t.to > from),
        text,
      ).toEqual([]);
    else expect(result.tokens, text).toContainEqual({ from, to, kind });
  }
});

it("E01 selects an explicit file or fence hint and declines unsupported formats", () => {
  for (const [filename, info, language] of [
    ["dir/source.MJS", "JAVASCRIPT", javascript],
    ["dir/source.MTS", "TS title", typescript],
    ["dir/source.JSX", "jsx", jsx],
    ["dir/source.TSX", "tsx", tsx],
    ["dir/types.PYI", "python linenos", python],
  ] as const) {
    expect(registry.forFilename(filename)).toBe(language);
    expect(registry.forFence(info)).toBe(language);
  }
  expect(registry.forFilename("opaque.pyc")).toBeUndefined();
  expect(tokenize(registry, registry.forFence("python2"), "const mark = 1;", options)).toEqual({
    status: "plain",
    reason: "unknown-language",
  });
});

it("E23 counts display intervals, including uncolored gaps, and falls back atomically", () => {
  for (const [hint, source, count] of [
    ["js", "const n = 5", 5],
    ["py", "if True:\r\n    pass", 6],
  ] as const) {
    const language = registry.forFence(hint);
    const result = tokenize(registry, language, source, { ...options, maxTokens: count });
    if (result.status !== "ok") throw Error(result.reason);
    expect(validTokens(source, result.tokens)).toBe(true);
    expect(displayIntervals(source, result.tokens)).toBe(count);
    expect(tokenize(registry, language, source, { ...options, maxTokens: count - 1 })).toEqual({
      status: "plain",
      reason: "limit",
    });
  }
});

it("E24 preserves valid ranges around deep interpolation without requiring full nesting", () => {
  const samples = [
    ["tsx", "$" + "{", String.fromCharCode(96)],
    ["py", "{", 'f"'],
  ] as const;
  for (const [hint, open, quote] of samples) {
    const close = hint === "tsx" ? String.fromCharCode(96) : '"';
    const source = (quote + open).repeat(150) + "8" + ("}" + close).repeat(150);
    const result = tokenize(registry, registry.forFence(hint), source, options);
    if (result.status === "ok") {
      expect(result.tokens.length).toBeGreaterThan(0);
      expect(validTokens(source, result.tokens)).toBe(true);
    } else expect(result.reason).toBe("limit");
  }
});
