import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens, type TokenKind } from "../src/index.ts";
import { yaml } from "../src/languages/index.ts";

const registry = createRegistry([yaml]);
const options = { maxTokens: 500, maxEmbeddedDepth: 1 };

function spans(source: string, kind: TokenKind) {
  const result = tokenize(registry, yaml, source, options);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens
    .filter((token) => token.kind === kind)
    .map((token) => source.slice(token.from, token.to));
}

it("registers YAML and YML files and fences with the same scanner", () => {
  expect(registry.forFilename("deploy.YML")).toBe(yaml);
  expect(registry.forFilename("settings.yaml")).toBe(yaml);
  expect(registry.forFence("YAML linenums")).toBe(yaml);
  expect(registry.forFence("yml")).toBe(yaml);
});

// Cases are original; YAML 1.2.2 §§ 6–8 and the YAML Test Suite inform which
// presentation boundaries to cover, not the spelling of the fixtures.
it("distinguishes block keys, sequence indicators, URLs, and separated comments", () => {
  const source = [
    "準備:",
    "  - 名前: job#2",
    "    '状況': \"入稿#済み\" # 追記",
    "    website: https://example.test/a#section",
    "    savings: -12",
    "? explicit key",
    ": published",
  ].join("\r\n");
  expect(spans(source, "property")).toEqual([
    "準備",
    "名前",
    "'状況'",
    "website",
    "savings",
    "explicit key",
  ]);
  expect(spans(source, "punctuation")).toEqual([":", "-", ":", ":", ":", ":", "?", ":"]);
  expect(spans(source, "string")).toEqual([
    "job#2",
    '"入稿#済み"',
    "https://example.test/a#section",
    "published",
  ]);
  expect(spans(source, "number")).toEqual(["-12"]);
  expect(spans(source, "comment")).toEqual(["# 追記"]);
});

it("keeps flow mapping, nested flow values, and quoted adjacent colons distinct", () => {
  const source = [
    'data: {"分類":"a:b#c", entries: [true, {task: start, n: 0x2A}, {a:b}]}',
    "more: [name: first,",
    "  {value: ~, 'checked':False},",
    "  https://example.test/check#now]",
  ].join("\n");
  expect(spans(source, "property")).toEqual([
    "data",
    '"分類"',
    "entries",
    "task",
    "n",
    "a:b",
    "more",
    "name",
    "value",
    "'checked'",
  ]);
  expect(spans(source, "literal")).toEqual(["true", "~", "False"]);
  expect(spans(source, "number")).toEqual(["0x2A"]);
  expect(spans(source, "string")).toContain("https://example.test/check#now");
});

it("keeps column-zero lines in an indented root flow collection across documents", () => {
  const source = [
    "  &routes [false,",
    "12, {stage: 'build'}]",
    "...",
    "--- # next profile",
    "  { enabled: true,",
    "count: 3, retry: false }",
    "...",
  ].join("\r\n");
  expect(spans(source, "attribute")).toEqual(["&routes"]);
  expect(spans(source, "property")).toEqual(["stage", "enabled", "count", "retry"]);
  expect(spans(source, "number")).toEqual(["12", "3"]);
  expect(spans(source, "literal")).toEqual(["false", "true", "false"]);
  expect(spans(source, "string")).toEqual(["'build'"]);
  expect(spans(source, "marker")).toEqual(["...", "---", "..."]);
  expect(spans(source, "punctuation")).toContain("}]");
  expect(spans(source, "punctuation")).toContain("}");
});

it.each(["", '"', "'"])(
  "keeps a dedented line in an indented root flow scalar with delimiter %j",
  (quote) => {
    const value = `${quote}deploy 🐈\r\nready${quote}`;
    const source = `  ${value}\r\n...\r\n---\r\nnext: 4`;
    expect(spans(source, "string")).toEqual([value]);
    expect(spans(source, "number")).toEqual(["4"]);
    expect(spans(source, "property")).toEqual(["next"]);
    expect(spans(source, "marker")).toEqual(["...", "---"]);
  },
);

