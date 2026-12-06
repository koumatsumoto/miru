import { describe, expect, it } from "vite-plus/test";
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
type HighlightExample = {
  behavior: string;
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

function expectHighlights({ filename, fence, source, excerpts }: HighlightExample) {
  const chosen = registry.forFilename(filename);
  expect(chosen).toBeDefined();
  expect(registry.forFence(fence)).toBe(chosen);
  const result = tokenize(registry, chosen, source, options);
  expect(tokenize(registry, registry.forFence(fence), source, options)).toEqual(result);
  if (result.status !== "ok") throw Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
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
}

function examples(cases: readonly HighlightExample[]) {
  it.each(cases)("$behavior", expectHighlights);
}

describe("Selection and display limits", () => {
  it("selects an explicit file or fence hint and declines unsupported formats", () => {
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

  it("counts display intervals, including uncolored gaps, and falls back atomically", () => {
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

  it("preserves valid ranges around deep interpolation without requiring full nesting", () => {
    for (const [hint, open, close] of [
      ["tsx", "`${", "}`"],
      ["py", 'f"{', '}"'],
    ] as const) {
      const source = open.repeat(150) + "8" + close.repeat(150);
      const result = tokenize(registry, registry.forFence(hint), source, options);
      if (result.status === "ok") {
        expect(result.tokens.length).toBeGreaterThan(0);
        expect(validTokens(source, result.tokens)).toBe(true);
      } else expect(result.reason).toBe("limit");
    }
  });
});

describe("JavaScript lexical context", () => {
  it.each(["js", "jsx", "ts", "tsx"])(
    "preserves the source boundaries of a hashbang, a line comment, and an unfinished block in %s",
    (extension) => {
      for (const ending of ["\n", "\r", "\r\n", "\u2028", "\u2029"]) {
        const source = "#!miru🪐" + ending + "// 注釈" + ending + "if (ok) /狐/u; /* 未完";
        expectHighlights({
          behavior: "physical terminators stay outside the comments and the next statement is read",
          filename: "source." + extension,
          fence: extension,
          source,
          excerpts: [
            ["#!miru🪐", "comment"],
            ["// 注釈", "comment"],
            ["/狐/u", "regexp"],
            ["/* 未完", "comment"],
          ],
        });
      }
    },
  );

  it.each(["js", "jsx", "ts", "tsx"])(
    "keeps nested named alternatives as values, not properties or types, in %s",
    (extension) => {
      expectHighlights({
        behavior: "named value choices nest and associate to the right across trivia",
        filename: "paths." + extension,
        fence: extension,
        source:
          "const simple = flag ? first : second; " +
          "const nested = outer ? inner ? middle : other : tail ? end : last; " +
          "function path(flag) { return flag /* choose */ ? yes /* left */ : no; }",
        excerpts: [
          ["first", "plain"],
          ["second", "plain"],
          ["middle", "plain"],
          ["other", "plain"],
          ["end", "plain"],
          ["last", "plain"],
          ["yes", "plain"],
          ["no", "plain"],
        ],
      });
    },
  );

  it("colors the whole sparse result of a regexp statement after a debugger line", () => {
    const source = "debugger\r\n/雨/u;";
    const result = tokenize(registry, registry.forFilename("inspect.js"), source, options);
    expect(result).toEqual({
      status: "ok",
      tokens: [
        { from: 0, to: 8, kind: "keyword" },
        { from: 10, to: 14, kind: "regexp" },
        { from: 14, to: 15, kind: "punctuation" },
      ],
    });
  });
  it.each(["\n", "\r\n", "\r", "\u2028", "\u2029"])(
    "reads a regexp after a block following a return line break %j",
    (eol) => {
      for (const split of [eol, " /* 改行🐈" + eol + " */ "]) {
        const source = "function render() { return" + split + "{ ready(); }\n/光/u.test(text); }";
        expectHighlights({
          behavior: "the braces start a new statement rather than a return value",
          filename: "view.js",
          fence: "js",
          source,
          excerpts: [["/光/u", "regexp"]],
        });
      }
    },
  );

  it.each(["\n", "\r", "\r\n", "\u2028", "\u2029"])(
    "recognizes declarations after an expression without a semicolon %j",
    (eol) => {
      expectHighlights({
        behavior: "ends the previous statement before a function or class declaration",
        filename: "module.mjs",
        fence: "js",
        source:
          "const title = '記録🐈'" +
          eol +
          "function snapshot() {} /報告/u.test(title);" +
          eol +
          "const count = [1] /* declaration boundary" +
          eol +
          " */ " +
          "class Book {} /記録/u.test(title);" +
          eol +
          "const divisor = 2; const value =" +
          eol +
          "function item() {} / divisor;",
        excerpts: [
          ["'記録🐈'", "string"],
          ["/報告/u", "regexp"],
          ["/記録/u", "regexp"],
          ["/", "operator", 7],
        ],
      });
    },
  );

  it.each(["", "*"])(
    "recognizes an async function%s declaration after a semicolonless statement, not an assigned expression",
    (star) => {
      const source = [
        "const name = '受付🐈'",
        `async /* local */ function${star} load() {} /受付/u.test(name);`,
        "const ratio =",
        `async function${star} named() {} / 2;`,
        "const async = (n) => n; const seen = 1",
        "async(4) / 2;",
      ].join("\r\n");
      const result = tokenize(registry, javascript, source, options);
      if (result.status !== "ok") throw Error(result.reason);
      expect(
        result.tokens.filter((t) => t.kind === "regexp").map((t) => source.slice(t.from, t.to)),
      ).toEqual(["/受付/u"]);
      expect(
        result.tokens.filter((t) => t.kind === "operator" && source.slice(t.from, t.to) === "/"),
      ).toHaveLength(2);
    },
  );

  it("recognizes an exported declaration after an expression without a semicolon", () => {
    expectHighlights({
      behavior: "recognizes an exported declaration after a closed template",
      filename: "module.mjs",
      fence: "js",
      source: "const title = `案内🐈`\nexport default class Book {} /案内/u.test(title);",
      excerpts: [
        ["`案内🐈`", "string"],
        ["export", "keyword"],
        ["/案内/u", "regexp"],
      ],
    });
  });

  examples([
    {
      behavior: "keeps a same-line return value and a member named return before division",
      filename: "quotient.js",
      fence: "js",
      source:
        "function measure() { return { offset: 4 } /* value\n */ / divisor; }\n" +
        "const fraction = item?.return\n/ divisor;",
      excerpts: [
        ["4", "number"],
        ["/", "operator", 3],
        ["return", "property", 2],
        ["/", "operator", 4],
      ],
    },
    {
      behavior: "keeps return line boundaries inside a TSX expression inside a template",
      filename: "view.tsx",
      fence: "tsx",
      source:
        "`項目🐈 ${<Entry result={() => { return\n{ const n: number = 4; }\n/光/u.test(text); }} />}`",
      excerpts: [
        ["Entry", "tag"],
        ["number", "type"],
        ["/光/u", "regexp"],
      ],
    },
  ]);

  examples([
    {
      behavior:
        "preserves an escaped property spelling and leaves the ordinary Unicode name uncolored",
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
      behavior: "reads a regexp in operand position without treating division as a regexp",
      filename: "calculation.mjs",
      fence: "mjs",
      source: "const scale = batch / size; const expr = /[/]🐾/u;",
      excerpts: [
        ["/", "operator"],
        ["/[/]🐾/u", "regexp"],
      ],
    },
    {
      behavior: "reads a regexp after a labeled jump and treats a member named break as a property",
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
      behavior: "reads a regexp statement after a debugger comment containing a line break",
      filename: "review.js",
      fence: "js",
      source: "if (ready) debugger /* done\r\n */ /晴/u.test(text);",
      excerpts: [
        ["debugger", "keyword"],
        ["/* done\r\n */", "comment"],
        ["/晴/u", "regexp"],
        ["test", "property"],
      ],
    },
    {
      behavior: "keeps division after a property named debugger followed by a line break",
      filename: "quotient.js",
      fence: "js",
      source: "const rate = sample?.debugger\u2028 / gap / total;",
      excerpts: [
        ["debugger", "property"],
        ["/", "operator"],
        ["/", "operator", 2],
      ],
    },
    {
      behavior: "reads expressions both inside a template and inside a nested template",
      filename: "layout.js",
      fence: "js",
      source: "const view = `先🐈 ${item.name} ${`中 ${2}`} 後`;",
      excerpts: [
        ["name", "property"],
        ["2", "number"],
      ],
    },
  ]);
});

describe("Function names that resemble language words", () => {
  it.each(["ts", "tsx"])(
    "recognizes an explicit function name before its type parameters in %s",
    (extension) => {
      expectHighlights({
        behavior:
          "type parameters belong to the named function, not to an accessor or type keyword",
        filename: "sequence." + extension,
        fence: extension,
        source:
          "async function* get /* values */ <T>(value: T) { yield value; } " +
          "const make = function string<U>(value: U): string { return String(value); }; " +
          "const view = { get length() { return 1; } }; const less = holder.function < limit;",
        excerpts: [
          ["get", "function"],
          ["string", "function"],
          ["string", "type", 2],
          ["get", "keyword", 2],
          ["function", "property", 3],
          ["limit", "plain"],
        ],
      });
    },
  );
  examples([
    {
      behavior: "distinguishes a named function from an accessor and import alias",
      filename: "reader.mjs",
      fence: "js",
      source:
        "import { function as helper } from './helper.js'; async function get() {} const view = { get count() { return 1; } }; const seq = function* rows() {};",
      excerpts: [
        ["as", "keyword"],
        ["get", "function"],
        ["get", "keyword", 2],
        ["rows", "function"],
      ],
    },
    {
      behavior:
        "keeps the explicit name of a generator distinct from keywords and type annotations",
      filename: "readers.ts",
      fence: "ts",
      source:
        "async function /* head */ * /* name */ get() { yield 1; } " +
        "const make = function* string(value: string) { yield value; }; " +
        "const scale = holder.function * amount;",
      excerpts: [
        ["get", "function"],
        ["string", "function"],
        ["string", "type", 2],
        ["function", "property", 3],
        ["amount", "plain"],
      ],
    },
    {
      behavior: "keeps type and declaration words in their ordinary roles outside function names",
      filename: "reader.ts",
      fence: "ts",
      source:
        "function declare() {} function string(value: string) { return value; } declare let label: string;",
      excerpts: [
        ["declare", "function"],
        ["string", "function"],
        ["string", "type", 2],
        ["declare", "keyword", 2],
        ["string", "type", 3],
      ],
    },
  ]);
});

describe("TypeScript expressions and declarations", () => {
  it.each(["ts", "tsx"])(
    "starts a regexp statement after a simple interface declaration in %s",
    (extension) => {
      expectHighlights({
        behavior:
          "comments do not hide the declaration boundary or turn a member quotient into a regexp",
        filename: "model." + extension,
        fence: extension,
        source:
          "const title = '準備🐈' /* next\r\n */ " +
          "interface Options /* name */ { value: string } /* same line */ /後/u.test(title); " +
          "if (ready) { interface Local { enabled: boolean } /内/u.test(title); } " +
          "export interface Visible {} // declaration\u2028/外/u.test(title); " +
          "const rate = sample.interface /* member */ / divisor / factor;",
        excerpts: [
          ["Options", "type"],
          ["Local", "type"],
          ["Visible", "type"],
          ["/後/u", "regexp"],
          ["/内/u", "regexp"],
          ["/外/u", "regexp"],
          ["interface", "property", 4],
          ["divisor", "plain"],
          ["factor", "plain"],
        ],
      });
    },
  );
  it("preserves optional and conditional type annotations alongside value choices in TSX", () => {
    expectHighlights({
      behavior: "a question mark inside a type is not a runtime choice",
      filename: "rows.tsx",
      fence: "tsx",
      source:
        "type Result<T> = T extends () => Item ? Left : Right; " +
        "type Flags<T> = { [K in keyof T]?: Option }; " +
        "type Named<T> = T extends Bound ? Chosen : Alternate; " +
        "const factory = ready ? (x: Input): Output => x : backup; " +
        "const choose = (flag: boolean, input?: Input): Output => { " +
        "return flag ? local : remote; }; " +
        "const label = <Label content={ready ? primary : secondary} />;",
      excerpts: [
        ["Right", "type"],
        ["Option", "type"],
        ["Alternate", "type"],
        ["Input", "type"],
        ["Output", "type"],
        ["Input", "type", 2],
        ["Output", "type", 2],
        ["local", "plain"],
        ["remote", "plain"],
        ["Label", "tag"],
        ["primary", "plain"],
        ["secondary", "plain"],
      ],
    });
  });
  examples([
    {
      behavior: "reads a nested template type and a nested runtime template in a generic function",
      filename: "caption.ts",
      fence: "ts",
      source:
        "const render = <T extends `label:${`item>${string}`}`>(value: T) => `表示:${`${value}`}`; const later = 42;",
      excerpts: [
        ["extends", "keyword"],
        ["`item>", "string"],
        ["string", "type"],
        ["`表示:", "string"],
        ["42", "number"],
      ],
    },
    {
      behavior:
        "keeps same-line postfix division separate from a prefix update after a line terminator",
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
      behavior:
        "marks ordinary optional chaining and separates a conditional question mark from a decimal",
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
      behavior: "reads conditional values as expressions and the same spellings as object keys",
      filename: "choices.js",
      fence: "javascript",
      source:
        "const keys = { null: 0, true: 1, this: 2, current: 3, 'false': 4 }; " +
        "const pick = a ? /* choose */ null : b ? true : c ? this : d ? current : false; " +
        "const other = a ? keys.current : keys?.null;",
      excerpts: [
        ["null", "property"],
        ["true", "property"],
        ["this", "property"],
        ["current", "property"],
        ["'false'", "string"],
        ["null", "literal", 2],
        ["true", "literal", 2],
        ["this", "literal", 2],
        ["current", "plain", 2],
        ["false", "literal", 2],
        ["current", "property", 3],
        ["null", "property", 3],
      ],
    },
    {
      behavior:
        "preserves optional annotations and literal branches of TypeScript conditional types",
      filename: "choices.ts",
      fence: "ts",
      source:
        "type Pick<T> = T extends { ready?: boolean } ? null : false; " +
        "const answer = ready ? { false: true } : fallback;",
      excerpts: [
        ["boolean", "type"],
        ["null", "literal"],
        ["false", "literal"],
        ["false", "property", 2],
        ["true", "literal"],
      ],
    },
    {
      behavior: "marks type names and keeps division after a postfix non-null assertion",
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
      behavior:
        "keeps definite spans around a return type without promising how an ambiguous slash is read",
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
  ]);
});

describe("JSX and TSX", () => {
  it("ends a JSX-valued statement before a function declaration but not before a division", () => {
    expectHighlights({
      behavior: "scans another TSX element after the declaration without losing original ranges",
      filename: "view.tsx",
      fence: "tsx",
      source:
        'const icon = <Label text="頁🐈" />\r\n' +
        "function render() { return <Ready />; } /頁/u.test(title);\r\n" +
        "const scaled = <Box />\r\n / divisor;",
      excerpts: [
        ["Label", "tag"],
        ['"頁🐈"', "string"],
        ["Ready", "tag"],
        ["/頁/u", "regexp"],
        ["Box", "tag"],
        ["/", "operator", 6],
      ],
    });
  });

  it("recovers a TSX declaration and its JSX body after an unfinished short string", () => {
    expectHighlights({
      behavior: "an unfinished short string does not hide code on the next physical line",
      filename: "view.tsx",
      fence: "tsx",
      source:
        'const pending = "まだ🐈\r\nfunction render() { return <Ready />; } /済/u.test(note);',
      excerpts: [
        ['"まだ🐈', "string"],
        ["render", "function"],
        ["Ready", "tag"],
        ["/済/u", "regexp"],
      ],
    });
  });

  it.each(["jsx", "tsx"])(
    "preserves comments and spacing inside qualified element names (%s)",
    (extension) => {
      expectHighlights({
        behavior: "qualified names keep tag color, not attribute color",
        filename: "view." + extension,
        fence: extension,
        source:
          'const view = <UI /* opening */ . Report title="初期"><svg\n : text>額</svg :\n text></UI. /* closing */ Report>; const after = 234;',
        excerpts: [
          ["Report", "tag"],
          ["Report", "tag", 2],
          ["text", "tag"],
          ["text", "tag", 2],
          ["/* opening */", "comment"],
          ["/* closing */", "comment"],
          ["title", "attribute"],
          ['"初期"', "string"],
          ["額", "plain"],
          ["234", "number"],
        ],
      });
    },
  );

  it.each(["jsx", "tsx"])(
    "keeps direct JSX attributes separate from the surrounding tag (%s)",
    (extension) => {
      const source =
        "const view = <Panel\r\n" +
        '  heading= /* label > */ <Label icon=<Mark /> note="top >" />\r\n' +
        "  footer=<><Badge active={/ready/u.test(raw)}>plain / 🐈 &amp;</Badge></>\r\n" +
        "  wrapped={<Seal shown={true} />}\r\n" +
        '  color="blue" />;\r\n' +
        "const width = 42 / scale;";
      expectHighlights({
        behavior: "a direct JSX element or fragment is one value",
        filename: "view." + extension,
        fence: extension,
        source,
        excerpts: [
          ["heading", "attribute"],
          ["/* label > */", "comment"],
          ["Label", "tag"],
          ["icon", "attribute"],
          ["Mark", "tag"],
          ["note", "attribute"],
          ['"top >"', "string"],
          ["footer", "attribute"],
          ["Badge", "tag"],
          ["Badge", "tag", 2],
          ["active", "attribute"],
          ["/ready/u", "regexp"],
          ["plain / 🐈 &amp;", "plain"],
          ["wrapped", "attribute"],
          ["Seal", "tag"],
          ["shown", "attribute"],
          ["true", "literal"],
          ["color", "attribute"],
          ['"blue"', "string"],
          ["/>;", "punctuation"],
          ["42", "number"],
        ],
      });
    },
  );

  examples([
    {
      behavior: "ignores template text when distinguishing a TSX generic arrow from a tag",
      filename: "caption.tsx",
      fence: "tsx",
      source:
        "const render = <T extends `label:${`item>${string}`}`>(value: T) => <Chip<string> caption={`表示:${`${value}`}`} />; const later = 42;",
      excerpts: [
        ["extends", "keyword"],
        ["`item>", "string"],
        ["string", "type"],
        ["Chip", "tag"],
        ["caption", "attribute"],
        ["`表示:", "string"],
        ["42", "number"],
      ],
    },
    {
      behavior: "reads a nested template type argument without losing the following JSX attributes",
      filename: "label.tsx",
      fence: "tsx",
      source:
        'const view = <Chip<`label:${`item>${"cash"}`}`> caption="label:item>cash" />; const later = 42;',
      excerpts: [
        ["Chip", "tag"],
        ["`item>", "string"],
        ['"cash"', "string"],
        ["caption", "attribute"],
        ['"label:item>cash"', "string"],
        ["42", "number"],
      ],
    },
    {
      behavior: "distinguishes a constrained generic arrow from a JSX tag with type arguments",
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
      behavior: "marks fragments and namespaced tags without decoding JSX child text",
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
      behavior: "reads JSX immediately after spread and resumes ordinary member access",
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
      behavior: "keeps an unfinished JSX attribute visible without validating the source",
      filename: "reading.tsx",
      fence: "tsx",
      source: 'const view = <labeled title="unfinished🐈',
      excerpts: [
        ["labeled", "tag"],
        ['"unfinished🐈', "string"],
      ],
    },
  ]);
});

describe("Python literals and interpolation", () => {
  examples([
    {
      behavior:
        "reads raw bytes and triple-quoted CRLF text without treating internal hashes as comments",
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
      behavior: "keeps a named Unicode escape separate from nested f-string format fields",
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
      behavior:
        "recognizes re-used quotes and a physical-line comment inside an f-string expression",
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
      behavior: "marks raw t-string interpolation and conversion without evaluating expressions",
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
      behavior: "preserves an escaped line break but resumes after each unfinished short string",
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
  ]);
});

describe("Python contextual keywords and expressions", () => {
  examples([
    {
      behavior:
        "recognizes match and case across lambda parameters and guards without coloring an ordinary attribute",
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
      behavior: "recognizes compact match subjects and decimal or negative case patterns",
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
      behavior:
        "distinguishes expression decorators and dotted decorators from infix matrix multiplication",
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
      behavior: "marks type aliases in inline if and else suites",
      filename: "branches.py",
      fence: "py",
      source: "if enabled: type Scalar = tuple[int, str]\r\nelse: type Result[T] = tuple[T, ...]",
      excerpts: [
        ["type", "keyword"],
        ["Scalar", "type"],
        ["type", "keyword", 2],
        ["Result", "type"],
        ["...", "literal"],
      ],
    },
    {
      behavior:
        "finds suite delimiters after grouped conditions and after a lambda in a case guard",
      filename: "conditions.py",
      fence: "py",
      source:
        "if (\r\n    ready\r\n): type Pair = tuple[int, int]\r\nmatch row:\r\n    case _ if lambda check: check: type Entry = str",
      excerpts: [
        ["type", "keyword"],
        ["Pair", "type"],
        ["case", "keyword"],
        ["lambda", "keyword"],
        ["type", "keyword", 2],
        ["Entry", "type"],
      ],
    },
    {
      behavior: "marks an inline type alias after async with or except*",
      filename: "session.py",
      fence: "python",
      source:
        "async def profile():\r\n    async with session(): type Payload = bytes\r\n    try: await read()\r\n    except* ValueError: type Failure = str",
      excerpts: [
        ["type", "keyword"],
        ["Payload", "type"],
        ["except", "keyword"],
        ["*", "operator"],
        ["type", "keyword", 2],
        ["Failure", "type"],
      ],
    },
    {
      behavior:
        "does not treat an ordinary type name after an annotation, lambda, mapping or suite as an alias",
      filename: "annotations.py",
      fence: "py",
      source:
        'reading: type = int\r\nchecker = lambda: type(check)\r\nrecord = {"name": type(item)}\r\nif ready: type(fallback)',
      excerpts: [
        ["type", "plain"],
        ["type", "plain", 2],
        ["type", "plain", 3],
        ["type", "plain", 4],
      ],
    },
    {
      behavior: "marks type aliases and numeric forms while leaving ordinary identifiers uncolored",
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
  ]);
});

describe("Calls and property names separated from their punctuation by trivia", () => {
  it.each([
    ["report.js", "js"],
    ["report.ts", "ts"],
    ["report.jsx", "jsx"],
    ["report.tsx", "tsx"],
  ])("keeps the name and authored comments separate in %s", (filename, fence) => {
    const annotation = "/* " + "集計🐈".repeat(180) + " */";
    const source = [
      "const summary = { 合計 " + annotation + " : 3 };",
      "report // displayed next",
      "(summary);",
      "inspect\u2028(summary);",
      "const copied = unchanged /* not a call */ + summary.合計;",
      "const object = flag ? first /* not a key */ : 42;",
    ].join("\r\n");
    expectHighlights({
      behavior: "only the next significant token identifies calls and property names",
      filename,
      fence,
      source,
      excerpts: [
        ["合計", "property"],
        [annotation, "comment"],
        ["report", "function"],
        ["// displayed next", "comment"],
        ["inspect", "function"],
        ["unchanged", "plain"],
        ["/* not a call */", "comment"],
        ["first", "plain"],
        ["42", "number"],
      ],
    });
  });
});
