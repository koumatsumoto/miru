import { describe, expect, it } from "vite-plus/test";
import {
  createRegistry,
  displayIntervals,
  tokenize,
  validTokens,
  type TokenKind,
} from "@koumatsumoto/miru-highlight";
import { csharp } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([csharp]);
const read = (source: string, maxTokens = 4_000) =>
  tokenize(registry, csharp, source, { maxTokens, maxEmbeddedDepth: 0 });

function highlighted(source: string) {
  const result = read(source);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens;
}

// Excerpts describe what is visible, without requiring adjacent annotations
// of the same color to be split at an invisible lexical boundary.
function expectSpans(source: string, spans: readonly (readonly [string, TokenKind | "plain"])[]) {
  const tokens = highlighted(source);
  let after = 0;
  for (const [text, kind] of spans) {
    const from = source.indexOf(text, after);
    expect(from, "fixture excerpt: " + text).toBeGreaterThanOrEqual(after);
    after = from + text.length;
    const overlaps = tokens.filter((part) => part.from < after && from < part.to);
    if (kind === "plain") expect(overlaps, text).toEqual([]);
    else {
      expect(
        overlaps.every((part) => part.kind === kind),
        text,
      ).toBe(true);
      const covered = overlaps.reduce(
        (width, part) => width + Math.min(part.to, after) - Math.max(part.from, from),
        0,
      );
      expect(covered, text).toBe(text.length);
    }
  }
}