it("measures standalone block scalar content from the root rather than the header line", () => {
  const source = [
    "  |",
    " deploy: active # literal",
    "...",
    "---",
    "  &instructions",
    "  |2-",
    "  build: true # also literal",
    "    keep the extra space",
    "...",
    "---",
    "  >-",
    " deploy finished",
    "...",
    "---",
    "next: true",
  ].join("\n");
  expect(spans(source, "string")).toEqual([
    "deploy: active # literal",
    "build: true # also literal",
    "  keep the extra space",
    "deploy finished",
  ]);
  expect(spans(source, "attribute")).toEqual(["&instructions"]);
  expect(spans(source, "marker")).toEqual([
    "|",
    "...",
    "---",
    "|2-",
    "...",
    "---",
    ">-",
    "...",
    "---",
  ]);
  expect(spans(source, "property")).toEqual(["next"]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "comment")).toEqual([]);
});

it("keeps indented standalone root tags through their values without leaking across documents", () => {
  const source = [
    "  !!str",
    "12",
    "...",
    "---",
    "  !!seq",
    "[false,",
    " true]",
    "...",
    "--- 13",
  ].join("\r\n");
  expect(spans(source, "tag")).toEqual(["!!str", "!!seq"]);
  expect(spans(source, "string")).toEqual(["12"]);
  expect(spans(source, "number")).toEqual(["13"]);
  expect(spans(source, "literal")).toEqual(["false", "true"]);
  expect(spans(source, "marker")).toEqual(["...", "---", "...", "---"]);
});

it("recognizes exact untagged YAML 1.2 core spellings without 1.1 or timestamp coercion", () => {
  const literals = ["null", "Null", "NULL", "~", "true", "True", "TRUE", "false", "False", "FALSE"];
  const numbers = ["001", "-3", "+4", "0o52", "0x2a", ".5", "3.", "-2E+5", "+.INF", ".NaN"];
  const strings = ["yes", "on", "Off", "fAlSe", "0b11", "1_000", "+0x12", "2026-11-28", "2m"];
  const source = "[" + [...literals, ...numbers, ...strings].join(", ") + "]";
  expect(spans(source, "literal")).toEqual(literals);
  expect(spans(source, "number")).toEqual(numbers);
  expect(spans(source, "string")).toEqual(strings);
});

it("preserves quoted escape spellings, multiline CRLF, and Unicode scalar ranges", () => {
  const one = "'it''s\r\n  作業 #中'";
  const two = '"draft\\\r\n  続き\\" 🐈#"';
  const source = "stage: " + one + " # review\r\nnote: " + two + "\r\ncount: 3";
  expect(spans(source, "property")).toEqual(["stage", "note", "count"]);
  expect(spans(source, "string")).toEqual([one, two]);
  expect(spans(source, "comment")).toEqual(["# review"]);
  const result = tokenize(registry, yaml, source, options);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(result.tokens).toContainEqual({
    from: source.indexOf(two),
    to: source.indexOf(two) + two.length,
    kind: "string",
  });
});

it("treats block scalar contents as strings until the real dedent", () => {
  const source = [
    "messages:",
    "  - excerpt: |2- # header only",
    "      - visible: false # still data",
    "      !inert tag",
    "    preview: >+2",
    "      昼の予定",
    "      next item",
    "  - story: |",
    "      first",
    "",
    "      # literal hash",
    "    ready: true",
    "standalone:",
    "  |2",
    "  independently indented",
    "tail: 3",
  ].join("\n");
  expect(spans(source, "marker")).toEqual(["|2-", ">+2", "|", "|2"]);
  expect(spans(source, "property")).toEqual([
    "messages",
    "excerpt",
    "preview",
    "story",
    "ready",
    "standalone",
    "tail",
  ]);
  expect(spans(source, "string")).toEqual([
    "- visible: false # still data",
    "!inert tag",
    "昼の予定",
    "next item",
    "first",
    "# literal hash",
    "independently indented",
  ]);
  expect(spans(source, "comment")).toEqual(["# header only"]);
  expect(spans(source, "literal")).toEqual(["true"]);
});

