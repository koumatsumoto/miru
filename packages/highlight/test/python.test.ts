import { expect, it } from "vite-plus/test";
import {
  createRegistry,
  tokenize,
  validTokens,
  type TokenKind,
} from "@koumatsumoto/miru-highlight";
import { python } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([python]);

function scan(source: string) {
  const result = tokenize(registry, python, source, { maxTokens: 750, maxEmbeddedDepth: 0 });
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  let end = 0;
  const reconstructed = result.tokens.map(({ from, to }) => {
    const span = source.slice(end, to);
    expect(from).toBeGreaterThanOrEqual(end);
    end = to;
    return span;
  });
  expect(reconstructed.join("") + source.slice(end)).toBe(source);
  return result.tokens.map((token) => ({ ...token, text: source.slice(token.from, token.to) }));
}

const texts = (source: string, kind: TokenKind) =>
  scan(source)
    .filter((item) => item.kind === kind)
    .map((item) => item.text);

it("uses the Python 3 file and fence names through the standard registry", () => {
  for (const file of ["script.py", "view.PYW", "types.pyi"])
    expect(registry.forFilename(file)).toBe(python);
  expect(registry.forFence("PY linenos")).toBe(python);
  expect(registry.forFence("python")).toBe(python);
  expect(registry.forFilename("magic.pyx")).toBeUndefined();
  expect(registry.forFence("python2")).toBeUndefined();
});

it("colors Python’s build-mode constant without coloring an attribute of the same name", () => {
  const source = [
    "if __debug__:",
    '    print(f"診断 {__debug__!r}")',
    "debug_attribute = obj." + "\\",
    "    __debug__",
    "__debug___ = False",
    "named_constant = Ellipsis",
    'labels = {"__debug__": __debug__}',
  ].join("\r\n");
  const expected = [
    source.indexOf("if ") + "if ".length,
    source.indexOf("{__debug__!r}") + 1,
    source.indexOf(": __debug__}") + 2,
  ];
  expect(texts(source, "literal")).toEqual(["__debug__", "__debug__", "False", "__debug__"]);
  expect(
    scan(source)
      .filter(({ kind, text }) => kind === "literal" && text === "__debug__")
      .map(({ from }) => from),
  ).toEqual(expected);
});

it("distinguishes declarations, a decorator, constants, comments and in-expression @", () => {
  const source =
    "\uFEFF" +
    [
      "@計測 . 記録(1)",
      "async def 𐐀集計(行列):",
      "    return await 行列 @ 相手  # 🐾 結果",
      "class 設定:",
      "    値 = (None, True, False, ...)",
    ].join("\r\n");
  const items = scan(source);
  expect(items.filter(({ kind }) => kind === "keyword").map(({ text }) => text)).toEqual([
    "async",
    "def",
    "return",
    "await",
    "class",
  ]);
  expect(items).toContainEqual({
    from: source.indexOf("𐐀"),
    to: source.indexOf("(", source.indexOf("𐐀")),
    text: "𐐀集計",
    kind: "function",
  });
  expect(texts(source, "type")).toEqual(["設定"]);
  expect(texts(source, "attribute")).toEqual(["@計測 . 記録"]);
  expect(items.find(({ kind }) => kind === "attribute")?.from).toBe(1);
  expect(texts(source, "operator")).toEqual(["@", "="]);
  expect(texts(source, "literal")).toEqual(["None", "True", "False", "..."]);
  expect(texts(source, "comment")).toEqual(["# 🐾 結果"]);
});

it("colors declaration names in their original spelling, even when they normalize to keywords", () => {
  const names = ["ｉｆ", "cafe\u0301", "l·l", "𐐀\u0301", "def·suffix"];
  const source = names.map((name) => `def ${name}(): pass`).join("\n");
  expect(texts(source, "function")).toEqual(names);
  expect(texts(source, "keyword")).toEqual(names.flatMap(() => ["def", "pass"]));
});

