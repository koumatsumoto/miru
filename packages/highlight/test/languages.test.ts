import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, type Language } from "../src/index.ts";
import { javascript, typescript, tsx, jsx, json, jsonc } from "../src/languages/index.ts";
const registry = createRegistry([javascript, typescript, tsx, jsx, json, jsonc]);
function colored(source: string, id: string) {
  const result = tokenize(registry, registry.forFence(id), source, {
    maxTokens: 200,
    maxEmbeddedDepth: 1,
  });
  if (result.status !== "ok") throw new Error(result.reason);
  return Object.fromEntries(result.tokens.map((t) => [source.slice(t.from, t.to), t.kind]));
}
it("uses the same rules for extensions and code fences", () => {
  expect(registry.forFilename("src/API.d.MTS")).toBe(typescript);
  expect(registry.forFence("TS linenums")).toBe(typescript);
  expect(registry.forFilename("package.json")).toBe(json);
  expect(registry.forFilename("main.py")).toBeUndefined();
  expect(() => createRegistry([javascript, { ...tsx, aliases: ["js"] }])).toThrow("Duplicate");
});
it("distinguishes regexes, division, and nested templates", () => {
  expect(
    colored("if (x) /[/]/i.test(x); a / b; return \x60outer ${x+ \x60inner ${42}\x60}\x60", "js"),
  ).toMatchObject({ "/[/]/i": "regexp", "/": "operator", "42": "number", "\x60outer ": "string" });
});
it("distinguishes a regexp after a statement block from division after an object", () => {
  expect(
    colored("if (ready) {} /ok/.test(text); const ratio = { value: 12 } / a / b;", "js"),
  ).toMatchObject({ "/ok/": "regexp", "/": "operator", "12": "number" });
  expect(colored("const use = () => { if (ready) {} /ok/.test(text); };", "js")).toHaveProperty(
    "/ok/",
    "regexp",
  );
});

it("preserves literal Unicode separators inside quoted ECMAScript strings", () => {
  for (const language of ["js", "ts", "jsx", "tsx"]) {
    for (const separator of ["\u2028", "\u2029"]) {
      for (const quote of ["'", '"']) {
        const literal = quote + "🐈" + separator + "春" + quote;
        const source = "const caption = " + literal + "; const following = 42;\r\nconst tail = 7;";
        const result = tokenize(registry, registry.forFence(language), source, {
          maxTokens: 200,
          maxEmbeddedDepth: 1,
        });
        if (result.status !== "ok") throw new Error(result.reason);
        const start = source.indexOf(literal);
        expect(result.tokens.filter(({ kind }) => kind === "string")).toEqual([
          { from: start, to: start + literal.length, kind: "string" },
        ]);
        const after = source.indexOf("42");
        expect(result.tokens).toContainEqual({ from: after, to: after + 2, kind: "number" });
      }
    }
  }
  expect(colored('const value = "a\\\r\nb"; 42;', "js")).toMatchObject({
    '"a\\\r\nb"': "string",
    "42": "number",
  });
  expect(colored("// a\u2028const after = 42;", "js")).toMatchObject({
    "// a": "comment",
    "42": "number",
  });
});