it.each(["\n", "\r\n", "\r"])(
  "keeps block scalar values after tagged or anchored keys with line break %j",
  (newline) => {
    const source = [
      "profiles:",
      "  &track !!str true: |2-",
      "    first 🐈",
      "    ready: false # content",
      "  alias: *track",
      "steps:",
      "  - !!str 3: >-",
      "      next: true # also content",
      "    count: 7",
      "ready: false",
    ].join(newline);

    expect(spans(source, "property")).toEqual([
      "profiles",
      "true",
      "alias",
      "steps",
      "3",
      "count",
      "ready",
    ]);
    expect(spans(source, "string")).toEqual([
      "first 🐈",
      "ready: false # content",
      "next: true # also content",
    ]);
    expect(spans(source, "tag")).toEqual(["!!str", "!!str"]);
    expect(spans(source, "attribute")).toEqual(["&track", "*track"]);
    expect(spans(source, "marker")).toEqual(["|2-", ">-"]);
    expect(spans(source, "comment")).toEqual([]);
    expect(spans(source, "literal")).toEqual(["false"]);
    expect(spans(source, "number")).toEqual(["7"]);
  },
);

it.each(["\n", "\r\n", "\r"])(
  "keeps folded quoted and plain values after tagged or anchored keys with line break %j",
  (newline) => {
    const quoted = ['"stage 🐈', '    after"'].join(newline);
    const plain = ["initial", "    green candidate"].join(newline);
    const source = [
      "profiles:",
      `  !!str false: ${quoted} # release note`,
      `  &track pending: ${plain}`,
      "  default: true",
    ].join(newline);

    expect(spans(source, "property")).toEqual(["profiles", "false", "pending", "default"]);
    expect(spans(source, "string")).toEqual([quoted, plain]);
    expect(spans(source, "comment")).toEqual(["# release note"]);
    expect(spans(source, "literal")).toEqual(["true"]);
  },
);

it("allows a root block scalar at column zero without consuming the next document marker", () => {
  const source = [
    "|",
    "caption: open # literal",
    "... # end of first document",
    "--- |2",
    "  # explicit indentation is still scalar",
    "...",
    "--- >-",
    "- literal",
    "# no final newline",
  ].join("\r\n");
  expect(spans(source, "marker")).toEqual(["|", "...", "---", "|2", "...", "---", ">-"]);
  expect(spans(source, "string")).toEqual([
    "caption: open # literal",
    "# explicit indentation is still scalar",
    "- literal",
    "# no final newline",
  ]);
  expect(spans(source, "property")).toEqual([]);
  expect(spans(source, "comment")).toEqual(["# end of first document"]);
});

it.each(['"', "'"])(
  "preserves document-looking text after a BOM inside a %s-quoted scalar",
  (quote) => {
    const quoted = `${quote}波🐈\r\n\uFEFF--- note\r\n\uFEFF... footer\r\n末尾${quote}`;
    const source = [
      "\uFEFF%YAML 1.2",
      `--- ${quoted}`,
      "... # done",
      "\uFEFF--- [next, 3]",
      "...",
    ].join("\r\n");
    const result = tokenize(registry, registry.forFilename("notes.YML"), source, options);
    expect(tokenize(registry, registry.forFence("yaml lines"), source, options)).toEqual(result);
    if (result.status !== "ok") throw new Error(result.reason);
    expect(validTokens(source, result.tokens)).toBe(true);
    const from = source.indexOf(quoted);
    expect(result.tokens).toContainEqual({ from, to: from + quoted.length, kind: "string" });
    expect(spans(source, "marker")).toEqual(["---", "...", "---", "..."]);
    const nextDocument = source.lastIndexOf("\uFEFF");
    for (const prefix of [0, nextDocument])
      expect(result.tokens.every(({ from, to }) => prefix < from || prefix >= to)).toBe(true);
    expect(result.tokens).toContainEqual({
      from: nextDocument + 1,
      to: nextDocument + 4,
      kind: "marker",
    });
    let end = 0;
    const rebuilt = result.tokens.map(({ from, to }) => {
      const part = source.slice(end, from) + source.slice(from, to);
      end = to;
      return part;
    });
    expect(rebuilt.join("") + source.slice(end)).toBe(source);
  },
);