it.each(["\n", "\r\n", "\r"])(
  "ends a Python comment only at the physical line ending %j, not at Unicode text separators",
  (eol) => {
    const comment = "# note\u0085 return\u2028 class\u2029 False";
    const source = [comment, 'value = "# literal"', "if True: pass"].join(eol);
    expect(texts(source, "comment")).toEqual([comment]);
    expect(texts(source, "string")).toEqual(['"# literal"']);
    expect(texts(source, "keyword")).toEqual(["if", "pass"]);
    expect(texts(source, "literal")).toEqual(["True"]);
  },
);

it("keeps signed operators separate and accepts base, decimal, exponent and imaginary forms", () => {
  const source =
    "a = -0x_F1 + 0o_17 + 0b_110 + 1_024 + .5E+2 + 9. + 1.2_3e-7J + 5j\n" +
    "a <<= 1; b **= 2; c //= 3; lazy = (val := 4) != 8\n";
  expect(texts(source, "number")).toEqual([
    "0x_F1",
    "0o_17",
    "0b_110",
    "1_024",
    ".5E+2",
    "9.",
    "1.2_3e-7J",
    "5j",
    "1",
    "2",
    "3",
    "4",
    "8",
  ]);
  expect(texts(source, "operator")).toContain("<<=");
  expect(texts(source, "operator")).toContain("**=");
  expect(texts(source, "operator")).toContain("//=");
  expect(texts(source, "operator")).toContain(":=");
  expect(texts(source, "operator")).toContain("!=");
  expect(texts(source, "keyword")).not.toContain("lazy");
});

it("saves exact CRLF and astral text in ordinary, raw, byte and triple-quoted literals", () => {
  const quoted = [
    `r"写真🐈\\"の名前"`,
    String.raw`Rb'\x61#data'`,
    `U'''冒頭\r\n# これは文字列\r\n末尾'''`,
    `"続き\\\r\nがある"`,
    String.raw`"escaped \😸 code point"`,
  ];
  const source =
    `${quoted.map((item, index) => `a${index} = ${item}`).join("\r\n")}\r\n` +
    `not_a_prefix = bf""\rcaption = '# inside' # outside\r`;
  expect(texts(source, "string")).toEqual([...quoted, `""`, `'# inside'`]);
  expect(texts(source, "comment")).toEqual(["# outside"]);
  // The invalid prefix is not painted as part of the quote.
  expect(scan(source).find(({ text }) => text === `""`)?.from).toBe(source.indexOf(`bf""`) + 2);
});

it("recognizes a replacement expression with same-quote literals, conversion and nested formatting", () => {
  const source = `f"上{rows["鍵"] !r:>{4}.{2}f}終"`;
  expect(texts(source, "string")).toEqual([`f"上`, `"鍵"`, ">", ".", "f", `終"`]);
  expect(texts(source, "number")).toEqual(["4", "2"]);
  expect(texts(source, "operator")).toEqual(["!r"]);
  const field = source.indexOf("{");
  expect(scan(source)).toContainEqual({
    from: field,
    to: field + 1,
    kind: "punctuation",
    text: "{",
  });
});

it("handles nested f-strings, comments inside replacements and multiline syntax", () => {
  const nested = `f"{f"{[7, 8][0]}"}"`;
  const comment = '# should not close } or " \u{1f408}';
  const multiline = `f"前{3 ${comment}\r\n + 5}後"`;
  const source = nested + "\r\n" + multiline + "\r";
  expect(texts(source, "number")).toEqual(["7", "8", "0", "3", "5"]);
  expect(texts(source, "comment")).toEqual([comment]);
  expect(texts(source, "string")).toEqual([`f"`, `f"`, `"`, `"`, `f"前`, `後"`]);
});

it("keeps adjacent braces literal in f-string text but reads a dictionary inside a format field", () => {
  const source = `f"🐈{{pick}} {42:{{'幅': 9}['幅']}} 終"`;
  expect(texts(source, "string")).toEqual(['f"🐈{{pick}} ', "'幅'", "'幅'", ' 終"']);
  expect(texts(source, "punctuation")).toEqual(["{", ":{{", ":", "}[", "]}}"]);
  expect(texts(source, "number")).toEqual(["42", "9"]);
});