describe("C# names and expressions", () => {
  it("uses the same language for scripts, source files and explicit Markdown hints", () => {
    for (const file of ["MyFile.cs", "notes/load.csx", "src\\Café.CS"])
      expect(registry.forFilename(file)).toBe(csharp);
    for (const info of ["csharp", "cs numbered", " C# title", "CSHARP"])
      expect(registry.forFence(info)).toBe(csharp);
    for (const file of ["site.cshtml", "Component.razor", "project.csproj", "copy.cs.bak"])
      expect(registry.forFilename(file)).toBeUndefined();
  });

  it("distinguishes reserved words, built-in types, constants and unescaped operators", () => {
    expectSpans("private bool Check(object item) => item is null || false && true;", [
      ["private", "keyword"],
      ["bool", "type"],
      ["object", "type"],
      ["=>", "operator"],
      ["is", "keyword"],
      ["null", "literal"],
      ["||", "operator"],
      ["false", "literal"],
      ["&&", "operator"],
      ["true", "literal"],
    ]);
  });

  it("keeps escaped, contextual and Unicode names from turning into reserved words", () => {
    expectSpans(
      String.raw`int @class = 1; int record = 2; int 𐐀if = 3; int éreturn = 4; int cl\u0061ss = 5; return @class;`,
      [
        ["int", "type"],
        ["@class", "plain"],
        ["record", "plain"],
        ["𐐀if", "plain"],
        ["éreturn", "plain"],
        [String.raw`cl\u0061ss`, "plain"],
        ["return", "keyword"],
        ["@class", "plain"],
      ],
    );
  });

  it("does not color a local named like a contextual declaration", () => {
    expectSpans("record Pair(int Left); int record = 0; var name = 1; int var = 2;", [
      ["record", "keyword"],
      ["int", "type"],
      ["record", "plain"],
      ["var", "keyword"],
      ["int", "type"],
      ["var", "plain"],
    ]);
  });

  it("keeps inferred local and foreach declarations recognizable across comments and line breaks", () => {
    const source = [
      "var /* local */ @class // value follows",
      "  = GetReport();",
      "foreach (var // identify the item",
      "  report /* source follows */ in reports) Use(report);",
      "int var = 1; Use(var /* argument */);",
    ].join("\r\n");
    expectSpans(source, [
      ["var", "keyword"],
      ["/* local */", "comment"],
      ["@class", "plain"],
      ["// value follows", "comment"],
      ["=", "operator"],
      ["foreach", "keyword"],
      ["var", "keyword"],
      ["// identify the item", "comment"],
      ["report", "plain"],
      ["/* source follows */", "comment"],
      ["in", "keyword"],
      ["int", "type"],
      ["var", "plain"],
      ["var", "plain"],
      ["/* argument */", "comment"],
    ]);
  });

  it("distinguishes a record declaration from a variable used with is, switch, or with", () => {
    expectSpans(
      "record @class(int Count); bool Test(@class record) { return record is { Count: 0 }; } " +
        "bool Read(@class record) { return record switch { _ => true }; } " +
        "@class Clone(@class record) { return record with { Count = 1 }; }",
      [
        ["record", "keyword"],
        ["@class", "plain"],
        ["return", "keyword"],
        ["record", "plain"],
        ["is", "keyword"],
        ["return", "keyword"],
        ["record", "plain"],
        ["switch", "keyword"],
        ["return", "keyword"],
        ["record", "plain"],
      ],
    );
  });

  it.each([
    ["a block comment", " /* data shape 🐈 */ ", "/* data shape 🐈 */"],
    ["a line comment", " // data shape\r\n ", "// data shape"],
    ["a Unicode line break", "\u0085", ""],
  ])("colors explicit record declarations across %s", (_name, trivia, comment) => {
    const source = [
      `public record${trivia}class Report(int Count);`,
      `public readonly record${trivia}struct Coordinate(int X);`,
    ].join("\r\n");
    const comments = comment ? [[comment, "comment"] as const] : [];
    expectSpans(source, [
      ["record", "keyword"],
      ...comments,
      ["class", "keyword"],
      ["record", "keyword"],
      ...comments,
      ["struct", "keyword"],
    ]);
  });

  it("keeps a record alias plain in a switch type pattern across a comment", () => {
    const source = [
      "using @record = System.String;",
      'object value = "text";',
      "switch (value) {",
      "  case record /* alias type */ text: _ = text.Length; break;",
      "}",
    ].join("\n");
    expectSpans(source, [
      ["@record", "plain"],
      ["case", "keyword"],
      ["record", "plain"],
      ["/* alias type */", "comment"],
      ["text", "plain"],
    ]);
  });

  it("does not infer an explicit record across a directive or an unfinished comment", () => {
    expectSpans(
      "record\r\n#if OPTIONAL\r\nclass Report(int Count);\r\n#endif\r\nrecord /* unfinished struct",
      [
        ["record", "plain"],
        ["#if", "keyword"],
        ["class", "keyword"],
        ["#endif", "keyword"],
        ["record", "plain"],
        ["/* unfinished struct", "comment"],
      ],
    );
  });

  it("keeps an ambiguous getter-like lambda name plain without hiding plain accessors", () => {
    expectSpans("new Func<int, int>[] { get => get + 1 }; int Value { get; set; }", [
      ["get", "plain"],
      ["get", "plain"],
      ["get", "keyword"],
      ["set", "keyword"],
    ]);
  });

  it("keeps restricted property accessors highlighted and similarly named fields plain", () => {
    const source = [
      "class Account {",
      "  public int Balance { get; private /* restricted */ set; }",
      "  public int Limit { protected internal get => 1; set { } }",
      "  public int Opening { get; private protected init; }",
      "  private int set;",
      "  int Read() => this.set;",
      "}",
    ].join("\n");
    expectSpans(source, [
      ["get", "keyword"],
      ["/* restricted */", "comment"],
      ["set", "keyword"],
      ["get", "keyword"],
      ["set", "keyword"],
      ["get", "keyword"],
      ["init", "keyword"],
      ["set", "plain"],
      ["set", "plain"],
    ]);
  });

  it.each(["\n", "\r\n", "\r", "\u0085", "\u2028", "\u2029"])(
    "colors accessor keywords across a line break %j and keeps lambda parameters plain",
    (newline) => {
      const source = [
        "class Review {",
        "  private int count;",
        "  public int 件数 {",
        "    get",
        "    { return count; }",
        "    set // 価格 🐈",
        "    { count = value; }",
        "  }",
        "  public int 更新 { get;",
        "    init /* initial value 🐾 */",
        "      ;",
        "  }",
        "  System.Func<int, int>[] Readers = {",
        "    get /* lambda parameter */",
        "      => get + 1",
        "  };",
        "}",
      ].join(newline);

      expectSpans(source, [
        ["get", "keyword"],
        ["return", "keyword"],
        ["set", "keyword"],
        ["// 価格 🐈", "comment"],
        ["get", "keyword"],
        ["init", "keyword"],
        ["/* initial value 🐾 */", "comment"],
        ["get", "plain"],
        ["/* lambda parameter */", "comment"],
        ["=>", "operator"],
        ["get", "plain"],
      ]);
    },
  );

  it.each([
    ["a block comment", " /* 説明 🐈 */ ", "/* 説明 🐈 */"],
    ["a line comment", " // description\r\n ", "// description"],
    ["a Unicode line break", "\u0085", ""],
  ])("keeps existing contextual token pairs across %s", (_name, trivia, comment) => {
    const source = [
      "global" + trivia + "using System;",
      "class Report {",
      "  global" + trivia + "::System.String Caption => System.String.Empty;",
      "  System.Collections.Generic.IEnumerable<int> Values() {",
      "    yield" + trivia + "return 42;",
      "    yield" + trivia + "break;",
      "  }",
      "  async System.Threading.Tasks.Task Read(System.IAsyncDisposable item,",
      "      System.Collections.Generic.IAsyncEnumerable<int> rows) {",
      "    await" + trivia + "using (item) { }",
      "    await" + trivia + "foreach (int row in rows) { }",
      "  }",
      "}",
    ].join("\r\n");
    const pieces = (kind: TokenKind) =>
      highlighted(source)
        .filter((token) => token.kind === kind)
        .map(({ from, to }) => source.slice(from, to));
    expect(pieces("keyword").filter((word) => ["global", "yield", "await"].includes(word))).toEqual(
      ["global", "global", "yield", "yield", "await", "await"],
    );
    expect(pieces("comment")).toEqual(comment ? Array(6).fill(comment) : []);
  });

  it.each(["\n", "\r\n", "\r", "\u0085", "\u2028", "\u2029"])(
    "keeps partial and file type modifiers across code trivia with %j",
    (newline) => {
      const source = [
        "partial /* declaration 🐈 */ class Report { }",
        "file // local to this source",
        "  class Filter { }",
        "class State { int partial; int @file;",
        "  int Read() => this.partial + @file;",
        "}",
        "partial",
        "#if OPTIONAL",
        "class Preview { }",
        "#endif",
        "file /* unfinished comment",
      ].join(newline);
      expectSpans(source, [
        ["partial", "keyword"],
        ["/* declaration 🐈 */", "comment"],
        ["class", "keyword"],
        ["file", "keyword"],
        ["// local to this source", "comment"],
        ["class", "keyword"],
        ["partial", "plain"],
        ["@file", "plain"],
        ["this", "keyword"],
        ["partial", "plain"],
        ["@file", "plain"],
        ["partial", "plain"],
        ["#if", "keyword"],
        ["#endif", "keyword"],
        ["file", "plain"],
        ["/* unfinished comment", "comment"],
      ]);
    },
  );

  it("recognizes file-local enums, delegates and modified types without coloring names called file", () => {
    const source = [
      "file /* 描画 🐈 */ enum Shade { Grey, Blue }",
      "file delegate bool Matches(Shade value);",
      "file static partial class Palette { }",
      "file readonly record struct Item(Shade Color);",
      "class Reader { int file; int Get() => this.file; }",
    ].join("\r\n");
    expectSpans(source, [
      ["file", "keyword"],
      ["/* 描画 🐈 */", "comment"],
      ["enum", "keyword"],
      ["file", "keyword"],
      ["delegate", "keyword"],
      ["file", "keyword"],
      ["static", "keyword"],
      ["partial", "keyword"],
      ["class", "keyword"],
      ["file", "keyword"],
      ["readonly", "keyword"],
      ["record", "keyword"],
      ["struct", "keyword"],
      ["file", "plain"],
      ["file", "plain"],
    ]);
    expectSpans("class C { int @file; void Read() { var file = 1; } }", [
      ["@file", "plain"],
      ["file", "plain"],
    ]);
  });

  it("colors an explicit generic constraint after a type or parameter list", () => {
    expectSpans(
      "interface Box<T> where T : class { T Copy<U>(U item) " +
        "where /* parameter */ U /* bound */ : T; }",
      [
        ["where", "keyword"],
        ["where", "keyword"],
      ],
    );
    expectSpans("class Container<@class> where @class : class {}", [["where", "keyword"]]);
    expectSpans("interface Missing<T> where true : class {}", [["where", "plain"]]);
  });

  it("keeps where plain as a pattern type, label, member or escaped name", () => {
    expectSpans("int Pick(int where, int x) => x > where ? (int)where : 0;", [
      ["where", "plain"],
      ["where", "plain"],
      ["where", "plain"],
    ]);
    expectSpans(
      "class where {} class C { void M(object x) { " +
        "switch (x) { case where T: break; } where: if (x is where) goto where; " +
        "var item = (C)x; item.where(); } void @where() {} }",
      [
        ["where", "plain"],
        ["where", "plain"],
        ["where", "plain"],
        ["where", "plain"],
        ["where", "plain"],
        ["where", "plain"],
        ["@where", "plain"],
      ],
    );
  });

  it("leaves contextual-looking identifiers plain outside supported token pairs", () => {
    expectSpans(
      "class Row { int global; int yield; int @await; " +
        "int Read() => this.global + yield + @await; }",
      [
        ["global", "plain"],
        ["yield", "plain"],
        ["@await", "plain"],
        ["this", "keyword"],
        ["global", "plain"],
        ["yield", "plain"],
        ["@await", "plain"],
      ],
    );
    expectSpans("global /* using is part of the unfinished comment", [
      ["global", "plain"],
      ["/* using is part of the unfinished comment", "comment"],
    ]);
  });

  it("keeps radix prefixes, legal separators, exponents and typed suffixes with the value", () => {
    const source = "0x_FaCEuL 0b__1010_0011LU 1__034L .5e-2m 1.25E+2F 2D 1m 1..3 1.ToString()";
    const numbers = highlighted(source).filter((part) => part.kind === "number");
    expect(numbers.map(({ from, to }) => source.slice(from, to))).toEqual([
      "0x_FaCEuL",
      "0b__1010_0011LU",
      "1__034L",
      ".5e-2m",
      "1.25E+2F",
      "2D",
      "1m",
      "1",
      "3",
      "1",
    ]);
    expectSpans(source, [["..", "operator"]]);
  });
});