it("colors directives, document markers, anchors, aliases and inert tags", () => {
  const source = [
    "\uFEFF%YAML 1.2 # version",
    "%TAG !ex! tag:example.test,2026:",
    "---",
    "items: &list !ex!inventory {a: true}",
    "copy: *list",
    "converted: !!str 12",
    "global: !<tag:example.test,2026:note> false",
    "... # done",
    "---",
    "fresh: ~",
  ].join("\r");
  expect(spans(source, "keyword")).toEqual(["%YAML", "%TAG"]);
  expect(spans(source, "marker")).toEqual(["---", "...", "---"]);
  expect(spans(source, "attribute")).toEqual(["&list", "*list"]);
  expect(spans(source, "tag")).toEqual(["!ex!inventory", "!!str", "!<tag:example.test,2026:note>"]);
  expect(spans(source, "literal")).toEqual(["true", "~"]);
  expect(spans(source, "string")).toEqual(["!ex! tag:example.test,2026:", "12", "false"]);
});

it.each(["\n", "\r\n", "\r"])(
  "keeps reserved directives and their opaque parameters separate from document data with %j",
  (eol) => {
    const source = [
      "\uFEFF%CHECK file: true &ref [1,2] key#part # 注記🐈",
      "%YAML-extra 1.2",
      "%EMPTY # no parameters",
      "---",
      "note: start",
      "  %CHECK more",
      "block: |",
      "  %CHECK # text",
      "...",
      "%YAML 1.2",
      "%TAG !r! tag:example.test,2026:",
      "--- !r!sample 42",
    ].join(eol);
    expect(spans(source, "keyword")).toEqual(["%CHECK", "%YAML-extra", "%EMPTY", "%YAML", "%TAG"]);
    expect(spans(source, "string")).toEqual([
      "file: true &ref [1,2] key#part",
      "1.2",
      `start${eol}  %CHECK more`,
      "%CHECK # text",
      "!r! tag:example.test,2026:",
      "42",
    ]);
    expect(spans(source, "comment")).toEqual(["# 注記🐈", "# no parameters"]);
    expect(spans(source, "property")).toEqual(["note", "block"]);
    expect(spans(source, "number")).toEqual(["1.2"]);
    expect(spans(source, "tag")).toEqual(["!r!sample"]);
  },
);

it("retains standalone tag and anchor context until the value, then resets on the next node", () => {
  const source = [
    "label: !!str",
    "  12",
    "enabled: true",
    "block:",
    "  !record",
    "  |2",
    "  entry: draft # literal",
    "folded:",
    "  &draft",
    "  >2-",
    "  next: true # also literal",
    "bare: !!str",
    "plain: 7",
    "---",
    "!example",
    "--- 2",
  ].join("\n");
  expect(spans(source, "tag")).toEqual(["!!str", "!record", "!!str", "!example"]);
  expect(spans(source, "attribute")).toEqual(["&draft"]);
  expect(spans(source, "string")).toEqual([
    "12",
    "entry: draft # literal",
    "next: true # also literal",
  ]);
  expect(spans(source, "comment")).toEqual([]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "number")).toEqual(["7", "2"]);
});

it.each(["\n", "\r\n", "\r"])(
  "measures the value after an alias key from the key, not its separated colon %j",
  (eol) => {
    const source = [
      "name: &key notes",
      "records:",
      "  - *key  : |2-",
      "      planned: true # literal",
      "    ready: false",
      "*key : >-",
      "  count: 34 # still text",
      "tail: 7",
    ].join(eol);
    expect(spans(source, "attribute")).toEqual(["&key", "*key", "*key"]);
    expect(spans(source, "marker")).toEqual(["|2-", ">-"]);
    expect(spans(source, "property")).toEqual(["name", "records", "ready", "tail"]);
    expect(spans(source, "string")).toEqual([
      "notes",
      "planned: true # literal",
      "count: 34 # still text",
    ]);
    expect(spans(source, "comment")).toEqual([]);
    expect(spans(source, "literal")).toEqual(["false"]);
    expect(spans(source, "number")).toEqual(["7"]);
  },
);