it("handles t-strings, doubled braces, the named Unicode escape and raw backslash before a field", () => {
  const templated = `TR'根\\{3} と {{手}}'`;
  const escaped = String.raw`f"\N{LATIN CAPITAL LETTER B}{{手}}{4}"`;
  const mixed = `f'''始{5 # note\n + 6}終'''`;
  const source = [templated, escaped, mixed].join("\n");
  expect(texts(source, "number")).toEqual(["3", "4", "5", "6"]);
  expect(texts(source, "string")).toEqual([
    "TR'根\\",
    " と {{手}}'",
    String.raw`f"\N{LATIN CAPITAL LETTER B}{{手}}`,
    `"`,
    `f'''始`,
    `終'''`,
  ]);
  expect(texts(source, "comment")).toEqual(["# note"]);
});

it("preserves a named Unicode escape and backslash parity in replacement formats", () => {
  const escape = String.raw`f"{3:\N{THIN SPACE}>6}"`;
  const literalBackslash = String.raw`f"{3:\\N{5}>6}"`;
  const template = String.raw`t"{3:\N{EM SPACE}>6}"`;
  expect(texts(escape, "string")).toEqual([`f"`, String.raw`\N{THIN SPACE}>6`, `"`]);
  expect(texts(escape, "number")).toEqual(["3"]);
  expect(texts(literalBackslash, "string")).toEqual([`f"`, String.raw`\\N`, ">6", `"`]);
  expect(texts(literalBackslash, "number")).toEqual(["3", "5"]);
  expect(texts(template, "string")).toEqual([`t"`, String.raw`\N{EM SPACE}>6`, `"`]);
});

it("keeps contextual names as names unless a real statement shape calls for them", () => {
  const source = [
    "match = 0",
    "case = 1",
    "type(値)",
    "lazy = None",
    "match [1]: 値",
    "case [0]: 値",
    "match (",
    "    項目",
    "):",
    '    case {"名前": _} if _:',
    "        case [1]: 値",
    "    case [_, 𐐀値]:",
    "        pass",
    "type 結果[T] = tuple[T, ...]",
    "lazy from 解析 import 値",
    "x = 0; type 組 = int",
    "obj.type",
    "obj.match",
  ].join("\r\n");
  expect(texts(source, "keyword")).toEqual([
    "match",
    "case",
    "_",
    "if",
    "case",
    "_",
    "pass",
    "type",
    "lazy",
    "from",
    "import",
    "type",
  ]);
  expect(texts(source, "type")).toEqual(["結果", "組"]);
});

it("does not confuse compact or interpolated match headers with annotation, comments or walrus", () => {
  const source = [
    `\uFEFFmatch(値):`,
    " case(_): pass",
    "match[0]: int",
    'match f"{choices["#"]}":',
    " case _: pass",
    "match result := collect():",
    " case _: pass",
  ].join("\n");
  expect(texts(source, "keyword")).toEqual([
    "match",
    "case",
    "_",
    "pass",
    "match",
    "case",
    "_",
    "pass",
    "match",
    "case",
    "_",
    "pass",
  ]);
  expect(texts(source, "comment")).toEqual([]);
  expect(texts(source, "operator")).toEqual([":="]);
  expect(scan(source).find(({ kind }) => kind === "keyword")?.from).toBe(1);
});

it("highlights aliases across explicit line joins without treating ordinary type expressions as aliases", () => {
  const join = "\\\r\n";
  const source = [
    `type${join}    価格 = tuple[int, float]`,
    `type 参照 ${join}    [T] = list[T]`,
    `type 履歴 ${join}    ${join}    = float`,
    `type ${join}    (4)`,
    `type ${join}    = 7`,
    "type",
    "single = [1]",
  ].join("\n");
  expect(texts(source, "keyword")).toEqual(["type", "type", "type"]);
  expect(texts(source, "type")).toEqual(["価格", "参照", "履歴"]);
});

it("recognizes lazy imports on joined lines, but not across a statement break", () => {
  const source = ["lazy \\", "  from collections import deque", "lazy", "import pathlib"].join(
    "\n",
  );
  expect(texts(source, "keyword")).toEqual(["lazy", "from", "import", "import"]);
});