it("recognizes TSX generics, JSX tags, and nested expressions", () => {
  expect(
    colored("const render = <T,>(value: T) => <Tag count={42}><b>{value}</b></Tag>", "tsx"),
  ).toMatchObject({
    const: "keyword",
    T: "type",
    Tag: "tag",
    count: "attribute",
    "42": "number",
    b: "tag",
  });
  expect(colored("a < b", "jsx")).toMatchObject({ "<": "operator" });
});
it("colors TSX component type arguments and resumes JSX attributes and following statements", () => {
  expect(
    colored(
      "const view = <Select<Option<List<T>>> value={item} />;\nexport const next = 42;",
      "tsx",
    ),
  ).toMatchObject({
    Select: "tag",
    Option: "type",
    List: "type",
    T: "type",
    value: "attribute",
    export: "keyword",
    "42": "number",
  });
  expect(colored("const view = <Select\n<() => boolean> value={item} />;", "tsx")).toMatchObject({
    Select: "tag",
    boolean: "type",
    value: "attribute",
  });
  expect(colored("const fn = <T extends List<V>>(item: T) => item;", "tsx")).not.toHaveProperty(
    "T",
    "tag",
  );
});
it("keeps scanning after const type parameters in TSX", () => {
  const tokens = colored(
    "const identity = <const T,>(x: T) => x;\nexport const after = 42;",
    "tsx",
  );
  expect(tokens).toMatchObject({ const: "keyword", T: "type", export: "keyword", "42": "number" });
  expect(Object.values(tokens)).not.toContain("tag");
});
it("distinguishes JSX after default export and division after keyword-named properties", () => {
  expect(colored("export default <Button disabled={true} />", "jsx")).toMatchObject({
    Button: "tag",
    disabled: "attribute",
  });
  for (const access of ["obj.return", "obj?.return"]) {
    const tokens = colored("const ratio = " + access + " / a / b;", "js");
    expect(tokens).toMatchObject({ return: "property", "/": "operator" });
    expect(Object.values(tokens)).not.toContain("regexp");
  }
});
it("distinguishes JSON keys, values and JSONC comments", () => {
  expect(colored('{"key":"value","arr":[true,/* comment */-3.1e+2]}', "jsonc")).toMatchObject({
    '"key"': "property",
    '"value"': "string",
    true: "literal",
    "/* comment */": "comment",
    "-3.1e+2": "number",
  });
  expect(colored('{"key":/* comment */2}', "json")).not.toHaveProperty("/* comment */");
});

it("recovers JSON keys after an invalid backslash at a physical line break", () => {
  for (const language of ["json", "jsonc"]) {
    for (const newline of ["\n", "\r", "\r\n"]) {
      const source = '{"caption":"unfinished\\' + newline + ', "next":42,"tail":true}';
      expect(colored(source, language)).toMatchObject({
        '"caption"': "property",
        '"unfinished\\': "string",
        '"next"': "property",
        "42": "number",
        '"tail"': "property",
        true: "literal",
      });
    }
    const cooked = '{"path":"a\\\\b","caption":"a\\nb\\"c","next":42}';
    expect(colored(cooked, language)).toMatchObject({
      '"path"': "property",
      '"a\\\\b"': "string",
      '"a\\nb\\"c"': "string",
      "42": "number",
    });
  }
});

it("requires valid original ranges, including gaps in the budget", () => {
  const sample: Language = {
    id: "toy",
    extensions: [".toy"],
    aliases: ["toylang"],
    scan({ emit }) {
      emit(1, 2, "keyword");
    },
  };
  const toy = createRegistry([sample]);
  expect(toy.forFilename("demo.toy")).toBe(toy.forFence("toylang"));
  expect(tokenize(toy, sample, "abc", { maxTokens: 2, maxEmbeddedDepth: 1 })).toEqual({
    status: "plain",
    reason: "limit",
  });
  expect(tokenize(toy, sample, "🐈", { maxTokens: 5, maxEmbeddedDepth: 1 })).toEqual({
    status: "plain",
    reason: "invalid-tokens",
  });
});

it("resumes TSX code after comments in a generic arrow's parameter head", () => {
  for (const head of [
    "<T /* comment */,>",
    "<const /* comment */ T,>",
    "<T extends Widget> /* comment */",
  ]) {
    const tokens = colored(
      "const id = " + head + "(value: T) => value;\nexport const next = 42;",
      "tsx",
    );
    expect(tokens).toMatchObject({ "/* comment */": "comment", export: "keyword", "42": "number" });
    expect(Object.values(tokens)).not.toContain("tag");
  }
  expect(colored("const view = <Select extends={true}>(text)</Select>;", "tsx")).toMatchObject({
    Select: "tag",
    extends: "attribute",
  });
});