it("keeps a block value and its siblings distinct after a collection used as a key", () => {
  const source = [
    "record:",
    "  &region [area, [east, west]]: |2-",
    "    setting: true # literal",
    "  first: false",
    "list:",
    "  - {family: groups} :",
    "      |2-",
    "      field: 41 # text",
    "    second: 7",
    "last: true",
  ].join("\r\n");
  expect(spans(source, "property")).toEqual([
    "record",
    "first",
    "list",
    "family",
    "second",
    "last",
  ]);
  expect(spans(source, "attribute")).toEqual(["&region"]);
  expect(spans(source, "marker")).toEqual(["|2-", "|2-"]);
  expect(spans(source, "string")).toEqual([
    "area",
    "east",
    "west",
    "setting: true # literal",
    "groups",
    "field: 41 # text",
  ]);
  expect(spans(source, "comment")).toEqual([]);
  expect(spans(source, "literal")).toEqual(["false", "true"]);
  expect(spans(source, "number")).toEqual(["7"]);
});

it("recognizes clear adjacent plain-scalar continuations without swallowing properties", () => {
  const source = [
    "root: true",
    "  continuation 🐈",
    "  24",
    "list:",
    "  - 4",
    "    days remaining",
    "  - 3",
    "next: false",
    "  candidate: 5",
  ].join("\r\n");
  expect(spans(source, "string")).toEqual([
    "true\r\n  continuation 🐈\r\n  24",
    "4\r\n    days remaining",
  ]);
  expect(spans(source, "literal")).toEqual(["false"]);
  expect(spans(source, "number")).toEqual(["3", "5"]);
  expect(spans(source, "property")).toEqual(["root", "list", "next", "candidate"]);
});

it("recovers at dedents and document markers while editing malformed input", () => {
  const source = [
    'broken: "not closed',
    "  still # string",
    "ready: 5",
    "flow: [not closed,",
    "next: |0",
    "---",
    "valid: true",
  ].join("\n");
  expect(spans(source, "string")).toContain('"not closed\n  still # string');
  expect(spans(source, "comment")).toEqual([]);
  expect(spans(source, "property")).toEqual(["broken", "ready", "flow", "next", "valid"]);
  expect(spans(source, "number")).toEqual(["5"]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "marker")).toEqual(["---"]);
  expect(tokenize(registry, yaml, source, { ...options, maxTokens: 3 })).toEqual({
    status: "plain",
    reason: "limit",
  });
});

it("folds empty lines into clearly continued plain scalars without swallowing siblings", () => {
  const source = [
    "label: false",
    "",
    "  published 🐈",
    "list:",
    "  - 5",
    "   ",
    "",
    "    days",
    "  - 9",
    "",
    "ready: true",
    "",
    "# comment ends the value",
    "next: 4",
  ].join("\r\n");
  expect(spans(source, "string")).toEqual([
    "false\r\n\r\n  published 🐈",
    "5\r\n   \r\n\r\n    days",
  ]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "number")).toEqual(["9", "4"]);
  expect(spans(source, "property")).toEqual(["label", "list", "ready", "next"]);
  expect(spans(source, "comment")).toEqual(["# comment ends the value"]);
});

it("keeps a continued plain scalar together before a separated end-of-line comment", () => {
  const source = [
    "status: false",
    "",
    "  alarm#1 🐈   # memo: not a property",
    "next: 2",
    "  # a comment-only line does not turn the number into a string",
    "last: true",
  ].join("\r\n");
  expect(spans(source, "string")).toEqual(["false\r\n\r\n  alarm#1 🐈"]);
  expect(spans(source, "comment")).toEqual([
    "# memo: not a property",
    "# a comment-only line does not turn the number into a string",
  ]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "number")).toEqual(["2"]);
  expect(spans(source, "property")).toEqual(["status", "next", "last"]);
});

it("separates folded flow scalars from the next delimiter or comment, not at the line break", () => {
  const source = [
    "items: [false",
    "  alarm, 1",
    "  unit#1 # retained",
    "  , 2",
    "  , {nested: [null",
    "    value]}]",
    "ready: true",
  ].join("\r\n");
  expect(spans(source, "string")).toEqual([
    "false\r\n  alarm",
    "1\r\n  unit#1",
    "null\r\n    value",
  ]);
  expect(spans(source, "number")).toEqual(["2"]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "comment")).toEqual(["# retained"]);
  expect(spans(source, "property")).toEqual(["items", "nested", "ready"]);
  expect(spans(source, "punctuation")).toEqual([
    ":",
    "[",
    ",",
    ",",
    ",",
    "{",
    ":",
    "[",
    "]}]",
    ":",
  ]);
});