it("tolerates edited input without coloring unrelated following rows as an ordinary string", () => {
  const source = `value = "未完成😸\r\nreturn 42\rvalue = f"語{7`;
  expect(texts(source, "string")).toEqual([`"未完成😸`, `f"語`]);
  expect(texts(source, "keyword")).toEqual(["return"]);
  expect(texts(source, "number")).toEqual(["42", "7"]);
  expect(texts(`'''末尾\npass 🐾`, "string")).toEqual([`'''末尾\npass 🐾`]);
  expect(scan("")).toEqual([]);
});

it("only resynchronizes an unfinished single-quoted field at a distinguishable assignment", () => {
  const edited = `f"{unfinished\r\nnext_value = "🐈"\r\n@記録\r\ntype 結果 = int`;
  expect(texts(edited, "attribute")).toEqual(["@記録"]);
  expect(texts(edited, "keyword")).toEqual(["type"]);
  expect(texts(edited, "type")).toEqual(["結果"]);
  const valid = `f"{func(\r\n key = 3\r\n)}"\r\nf"{item\r\n = :>{5}}"\r\nf"{item\r\n == 8}"`;
  expect(texts(valid, "number")).toEqual(["3", "5", "8"]);
  expect(texts(valid, "operator")).toEqual(["=", "=", "=="]);
  expect(texts(valid, "string")).toEqual([`f"`, `"`, `f"`, ">", `"`, `f"`, `"`]);
});

it.each(["\n", "\r\n", "\r"])(
  "keeps a debug expression inside a short f-string across explicit line joins %j",
  (eol) => {
    const source = ['f"🐈{', "  値 = \\", "   \\", '  !r:>{幅}} 完了"', "ready = True"].join(eol);
    expect(texts(source, "string")).toEqual(['f"🐈', ">", ' 完了"']);
    expect(texts(source, "operator")).toEqual(["=", "!r", "="]);
    expect(texts(source, "literal")).toEqual(["True"]);

    const edited = ['f"{partial', "next_value = \\", '  "完成"', "@記録"].join(eol);
    expect(texts(edited, "string")).toEqual(['f"', '"完成"']);
    expect(texts(edited, "attribute")).toEqual(["@記録"]);
  },
);

it.each([
  ["def 記録():", "function"],
  ["class 記録:", "type"],
  ["async def 記録():", "function"],
] as const)(
  "recovers an unfinished short field before the distinct declaration %s",
  (head, kind) => {
    const edited = `f"{partial\r\n${head}\r\n    pass\r\n@次`;
    expect(texts(edited, kind)).toEqual(["記録"]);
    expect(texts(edited, "attribute")).toEqual(["@次"]);
  },
);

it("keeps valid format newlines but resumes after a short format's stray quote and assignment", () => {
  const valid = `f"{3:03\r\n}"\r\nf"{3:{width\r\n}}"`;
  expect(texts(valid, "string")).toEqual([`f"`, `03\r\n`, `"`, `f"`, `"`]);
  const edited = `f"{pending:03" # broken\r\nnow = "完成🐈"\r\n@記録`;
  expect(texts(edited, "string")).toEqual([`f"`, `03"`, `"完成🐈"`]);
  expect(texts(edited, "attribute")).toEqual(["@記録"]);
  const resumed = `f"{pending:03" # edit " # another\r\nstill_pending\r\nformat"\r\nnow = "ok"`;
  expect(texts(resumed, "string")).toEqual([
    `f"`,
    `03" # edit " # another\r\nstill_pending\r\nformat"`,
    `"ok"`,
  ]);
});

it("never consumes a second named-escape opener as part of a malformed Unicode name", () => {
  for (const rest of [String.raw`bad\N{fake}`, "bad{fake}"]) {
    const source = String.raw`f"\N{` + rest + `}{5}"`;
    const from = source.indexOf("{");
    expect(scan(source)).toContainEqual({ from, to: from + 1, kind: "punctuation", text: "{" });
    expect(texts(source, "number")).toEqual(["5"]);
  }
});