describe("C# text and interpolation", () => {
  it("keeps escaped quotes and literal comment markers inside ordinary strings and characters", () => {
    const quoted = String.raw`"note \" // 道 🐾"`;
    const character = String.raw`'\''`;
    expectSpans(`${quoted}; ${character}; return true;`, [
      [quoted, "string"],
      [character, "string"],
      ["return", "keyword"],
      ["true", "literal"],
    ]);
  });

  it("preserves doubled verbatim quotes and CRLF, and recognizes the non-interpolated UTF-8 suffix", () => {
    const literal = '@"C:\\root\\ ""note""\r\n次の行"U8';
    expectSpans(`${literal}; "data"u8; return;`, [
      [literal, "string"],
      ['"data"u8', "string"],
      ["return", "keyword"],
    ]);
  });

  it("colors interpolation expressions, not the words or escaped braces around them", () => {
    expectSpans('$"{{return}} {value ?? 0} {new[] { 23 }[0]} done"; return;', [
      ["return", "string"],
      ["??", "operator"],
      ["0", "number"],
      ["new", "keyword"],
      ["23", "number"],
      ["0", "number"],
      ["done", "string"],
      ["return", "keyword"],
    ]);
  });

  it.each(["$@", "@$"])("reads multiline verbatim interpolation after the %s prefix", (prefix) => {
    expectSpans(prefix + '"A ""B""\r\n{Format("🌟", 7)} tail"; return;', [
      ['""B""', "string"],
      ['"🌟"', "string"],
      ["7", "number"],
      ["tail", "string"],
      ["return", "keyword"],
    ]);
  });

  it("resumes an outer interpolation after a nested interpolated string", () => {
    expectSpans('$"outer {Wrap($"inner {19}")} end"; return;', [
      ["outer", "string"],
      ["inner", "string"],
      ["19", "number"],
      ["end", "string"],
      ["return", "keyword"],
    ]);
  });

  it("uses the opening raw literal's quote count rather than ending at a shorter run", () => {
    const literal = '""""\r\n    line """ // 🐾\r\n    """"';
    expectSpans(literal + 'u8; return "next";', [
      [literal + "u8", "string"],
      ["return", "keyword"],
      ['"next"', "string"],
    ]);
  });

  it("counts dollars in raw interpolation, leaves shorter braces alone and highlights only holes", () => {
    expectSpans('$$$"""{{return}} {{{(false ? 41 : 42)}}} tail"""; return;', [
      ["{{return}}", "string"],
      ["false", "literal"],
      ["41", "number"],
      ["42", "number"],
      ["tail", "string"],
      ["return", "keyword"],
    ]);
  });

  it("keeps the outer braces literal when they touch a raw interpolation on both sides", () => {
    const source = '$$$"""猫🐈{{{{{(false ? 41 : 42),5:D3}}}}}後"""; return 7;';
    expectSpans(source, [
      ['$$$"""猫🐈{{', "string"],
      ["{{{(", "punctuation"],
      ["false", "literal"],
      ["?", "operator"],
      ["41", "number"],
      [":", "punctuation"],
      ["42", "number"],
      ["),", "punctuation"],
      ["5", "number"],
      [":", "punctuation"],
      ["D3", "string"],
      ["}}}", "punctuation"],
      ['}}後"""', "string"],
      ["return", "keyword"],
      ["7", "number"],
    ]);
  });

  it.each(['$"', '$@"', '@$"', '$"""', '$"""\r\n'])(
    "starts a format at the first top-level colon after %s",
    (opening) => {
      const closing = opening.includes('"""') ? '"""' : '"';
      const closeLine = opening.includes("\r\n") ? "\r\n" : "";
      expectSpans(
        opening +
          "{global::HH} {(global::System.Int32.MaxValue):D}" +
          closeLine +
          closing +
          "; return;",
        [
          ["global", "plain"],
          [":HH", "string"],
          ["global", "keyword"],
          ["::", "operator"],
          ["D", "string"],
          ["return", "keyword"],
        ],
      );
    },
  );

  it.each([1, 2])("keeps a format newline in a raw interpolation with %i delimiters", (count) => {
    const source =
      "$".repeat(count) +
      '"""a ' +
      "{".repeat(count) +
      "1:hello\r\nworld" +
      "}".repeat(count) +
      ' b"""; return 3;';
    expectSpans(source, [
      ["1", "number"],
      ["hello\r\nworld", "string"],
      [" b", "string"],
      ["return", "keyword"],
      ["3", "number"],
    ]);
  });

  it("distinguishes numeric alignment from the literal format in a hole", () => {
    expectSpans('$"{amount,7:000}"; return;', [
      ["7", "number"],
      ["000", "string"],
      ["return", "keyword"],
    ]);
  });
});