it("keeps JSX tag comments from closing the tag or coloring literal child text", () => {
  const source =
    "const view = <Select\r\n" +
    "  /* label > comment <Panel /> 🐈 */ extends={true}\r\n" +
    "  // note > end tag\r\n" +
    '  caption="a > b">plain /* literal &gt; */ {"x > y"}</Select>;\r\n' +
    "export const after = 42;";
  for (const language of ["jsx", "tsx"]) {
    const result = tokenize(registry, registry.forFence(language), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    const expected = [
      ["/* label > comment <Panel /> 🐈 */", "comment"],
      ["// note > end tag", "comment"],
      ["extends", "attribute"],
      ["caption", "attribute"],
      ['"a > b"', "string"],
      ['"x > y"', "string"],
      ["export", "keyword"],
      ["42", "number"],
    ] as const;
    for (const [text, kind] of expected) {
      const from = source.indexOf(text);
      expect(result.tokens).toContainEqual({ from, to: from + text.length, kind });
    }
    const textStart = source.indexOf("plain");
    const textEnd = source.indexOf('{"x > y"}');
    expect(result.tokens.some(({ from, to }) => to > textStart && from < textEnd)).toBe(false);
    expect(result.tokens.filter(({ kind }) => kind === "tag")).toHaveLength(2);
  }
  expect(
    colored('const view = <Select /* one > two */ label="a > b" />; const after = 42;', "jsx"),
  ).toMatchObject({ "/* one > two */": "comment", label: "attribute", "42": "number" });
});

it("still reads JSX type arguments after a tag comment", () => {
  expect(
    colored(
      "const view = <Select /* note > */ <Option<List<Item>>> value={42} />; export const x = 7;",
      "tsx",
    ),
  ).toMatchObject({
    Select: "tag",
    "/* note > */": "comment",
    Option: "type",
    List: "type",
    Item: "type",
    value: "attribute",
    export: "keyword",
    "7": "number",
  });
});

it("distinguishes regexp after declarations from division after expressions", () => {
  for (const declaration of [
    "function f(arg = function () {}) {}",
    "export default async function () {}",
    "class Model extends mix({}) {}",
  ])
    expect(colored(declaration + " /ok/.test(text);", "js")).toHaveProperty("/ok/", "regexp");

  for (const body of ["function () {}", "class {}", "({ x: 1 })"]) {
    const tokens = colored("const value = " + body + " / a / b;", "js");
    expect(tokens).toMatchObject({ "/": "operator" });
    expect(Object.values(tokens)).not.toContain("regexp");
  }
});

it("keeps division after a postfix non-null assertion or contextual identifier", () => {
  for (const [language, source] of [
    ["ts", "const x = value! / a / b;"],
    ["js", "const of = 24; const x = of / a / b;"],
  ] as const) {
    const tokens = colored(source, language);
    expect(tokens).toMatchObject({ "/": "operator" });
    expect(Object.values(tokens)).not.toContain("regexp");
  }
  expect(colored("const ok = !/a/.test(text);", "ts")).toHaveProperty("/a/", "regexp");
  expect(colored("for (const of of /a/.exec(text)) {}", "js")).toHaveProperty("/a/", "regexp");
});

it("does not treat a line-leading negation as a typed postfix non-null assertion", () => {
  for (const language of ["ts", "tsx"]) {
    for (const trivia of ["\n", "\r\n", "\u2028", "\u2029", " /* note\r\n */ ", " // note\n"]) {
      const source =
        'const face = "🐈"; const value = 24; value' +
        trivia +
        "!/ok/.test(face); const ratio = value /* same line */ ! / 2 / 6;";
      const result = tokenize(registry, registry.forFence(language), source, {
        maxTokens: 200,
        maxEmbeddedDepth: 1,
      });
      if (result.status !== "ok") throw new Error(result.reason);
      const at = source.indexOf("/ok/");
      expect(result.tokens.filter(({ kind }) => kind === "regexp")).toEqual([
        { from: at, to: at + 4, kind: "regexp" },
      ]);
      expect(
        result.tokens.filter(
          ({ from, to, kind }) =>
            from > at && kind === "operator" && source.slice(from, to) === "/",
        ),
      ).toHaveLength(2);
    }
  }
});

it("resumes code after trivia in JSX closing tag delimiters", () => {
  const cases = [
    ["<Select label='a > b' / /* note > */ >", "/* note > */", 1],
    ["<Select / \r\n >", "", 1],
    ["<Select>plain /* not a comment */</ /* note > 🐈 */ Select>", "/* note > 🐈 */", 2],
    ["<Select></ // name >\u2028Select>", "// name >", 2],
  ] as const;
  for (const language of ["jsx", "tsx"]) {
    for (const [element, comment, tags] of cases) {
      const source =
        "const view = " + element + ";\r\nexport const after = 42; const ratio = 36 / 6 / 2;";
      const result = tokenize(registry, registry.forFence(language), source, {
        maxTokens: 200,
        maxEmbeddedDepth: 1,
      });
      if (result.status !== "ok") throw new Error(result.reason);
      if (comment) {
        const from = source.indexOf(comment);
        expect(result.tokens).toContainEqual({ from, to: from + comment.length, kind: "comment" });
      }
      for (const [lexeme, kind] of [
        ["export", "keyword"],
        ["42", "number"],
      ] as const) {
        const from = source.indexOf(lexeme);
        expect(result.tokens).toContainEqual({ from, to: from + lexeme.length, kind });
      }
      expect(result.tokens.filter(({ kind }) => kind === "tag")).toHaveLength(tags);
      expect(result.tokens.filter(({ kind }) => kind === "comment")).toHaveLength(
        Number(!!comment),
      );
      expect(
        result.tokens.filter(
          ({ from, to, kind }) => kind === "operator" && source.slice(from, to) === "/",
        ),
      ).toHaveLength(2);
    }
  }
});

it("ends TSX line comments inside tag type arguments at all JS line terminators", () => {
  for (const end of ["\r\n", "\u2028", "\u2029"]) {
    const source =
      "const view = <Select <Option // note >" +
      end +
      "> flag={true} />;\r\nexport const after = 42;";
    const result = tokenize(registry, registry.forFence("tsx"), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    for (const [lexeme, kind] of [
      ["Option", "type"],
      ["// note >", "comment"],
      ["flag", "attribute"],
      ["export", "keyword"],
      ["42", "number"],
    ] as const) {
      const from = source.indexOf(lexeme);
      expect(result.tokens).toContainEqual({ from, to: from + lexeme.length, kind });
    }
  }
});

it("uses JSX opening-name trivia without mistaking a TSX generic or comparison for a tag", () => {
  const source =
    "const view = </* first > 🐈 */ Select/>\r\n" +
    "const other = < /* second > */ Select>text</Select>;\r\n" +
    "const fragment = < /* fragment > */ >plain</>;\r\n" +
    "const ratio = 6 < /* comparison */ 7 ? 42 : 0;";
  for (const language of ["jsx", "tsx"]) {
    const result = tokenize(registry, registry.forFence(language), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    expect(
      result.tokens
        .filter(({ kind }) => kind === "tag")
        .map(({ from, to }) => source.slice(from, to)),
    ).toEqual(["Select", "Select", "Select"]);
    for (const comment of [
      "/* first > 🐈 */",
      "/* second > */",
      "/* fragment > */",
      "/* comparison */",
    ]) {
      const from = source.indexOf(comment);
      expect(result.tokens).toContainEqual({ from, to: from + comment.length, kind: "comment" });
    }
    const compare = source.indexOf("< /* comparison");
    expect(result.tokens).toContainEqual({ from: compare, to: compare + 1, kind: "operator" });
    const after = source.indexOf("42");
    expect(result.tokens).toContainEqual({ from: after, to: after + 2, kind: "number" });
  }

  expect(
    colored(
      "const id = < /* first */ T /* next */ ,>(value: T) => value; export const result = 42;",
      "tsx",
    ),
  ).toMatchObject({
    "/* first */": "comment",
    "/* next */": "comment",
    "<": "operator",
    export: "keyword",
    "42": "number",
  });
});

it("keeps regex boundaries across escapes, character classes and physical lines", () => {
  for (const newline of ["\n", "\r", "\r\n", "\u2028", "\u2029"]) {
    const source =
      "const labels = [/a/i, /[/]/]; const unfinished = /now" +
      "\\" +
      newline +
      "const next = /later/; const ratio = 6 / 2;";
    const result = tokenize(registry, registry.forFence("js"), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    expect(
      result.tokens
        .filter(({ kind }) => kind === "regexp")
        .map(({ from, to }) => source.slice(from, to)),
    ).toEqual(["/a/i", "/[/]/", "/later/"]);
  }
});

it("starts an expression after spread, but keeps a member dot and division distinct", () => {
  for (const id of ["js", "ts", "jsx", "tsx"]) {
    const spans = colored(
      "const hits = [.../雲/u.exec(text)]; const ratio = size / step / rows;",
      id,
    );
    expect(spans).toMatchObject({
      "...": "operator",
      "/雲/u": "regexp",
      exec: "property",
      "/": "operator",
    });
  }
  for (const id of ["jsx", "tsx"]) {
    expect(colored("const row = {...<Shelf/>}; const n = store.items;", id)).toMatchObject({
      Shelf: "tag",
      items: "property",
    });
  }
});

it("does not take a conditional's leading decimal point as an optional chain", () => {
  for (const id of ["js", "ts", "jsx", "tsx"]) {
    expect(colored("const rate = ok?.35:0; const width = item?.width;", id)).toMatchObject({
      "?": "operator",
      ".35": "number",
      "?.": "operator",
      width: "property",
    });
  }
});

it("distinguishes prefix updates of a regexp property from postfix division", () => {
  for (const id of ["js", "ts", "jsx", "tsx"]) {
    expect(colored("const next = ++/雲/u.lastIndex; old++ / factor;", id)).toMatchObject({
      "/雲/u": "regexp",
      lastIndex: "property",
      "/": "operator",
    });
    expect(colored("let count = 2\r\ncount\r\n--/空/u.lastIndex;", id)).toHaveProperty(
      "/空/u",
      "regexp",
    );
  }
});

it("starts a new regexp statement after a break or labeled continue with a newline", () => {
  const source =
    "while (open) { break\r\n/雨/u.test(raw); }\r\n" +
    "wait: while (open) { continue wait /* done\r\n */ /雪/u.test(raw); }\r\n" +
    "const ratio = item.break / scale;";
  for (const id of ["js", "ts", "jsx", "tsx"]) {
    expect(colored(source, id)).toMatchObject({
      "/雨/u": "regexp",
      "/雪/u": "regexp",
      break: "property",
      "/": "operator",
    });
  }
});

it.each(["js", "ts", "jsx", "tsx"])(
  "starts a regexp after a labeled statement block, but keeps object division in %s",
  (language) => {
    const source = [
      "outer: inner /* between the label and colon */ : { break outer; }",
      "/after/.test('after');",
      "async : { /* contextual identifier as a label */ }; /next/.test('next');",
      "inline: { checkpoint() } /same/.test('same');",
      "const value = { ratio: {} } / 2 / divisor;",
      "const other = condition ? 1 : { nested: {} } / 3 / divisor;",
      "const y = condition ? x : {}; y / 2;",
      "const viaArrow = { hook: () => { return 1; } } / 4 / scale;",
      "const viaFunction = { hook: function () { return 1; } } / 5 / scale;",
    ].join("\r\n");
    const result = tokenize(registry, registry.forFence(language), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    const of = (kind: string) =>
      result.tokens
        .filter((token) => token.kind === kind)
        .map(({ from, to }) => source.slice(from, to));
    expect(of("regexp")).toEqual(["/after/", "/next/", "/same/"]);
    expect(of("operator").filter((piece) => piece === "/")).toEqual(Array(9).fill("/"));
  },
);

it.each(["jsx", "tsx"])(
  "starts a regexp after a labeled statement block in either JSX branch without changing tags in %s",
  (language) => {
    const source = [
      "function View(ready) {",
      "  if (ready) {",
      "    chosen: { mark(); } /whenReady/.test(topic);",
      "    return <Ready tip={flag ? <Up /> : <Down />} />;",
      "  } else {",
      "    wait: {} /otherwise/.test(topic);",
      "    return <Waiting />;",
      "  }",
      "}",
    ].join("\n");
    const result = tokenize(registry, registry.forFence(language), source, {
      maxTokens: 200,
      maxEmbeddedDepth: 1,
    });
    if (result.status !== "ok") throw new Error(result.reason);
    const of = (kind: string) =>
      result.tokens
        .filter((token) => token.kind === kind)
        .map(({ from, to }) => source.slice(from, to));
    expect(of("regexp")).toEqual(["/whenReady/", "/otherwise/"]);
    expect(of("tag")).toEqual(["Ready", "Up", "Down", "Waiting"]);
  },
);