it("bounds pathological nesting and lets the shared token budget return plain text", () => {
  const deep = `x = ${`f"{`.repeat(35)}0${`}"`.repeat(35)}\nreturn 9`;
  const items = scan(deep);
  expect(items.length).toBeLessThan(32);
  expect(items.some(({ text }) => text === "return")).toBe(false);
  expect(
    tokenize(registry, python, "x + 1\n".repeat(2_000), {
      maxTokens: 8,
      maxEmbeddedDepth: 0,
    }),
  ).toEqual({ status: "plain", reason: "limit" });
});

it("recognizes compact match subjects and case literal patterns, not member annotations", () => {
  for (const [subject, pattern] of [
    ['"光🐈"', '"光🐈"'],
    ["-1", "-1"],
    [".75", ".75"],
    ["...", " _"],
    ["~1", " _"],
    ["+1", " 1"],
    ["*[3],", "[3]"],
    ["\\\r\n    5", "\\\r\n      5"],
  ]) {
    const text = `match${subject}:\r\n    case${pattern}: pass`;
    expect(texts(text, "keyword").filter((s) => s !== "_")).toEqual(["match", "case", "pass"]);
  }
  expect(texts("match.kind: int\ncase.caption: str", "keyword")).toEqual([]);
});

it.each(["\n", "\r\n", "\r"])(
  "uses logical line joins after a match colon without mistaking annotations for suites %j",
  (eol) => {
    const source = [
      "match 種類: \\",
      "    # case label 🐈",
      "    case 0: pass",
      "    case _ if _: pass",
      "    case _:",
      "        match 次: \\",
      "",
      "            case _: pass",
      "match もう一つ: # a backslash in a comment does not join \\",
      "    case _: pass",
      "match[key]: \\",
      "    int",
      "case = 9",
      "match.field: int",
    ].join(eol);
    expect(texts(source, "keyword")).toEqual([
      "match",
      "case",
      "pass",
      "case",
      "_",
      "if",
      "pass",
      "case",
      "_",
      "match",
      "case",
      "_",
      "pass",
      "match",
      "case",
      "_",
      "pass",
    ]);
    expect(texts(source, "comment")).toEqual([
      "# case label 🐈",
      "# a backslash in a comment does not join \\",
    ]);
    const incomplete = ["match 種類: \\", "    pass", "case _:", "    pass"].join(eol);
    expect(texts(incomplete, "keyword")).toEqual(["pass", "pass"]);
  },
);

it("reads soft keyword headers containing unparenthesized lambdas", () => {
  const source = [
    "match lambda value=1: lambda item=2: item:",
    "    case [line, *_] if lambda option=3: option: pass",
    "match.field: int",
  ].join("\r\n");
  expect(texts(source, "keyword")).toEqual([
    "match",
    "lambda",
    "lambda",
    "case",
    "_",
    "if",
    "lambda",
    "pass",
  ]);
});

it("marks a decorator expression without changing its tokens or the infix matrix operator", () => {
  const source = [
    '@(registry["検証🐈"][4])',
    "@registry.checked",
    "@lambda rule: rule",
    "async def checked(value):",
    "    return value @ weights",
  ].join("\r\n");
  expect(texts(source, "attribute")).toEqual(["@", "@registry.checked", "@"]);
  expect(texts(source, "operator")).toEqual(["@"]);
  expect(texts(source, "string")).toEqual(['"検証🐈"']);
  expect(texts(source, "number")).toEqual(["4"]);
  expect(texts(source, "keyword")).toEqual(["lambda", "async", "def", "return"]);
  expect(texts(source, "function")).toEqual(["checked"]);
});

it.each(["\n", "\r\n", "\r"])(
  "keeps a dotted decorator colored across explicit line joins %j",
  (eol) => {
    const join = "\\" + eol;
    const decorators = [
      "@registry" + join + "  .checked",
      "@registry." + join + "  checked",
      "@" + join + "  𐐀計測" + join + "  .記録",
    ];
    const source =
      "\uFEFF" +
      [
        "# 🐈",
        ...decorators,
        "@first # the backslash does not join a comment \\",
        "@second",
        "@(fallback",
        "    .checked)",
        "def check(left, right):",
        "    return left @ \\",
        "        right",
      ].join(eol);
    const marks = scan(source);
    expect(marks.filter(({ kind }) => kind === "attribute")).toEqual(
      [...decorators, "@first", "@second", "@"].map((text) => {
        const from = text === "@" ? source.indexOf("@(fallback") : source.indexOf(text);
        return { from, to: from + text.length, kind: "attribute", text };
      }),
    );
    expect(texts(source, "comment")).toEqual([
      "# 🐈",
      "# the backslash does not join a comment \\",
    ]);
    expect(texts(source, "function")).toEqual(["check"]);
    expect(texts(source, "operator")).toEqual(["@"]);
  },
);