describe("C# trivia and incomplete documents", () => {
  it("reads XML documentation and block comments as inert text without nested block comments", () => {
    expectSpans("/// <see cref='Class'/>\r\n/* top /* nested */ return true;", [
      ["/// <see cref='Class'/>", "comment"],
      ["/* top /* nested */", "comment"],
      ["return", "keyword"],
      ["true", "literal"],
    ]);
  });

  it.each(["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029"])(
    "ends a line comment and recovers from an open regular quote on the next source line (%j)",
    (newline) => {
      expectSpans("// tail" + newline + '"unfinished' + newline + "return true;", [
        ["// tail", "comment"],
        ["unfinished", "string"],
        ["return", "keyword"],
        ["true", "literal"],
      ]);
    },
  );

  it("shows directives as text without evaluating their branches or following file references", () => {
    expectSpans('  #if NEVER\nreturn 35;\n#endif\n  #load "local.csx"\n@"#if\n#r"\n// #nullable', [
      ["#if", "keyword"],
      ["return", "keyword"],
      ["35", "number"],
      ["#endif", "keyword"],
      ["#load", "keyword"],
      ["#if\n#r", "string"],
      ["// #nullable", "comment"],
    ]);
  });

  it("does not start a region directive after ordinary code on the same line", () => {
    expectSpans("  #region title\nvalue; #region not_a_directive\n#endregion", [
      ["#region", "keyword"],
      ["region", "plain"],
      ["#endregion", "keyword"],
    ]);
  });

  it.each(["#line 12", "#load", "#r"])(
    "reads %s filenames literally and resumes ordinary C# strings on the next line",
    (directive) => {
      const filename = String.raw`"C:\maps\"`;
      const regular = String.raw`"escaped \"quote\""`;
      expectSpans(
        [
          directive + " " + filename + " // actual comment",
          directive + ' "file.dll"u8',
          directive + ' // missing argument: "not a filename"',
          "string note = " + regular + ";",
        ].join("\n"),
        [
          [filename, "string"],
          ["// actual comment", "comment"],
          ['"file.dll"', "string"],
          ["u8", "plain"],
          ['// missing argument: "not a filename"', "comment"],
          ["string", "type"],
          [regular, "string"],
        ],
      );
    },
  );

  it("keeps the file-based app's shebang and package directive inert without interpreting lookalikes", () => {
    const shebang = "#!/usr/bin/env dotnet";
    const directive = "#:package Widget@1.2.3";
    expectSpans(
      [shebang, directive, 'string text = "' + directive + '";', "// " + shebang, "return;"].join(
        "\n",
      ),
      [
        [shebang, "comment"],
        [directive, "comment"],
        ['"' + directive + '"', "string"],
        ["// " + shebang, "comment"],
        ["return", "keyword"],
      ],
    );
    expectSpans('# ! "not a shebang"\n# :package "not a directive"\n# if DEBUG\n#endif', [
      ['"not a shebang"', "string"],
      ['"not a directive"', "string"],
      ["# if", "keyword"],
      ["#endif", "keyword"],
    ]);
  });

  it("retains valid UTF-16 boundaries for every incomplete prefix of mixed source", () => {
    const source = '𐐀; /*長🐾*/\r\n$@"{{🙂}} {42}"; $$"""🍊 {{true}}"""; return;';
    for (let cut = 0; cut <= source.length; cut++) {
      const input = source.slice(0, cut);
      const tokens = highlighted(input);
      let end = 0;
      const slices: string[] = [];
      for (const token of tokens) {
        slices.push(input.slice(end, token.from), input.slice(token.from, token.to));
        end = token.to;
      }
      expect(slices.join("") + input.slice(end)).toBe(input);
    }
  });

  it("returns the whole source to plaintext when its display intervals exceed the budget", () => {
    const source = "int qty = 21; // memo\r\n";
    const tokens = highlighted(source);
    const budget = displayIntervals(source, tokens);
    expect(read(source, budget)).toEqual({ status: "ok", tokens });
    expect(read(source, budget - 1)).toEqual({ status: "plain", reason: "limit" });
    expect(read(source.repeat(1_200), 6)).toEqual({ status: "plain", reason: "limit" });
  });

  it("keeps deeply nested interpolation bounded without producing unusable offsets", () => {
    const input = '$"{'.repeat(150) + "1" + '}"'.repeat(150);
    const result = read(input);
    if (result.status === "ok") {
      expect(result.tokens.length).toBeGreaterThan(0);
      expect(validTokens(input, result.tokens)).toBe(true);
    } else expect(result.reason).toBe("limit");
  });
});

it("resumes each enclosing interpolated literal after a nested formatted field ends", () => {
  const source = '$$"""outer {{Format($"inner {value,3:X2} end"):D3}} tail"""; return 7;';
  expectSpans(source, [
    ["outer ", "string"],
    ["{{", "punctuation"],
    ["inner ", "string"],
    ["3", "number"],
    ["X2", "string"],
    [" end", "string"],
    ["D3", "string"],
    ["}}", "punctuation"],
    [" tail", "string"],
    ["return", "keyword"],
    ["7", "number"],
  ]);
});