it("does not restart a plain scalar just because a folded line starts with an indicator", () => {
  const source = [
    "first: false",
    "  @night # an actual comment",
    "second: 7",
    '  "days" [review]',
    "third: [null",
    "  &marker, ~",
    "  , true]",
    "standalone: &real 1",
  ].join("\r\n");
  expect(spans(source, "string")).toEqual([
    "false\r\n  @night",
    '7\r\n  "days" [review]',
    "null\r\n  &marker",
  ]);
  expect(spans(source, "attribute")).toEqual(["&real"]);
  expect(spans(source, "literal")).toEqual(["~", "true"]);
  expect(spans(source, "number")).toEqual(["1"]);
  expect(spans(source, "comment")).toEqual(["# an actual comment"]);
  expect(spans(source, "property")).toEqual(["first", "second", "third", "standalone"]);
});

it("keeps the complete explicit scalar key across block and flow line boundaries", () => {
  const source = [
    "? seasonal",
    "  fulfillment",
    ": active",
    "next: 6",
    "---",
    "?",
    "  &heading !!str",
    "  5",
    "  days",
    ": repeated",
    "watch: false",
    "---",
    "{ ? sunlight",
    "    relief: blue, backup: green }",
  ].join("\r\n");
  expect(spans(source, "property")).toEqual([
    "seasonal\r\n  fulfillment",
    "next",
    "5\r\n  days",
    "watch",
    "sunlight\r\n    relief",
    "backup",
  ]);
  expect(spans(source, "string")).toEqual(["active", "repeated", "blue", "green"]);
  expect(spans(source, "literal")).toEqual(["false"]);
  expect(spans(source, "number")).toEqual(["6"]);
  expect(spans(source, "attribute")).toEqual(["&heading"]);
  expect(spans(source, "tag")).toEqual(["!!str"]);
});

it("colors flow mapping entries with an omitted value as keys without changing arrays", () => {
  const source = [
    "groups: !!set {draft, true, 4}",
    "record: {'display name', active: false, values: [{value: 3, counter}, 42, true]}",
    "complex: {[a, b]: false, 'extra':true, nested: {alpha, beta}, final:3}",
  ].join("\r\n");
  expect(spans(source, "property")).toEqual([
    "groups",
    "draft",
    "true",
    "4",
    "record",
    "'display name'",
    "active",
    "values",
    "value",
    "counter",
    "complex",
    "'extra'",
    "nested",
    "alpha",
    "beta",
    "final:3",
  ]);
  expect(spans(source, "string")).toEqual(["a", "b"]);
  expect(spans(source, "literal")).toEqual(["false", "true", "false", "true"]);
  expect(spans(source, "number")).toEqual(["3", "42"]);
});

it("keeps tabs and extra spaces inside block scalars without hiding later keys", () => {
  for (const header of ["|", ">2-"]) {
    const source = [
      `body: ${header}`,
      "",
      "  \t",
      "    detail",
      "      ",
      " ",
      "  answer: 7",
      "  # note",
      "ready: true",
    ].join("\r\n");
    expect(spans(source, "string")).toEqual(["\t", "  detail", "    ", "answer: 7", "# note"]);
    expect(spans(source, "property")).toEqual(["body", "ready"]);
    expect(spans(source, "comment")).toEqual([]);
    expect(spans(source, "number")).toEqual([]);
    expect(spans(source, "literal")).toEqual(["true"]);
  }
});

it("keeps a decorated explicit key whole before its separate nested flow value", () => {
  const key = '"項目🐈\r\n      [false, 1979-05-27]\r\n      尾𐐨"';
  const source = [
    "plans:",
    "  ? !!str &name " + key,
    '  : {"時刻":"1979-05-27", count: 3, flag: true, original: *name}',
  ].join("\r\n");
  expect(spans(source, "property")).toEqual(["plans", key, '"時刻"', "count", "flag", "original"]);
  expect(spans(source, "tag")).toEqual(["!!str"]);
  expect(spans(source, "attribute")).toEqual(["&name", "*name"]);
  expect(spans(source, "number")).toEqual(["3"]);
  expect(spans(source, "literal")).toEqual(["true"]);
  expect(spans(source, "string")).toEqual(['"1979-05-27"']);
});