it("recognizes sibling cases using only the indentation before the first line join", () => {
  const source = [
    "match price:",
    "    \\",
    "           \\",
    "        case 1: pass",
    "    case _: pass",
  ].join("\r\n");
  expect(texts(source, "keyword")).toEqual(["match", "case", "pass", "case", "_", "pass"]);
});

it("colors the wildcard, not a named value with an underscore after a continued dot", () => {
  const source = [
    "match price:",
    "    case Preset._: pass",
    "    case Alpha.\\",
    "        _: pass",
    "    case (Beta. # a named preset",
    "        _): pass",
    "    case _ if _: pass",
  ].join("\n");
  expect(texts(source, "comment")).toEqual(["# a named preset"]);
  const from = source.lastIndexOf("case _") + "case ".length;
  const wildcards = scan(source).filter((item) => item.kind === "keyword" && item.text === "_");
  expect(wildcards).toEqual([{ from, to: from + 1, text: "_", kind: "keyword" }]);
});

it.each(["\n", "\r\n", "\r"])(
  "colors wildcard patterns, not underscore labels for class attributes with %j",
  (end) => {
    const source = [
      "match item:",
      "    case Point(_=_, y=_): pass",
      "    case Outer(_, nested=Inner(_=_, value=Preset._)): pass",
      "    case _ if _: pass",
    ].join(end);
    const expected = [
      source.indexOf("Point(_=_") + "Point(_=".length,
      source.indexOf("y=_") + "y=".length,
      source.indexOf("Outer(_") + "Outer(".length,
      source.indexOf("Inner(_=_") + "Inner(_=".length,
      source.indexOf("case _ if") + "case ".length,
    ];
    const wildcards = scan(source).filter((item) => item.kind === "keyword" && item.text === "_");
    expect(wildcards.map(({ from }) => from)).toEqual(expected);
  },
);

it.each(["\n", "\r\n", "\r"])(
  "distinguishes keyword labels from wildcards across class pattern line breaks with %j",
  (end) => {
    const source = [
      "match item:",
      "    case Point(_\\",
      "        = _, nested=Other(_ # keyword attribute 🐈",
      "             = _)): pass",
      "    case Point(_ # positional wildcard",
      "               , value=Preset._): pass",
      "    case _ if _: pass",
    ].join(end);
    const expected = [
      source.indexOf("= _, nested") + "= ".length,
      source.indexOf("= _))") + "= ".length,
      source.indexOf("Point(_ # positional") + "Point(".length,
      source.indexOf("case _ if") + "case ".length,
    ];
    const wildcards = scan(source).filter((item) => item.kind === "keyword" && item.text === "_");
    expect(wildcards.map(({ from }) => from)).toEqual(expected);
  },
);

it("distinguishes relative import levels from the ellipsis value, including after a lazy or one-line suite head", () => {
  const source = [
    "from ...pkg.sub import Item",
    "if ready: from .... import other",
    "lazy from \\",
    "    ...親 import 子",
    "def f():",
    "    yield from ...",
    "raise error from ...",
    "x = ...; from ...... import y",
  ].join("\r\n");
  expect(texts(source, "literal")).toEqual(["...", "...", "..."]);
  const dots = scan(source).filter(
    ({ kind, text }) => kind === "punctuation" && text.includes("."),
  );
  expect(dots.map(({ text }) => text)).toEqual(["...", ".", "....", "...", "......"]);
  expect(dots[0]?.from).toBe(source.indexOf("...pkg"));
  expect(dots.at(-1)?.to).toBe(source.indexOf(" import y"));
});
