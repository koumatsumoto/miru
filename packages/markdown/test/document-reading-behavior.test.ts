import { describe, expect, it } from "vite-plus/test";
import {
  MarkdownLimitError,
  originalCodeText,
  originalCodeWithMap,
  originalRanges,
  parseMarkdown,
  type Dialect,
} from "../src/index.ts";

const dialects = ["commonmark", "gfm"] as const satisfies readonly Dialect[];

describe("dialect selection and block structure", () => {
  it.each([
    ["commonmark", "text"],
    ["gfm", "delete"],
  ] as const)("interprets two tildes according to the selected %s dialect", (dialect, kind) => {
    const doc = parseMarkdown("~~差替前~~", { dialect });
    expect(doc).toMatchObject({
      kind: "document",
      children: [{ kind: "paragraph", children: [{ kind }] }],
    });
  });

  it.each([
    ["ATX headings", "## 記録", { kind: "heading", form: "atx", level: 2 }],
    ["Setext headings", "記録\n---", { kind: "heading", form: "setext", level: 2 }],
    ["thematic breaks", "---", { kind: "thematicBreak" }],
    [
      "ordered lists inside quotes",
      "> 2. 作業",
      { kind: "blockQuote", children: [{ kind: "list", ordered: true, start: 2 }] },
    ],
    ["indented code", "    const n = 4", { kind: "codeBlock", form: "indented", info: "" }],
  ] as const)("recognizes %s in both dialects", (_name, source, block) => {
    for (const dialect of dialects)
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([block]);
  });

  it.each(dialects)("%s keeps separate list sections tight around a thematic break", (dialect) => {
    for (const marker of ["-", "*"]) {
      const first = marker + " 明細🐈\r\n\r\n";
      const divider = [marker, marker, marker].join(" ") + "\r\n";
      const source = first + divider + marker + " 続き";
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "list", tight: true },
        { kind: "thematicBreak", range: { from: first.length, to: first.length + divider.length } },
        { kind: "list", tight: true },
      ]);
      const adjacentItems = first + marker + " 続き";
      expect(parseMarkdown(adjacentItems, { dialect }).children).toMatchObject([
        { kind: "list", tight: false },
      ]);
    }
  });

  it.each(dialects)(
    "%s shows a putative underline as prose when only link definitions precede it",
    (dialect) => {
      const definition = "[手順]: docs/setup.md\r\n";
      for (const marker of ["-", "---", "="]) {
        const source = definition + marker + "\r\n次に [手順]。";
        expect(parseMarkdown(source, { dialect }).children).toMatchObject([
          { kind: "definition", label: "手順", destination: "docs/setup.md" },
          {
            kind: "paragraph",
            range: { from: definition.length, to: source.length },
            children: [
              { kind: "text", value: marker },
              { kind: "softBreak" },
              { kind: "text", value: "次に " },
              { kind: "link", destination: "docs/setup.md" },
              { kind: "text", value: "。" },
            ],
          },
        ]);
      }
      expect(
        parseMarkdown(definition + "見出し [手順]\r\n---", { dialect }).children,
      ).toMatchObject([{ kind: "definition" }, { kind: "heading", level: 2, form: "setext" }]);
      expect(parseMarkdown(definition + "\r\n---", { dialect }).children).toMatchObject([
        { kind: "definition" },
        { kind: "thematicBreak" },
      ]);
    },
  );

  it("lets an unmarked quote line continue prose without starting or extending a list", () => {
    for (const dialect of dialects) {
      for (const first of ["> - first", "> 8. first", "> > - first"]) {
        const source = [first, "7. second", "", "out"].join("\r\n");
        const next = source.indexOf("7. second");
        expect(parseMarkdown(source, { dialect }).children).toMatchObject([
          { kind: "blockQuote", range: { from: 0, to: next } },
          { kind: "list", ordered: true, start: 7, range: { from: next } },
          { kind: "paragraph" },
        ]);
      }

      const explicit = "> - first\r\n> 7. second\r\n\r\nout";
      expect(parseMarkdown(explicit, { dialect }).children).toMatchObject([
        { kind: "blockQuote", children: [{ kind: "list" }, { kind: "list", start: 7 }] },
        { kind: "paragraph" },
      ]);

      for (const marked of [false, true]) {
        const source = "> - first\n" + (marked ? "> " : "") + "\t* second\n\nout";
        const [quote] = parseMarkdown(source, { dialect }).children;
        expect(quote).toMatchObject({
          kind: "blockQuote",
          children: [
            {
              kind: "list",
              children: [
                {
                  children: marked
                    ? [{ kind: "paragraph" }, { kind: "list" }]
                    : [
                        {
                          kind: "paragraph",
                          children: [
                            { kind: "text", value: "first" },
                            { kind: "softBreak" },
                            { kind: "text", value: "* second" },
                          ],
                        },
                      ],
                },
              ],
            },
          ],
        });
      }
    }
  });

  it.each(dialects)("%s closes only the unmarked quote before a following list", (dialect) => {
    const quote = "> 注意🐈\r\n";
    for (const [tail, ordered, start] of [
      ["2. Read\r\n3. Review", true, 2],
      ["   0) Read", true, 0],
      ["2.", true, 2],
      ["-", false, 1],
    ] as const) {
      expect(parseMarkdown(quote + tail, { dialect }).children).toMatchObject([
        { kind: "blockQuote", range: { from: 0, to: quote.length } },
        { kind: "list", ordered, start, range: { from: quote.length } },
      ]);
    }
    expect(parseMarkdown("> > Note\n> 2. Next", { dialect }).children).toMatchObject([
      { kind: "blockQuote", children: [{ kind: "blockQuote" }, { kind: "list", start: 2 }] },
    ]);
    expect(parseMarkdown("- > Note\n  2. Next", { dialect }).children).toMatchObject([
      {
        kind: "list",
        children: [{ children: [{ kind: "blockQuote" }, { kind: "list", start: 2 }] }],
      },
    ]);
  });

  it.each(dialects)("%s keeps genuine numbered-looking paragraph continuations", (dialect) => {
    for (const [continuation, text] of [
      ["> 2. inside", "2. inside"],
      ["    2. indented", "2. indented"],
      ["2.not a marker", "2.not a marker"],
    ]) {
      expect(parseMarkdown("> Note\n" + continuation, { dialect }).children).toMatchObject([
        {
          kind: "blockQuote",
          children: [
            {
              kind: "paragraph",
              children: [{ value: "Note" }, { kind: "softBreak" }, { kind: "text", value: text }],
            },
          ],
        },
      ]);
    }
  });
});

describe("list spacing around reference definitions", () => {
  it.each(dialects)(
    "%s keeps a list tight after a leading reference definition and blank line",
    (dialect) => {
      const source = "- [guide]: guide.md\r\n\r\n  Read [guide].\r\n- Next step.\r\n";
      const [list] = parseMarkdown(source, { dialect }).children;
      if (list?.kind !== "list") throw new Error("expected a list");
      expect(list.tight).toBe(true);
      const first = list.children[0];
      expect(first?.children).toMatchObject([
        { kind: "definition", label: "guide", destination: "guide.md" },
        {
          kind: "paragraph",
          children: [
            { kind: "text", value: "Read " },
            { kind: "link", destination: "guide.md", children: [{ kind: "text", value: "guide" }] },
            { kind: "text", value: "." },
          ],
        },
      ]);
      const definition = first?.children[0];
      expect(source.slice(definition?.range.from, definition?.range.to)).toBe(
        "[guide]: guide.md\r\n",
      );
    },
  );

  it.each(dialects)(
    "%s ignores blank lines between leading definitions in an otherwise empty item",
    (dialect) => {
      const source = "- [guide]: guide.md\n\n  [notes]: notes.md\n- Read [guide] and [notes].\n";
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        {
          kind: "list",
          tight: true,
          children: [
            { children: [{ kind: "definition" }, { kind: "definition" }] },
            { children: [{ kind: "paragraph" }] },
          ],
        },
      ]);
    },
  );

  it.each(dialects)("%s keeps a list loose for blank lines after visible content", (dialect) => {
    for (const source of [
      "- Read [guide].\n\n  [guide]: guide.md\n- Next step.\n",
      "- [guide]: guide.md\n\n  Read [guide].\n\n  Then open it.\n- Next step.\n",
      "- [guide]: guide.md\n\n  Read [guide].\n\n- Next step.\n",
    ]) {
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "list", tight: false },
      ]);
    }
  });
});

describe("reference definitions at container boundaries", () => {
  const guide = { kind: "definition", label: "guide", destination: "guide.md" };
  const notes = { kind: "definition", label: "notes", destination: "notes.md" };
  const body = "Open [guide] and [notes].";

  it.each(dialects)("%s keeps an indented, unmarked definition-shaped line visible", (dialect) => {
    const paragraph = {
      kind: "paragraph",
      children: [
        { kind: "text", value: "[notes]: notes.md" },
        { kind: "softBreak" },
        { kind: "text", value: "Open " },
        { kind: "link", destination: "guide.md" },
        { kind: "text", value: " and [notes]." },
      ],
    };
    for (const indent of ["  ", "    ", "\t"]) {
      const source = `> [guide]: guide.md\r\n${indent}[notes]: notes.md\r\n${body}`;
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "blockQuote", children: [guide, paragraph] },
      ]);
    }
    const inner = { kind: "blockQuote", children: [guide, paragraph] };
    const inQuote = `> > [guide]: guide.md\n>   [notes]: notes.md\n> ${body}`;
    const inList = `- > [guide]: guide.md\n    [notes]: notes.md\n  ${body}`;
    expect(parseMarkdown(inQuote, { dialect }).children).toMatchObject([
      { kind: "blockQuote", children: [inner] },
    ]);
    expect(parseMarkdown(inList, { dialect }).children).toMatchObject([
      { kind: "list", children: [{ children: [inner] }] },
    ]);
  });

  it.each(dialects)("%s keeps fully marked and unindented lazy definitions", (dialect) => {
    for (const second of ["[notes]: notes.md", ">   [notes]: notes.md"]) {
      const source = `> [guide]: guide.md\n${second}\n${body}`;
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        {
          kind: "blockQuote",
          children: [
            guide,
            notes,
            {
              kind: "paragraph",
              children: [
                { kind: "text", value: "Open " },
                { kind: "link", destination: "guide.md" },
                { kind: "text", value: " and " },
                { kind: "link", destination: "notes.md" },
                { kind: "text", value: "." },
              ],
            },
          ],
        },
      ]);
    }

    const multiline = '> [guide]:\n  guide.md\n  "A title"\nOpen [guide].';
    expect(parseMarkdown(multiline, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          { ...guide, title: "A title" },
          {
            kind: "paragraph",
            children: [
              { kind: "text", value: "Open " },
              { kind: "link", destination: "guide.md", title: "A title" },
              { kind: "text", value: "." },
            ],
          },
        ],
      },
    ]);
  });
});

describe("HTML block boundaries", () => {
  it.each([
    ["commonmark", "search", "source"],
    ["gfm", "source", "search"],
  ] as const)("%s lets only its block tag interrupt a paragraph", (dialect, block, inline) => {
    for (const slash of ["", "/"]) {
      const line = (name: string) => `before\n<${slash}${name.toUpperCase()}>\n*after*`;
      expect(parseMarkdown(line(block), { dialect }).children.map((node) => node.kind)).toEqual([
        "paragraph",
        "rawHtml",
      ]);
      expect(parseMarkdown(line(inline), { dialect }).children.map((node) => node.kind)).toEqual([
        "paragraph",
      ]);
    }
  });

  it("ends a raw HTML block on a terminator from its own dialect", () => {
    const source = "<PRE>\r\n</TEXTAREA>\r\n# One\r\n";
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "rawHtml", range: { from: 0, to: source.indexOf("# One") } },
      { kind: "heading", children: [{ value: "One" }] },
    ]);
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      { kind: "rawHtml", range: { from: 0, to: source.length } },
    ]);
  });

  it.each(dialects)("%s keeps a self-closing pre tag inline", (dialect) => {
    expect(parseMarkdown("<pre/>\n# next", { dialect }).children.map((node) => node.kind)).toEqual([
      "paragraph",
      "heading",
    ]);
  });

  it.each(dialects)(
    "%s resumes the parent paragraph after ending a nested HTML block",
    (dialect) => {
      for (const opener of ["<div>", "<pre>"]) {
        const inside = `> > ${opener}\r\n> > quoted\r\n`;
        const outside = "> 親の段落🐈\r\n";
        const continuation = "続き\r\n";
        const source = inside + outside + continuation;
        expect(parseMarkdown(source, { dialect }).children).toMatchObject([
          {
            kind: "blockQuote",
            range: { from: 0, to: source.length },
            children: [
              { kind: "blockQuote", children: [{ kind: "rawHtml", value: opener + "\nquoted\n" }] },
              {
                kind: "paragraph",
                range: { from: inside.length + 2, to: source.length },
                children: [
                  { kind: "text", value: "親の段落🐈" },
                  { kind: "softBreak" },
                  { kind: "text", value: "続き" },
                ],
              },
            ],
          },
        ]);
      }
    },
  );

  it.each(dialects)("%s ends a nested HTML block at a blank line in its owner quote", (dialect) => {
    const source = "> > <div>\r\n> > quoted\r\n> >\r\n> > Read this\r\ncontinuation";
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        range: { from: 0, to: source.length },
        children: [
          {
            kind: "blockQuote",
            children: [
              { kind: "rawHtml", value: "<div>\nquoted\n" },
              {
                kind: "paragraph",
                children: [
                  { kind: "text", value: "Read this" },
                  { kind: "softBreak" },
                  { kind: "text", value: "continuation" },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("keeps GFM tag whitespace in the source of a block that interrupts a paragraph", () => {
    const tag = "<SECTION\fclass=outline>";
    const source = "before\r\n" + tag + "\r\n*raw*";
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      { kind: "paragraph" },
      { kind: "rawHtml", value: tag + "\n*raw*" },
    ]);
    expect(
      parseMarkdown(source, { dialect: "commonmark" }).children.map((node) => node.kind),
    ).toEqual(["paragraph"]);
  });
});

describe("mixed quote and list boundaries", () => {
  const prose = (first: string) => ({
    kind: "paragraph",
    children: [
      { kind: "text", value: first },
      { kind: "softBreak" },
      { kind: "text", value: "続き" },
    ],
  });

  it.each(dialects)(
    "%s ends list-owned HTML at deindent and keeps the parent continuation",
    (dialect) => {
      const raw = { kind: "rawHtml", value: "<div>\n注記\n" };
      for (const [prefix, prior] of [
        ["> - <div>\r\n", []],
        ["> - 項目\r\n>   <div>\r\n", [{ kind: "paragraph" }]],
      ] as const) {
        const before = prefix + ">   注記\r\n";
        const source = before + "> 引用の段落\r\n続き\r\n";
        expect(parseMarkdown(source, { dialect }).children).toMatchObject([
          {
            kind: "blockQuote",
            range: { from: 0, to: source.length },
            children: [
              {
                kind: "list",
                range: { to: before.length },
                children: [{ children: [...prior, raw] }],
              },
              { ...prose("引用の段落"), range: { from: before.length + 2, to: source.length } },
            ],
          },
        ]);
      }
    },
  );

  it.each(dialects)(
    "%s closes a nested raw quote without leaving the enclosing list item",
    (dialect) => {
      const source = "> 12. > <pre>\n>     > 注記\n>     項目の段落\n続き";
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        {
          kind: "blockQuote",
          children: [
            {
              kind: "list",
              start: 12,
              children: [
                {
                  children: [
                    { kind: "blockQuote", children: [{ kind: "rawHtml", value: "<pre>\n注記\n" }] },
                    prose("項目の段落"),
                  ],
                },
              ],
            },
          ],
        },
      ]);
    },
  );

  it.each(dialects)("%s gives a sibling list item its own paragraph", (dialect) => {
    const source = "> - <div>\n>   注記\n> - 次の項目\n続き";
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          {
            kind: "list",
            children: [
              { children: [{ kind: "rawHtml", value: "<div>\n注記\n" }] },
              { children: [prose("次の項目")] },
            ],
          },
        ],
      },
    ]);
  });

  it.each(dialects)(
    "%s allows unindented blank item lines without changing HTML closing rules",
    (dialect) => {
      for (const [raw, value] of [
        ["> - <div>\n>   注記\n>   >\n>\n", "<div>\n注記\n>\n"],
        ["> - <pre>\n>   注記\n>\n>   別行\n>   </pre>\n", "<pre>\n注記\n\n別行\n</pre>\n"],
      ]) {
        const source = raw + ">   項目の段落\n続き";
        expect(parseMarkdown(source, { dialect }).children).toMatchObject([
          {
            kind: "blockQuote",
            children: [
              {
                kind: "list",
                children: [{ children: [{ kind: "rawHtml", value }, prose("項目の段落")] }],
              },
            ],
          },
        ]);
      }
    },
  );

  it.each(dialects)(
    "%s closes a fenced block only in the same quote and list indentation",
    (dialect) => {
      const source = "> - > ~~~\n>   > 注記\n>   > > ~~~\n>   > ~~~\n>   > 引用の段落\n続き";
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        {
          kind: "blockQuote",
          children: [
            {
              kind: "list",
              children: [
                {
                  children: [
                    {
                      kind: "blockQuote",
                      children: [
                        { kind: "codeBlock", value: "注記\n> ~~~\n" },
                        prose("引用の段落"),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]);
    },
  );

  it.each(dialects)("%s does not let unmarked prose continue a raw block", (dialect) => {
    const source = "> - <pre>\r\n>   注記\r\n引用の外";
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          {
            kind: "list",
            children: [{ children: [{ kind: "rawHtml", value: "<pre>\n注記\n" }] }],
          },
        ],
      },
      { kind: "paragraph", children: [{ kind: "text", value: "引用の外" }] },
    ]);
  });

  it.each(dialects)("%s ends an empty list item before the next blank", (dialect) => {
    const source = "> -\r\n>\r\n>   <pre>\r\n>   注記\r\n> 本文\r\n引用の外";
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          { kind: "list", children: [{ kind: "listItem", children: [] }] },
          { kind: "rawHtml", value: "  <pre>\n  注記\n本文\n" },
        ],
      },
      { kind: "paragraph", children: [{ kind: "text", value: "引用の外" }] },
    ]);
  });

  it.each(dialects)("%s does not start a list on a non-interrupting ordered marker", (dialect) => {
    const source = "> 前の文\n> 2. <custom-element>\n続き";
    expect(parseMarkdown(source, { dialect }).children).toMatchObject([
      {
        kind: "blockQuote",
        children: [
          {
            kind: "paragraph",
            children: [
              { kind: "text", value: "前の文" },
              { kind: "softBreak" },
              { kind: "text", value: "2. " },
              { kind: "rawHtml", value: "<custom-element>" },
              { kind: "softBreak" },
              { kind: "text", value: "続き" },
            ],
          },
        ],
      },
    ]);
  });
});

describe("fenced code and exact source recovery", () => {
  it.each([
    [
      "a shorter run of the same marker",
      "~~~~text\n一\n~~~\n二\n~~~~~",
      { value: "一\n~~~\n二\n", fence: { marker: "~", length: 4 } },
    ],
    [
      "a run of a different marker",
      "~~~\n一\n" + String.fromCharCode(96).repeat(3) + "\n~~~",
      { value: "一\n" + String.fromCharCode(96).repeat(3) + "\n" },
    ],
  ] as const)("does not close a fenced block on %s", (_name, source, code) => {
    for (const dialect of dialects)
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "codeBlock", form: "fenced", ...code },
      ]);
  });

  it.each(dialects)(
    "%s does not count an unclosed code fence's trailing blank as a list gap",
    (dialect) => {
      const code = "猫🐈";
      const first = "- ~~~text\r\n  " + code + "\r\n";
      for (const [beforeNext, tight, raw] of [
        ["\r\n", true, code + "\r\n\r\n"],
        ["  ~~~\r\n\r\n", false, code + "\r\n"],
      ] as const) {
        const source = first + beforeNext + "- 次";
        const [list] = parseMarkdown(source, { dialect }).children;
        if (list.kind !== "list") throw new Error("list missing");
        expect(list.tight).toBe(tight);
        expect(list.children).toHaveLength(2);
        const [fence] = list.children[0].children;
        if (fence.kind !== "codeBlock") throw new Error("fence missing");
        expect(originalCodeText(fence, source)).toBe(raw);
      }
    },
  );

  it.each(dialects)(
    "%s keeps a parent item's prose tight after a nested code fence owns the blank",
    (dialect) => {
      const lines = ["> - 準備", ">   * ~~~", ">     猫🐈", ">", ">   親の文", "> - 次"];
      const source = lines.join("\r\n");
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        {
          kind: "blockQuote",
          children: [
            {
              kind: "list",
              tight: true,
              children: [
                {
                  children: [
                    { kind: "paragraph" },
                    {
                      kind: "list",
                      children: [{ children: [{ kind: "codeBlock", value: "猫🐈\n\n" }] }],
                    },
                    { kind: "paragraph", children: [{ value: "親の文" }] },
                  ],
                },
                { children: [{ kind: "paragraph", children: [{ value: "次" }] }] },
              ],
            },
          ],
        },
      ]);
    },
  );

  it("stops an unclosed fenced block at its containing quote instead of eating the next heading", () => {
    const source = "> ~~~txt\n> 記録\n# 次";
    for (const dialect of dialects)
      expect(parseMarkdown(source, { dialect }).children).toMatchObject([
        { kind: "blockQuote", children: [{ kind: "codeBlock", value: "記録\n" }] },
        { kind: "heading", level: 1, children: [{ value: "次" }] },
      ]);
  });

  it.each(dialects)(
    "%s separates normalized code from its exact source and projection",
    (dialect) => {
      const source = "> ~~~csv\r\n>\t猫🐈,犬\r> A,B\r\n> 最後";
      const [quote] = parseMarkdown(source, { dialect }).children;
      if (quote?.kind !== "blockQuote" || quote.children[0]?.kind !== "codeBlock")
        throw new Error("quoted fence not found");
      const code = quote.children[0];
      expect(code.value).toBe("  猫🐈,犬\nA,B\n最後\n");
      const raw = originalCodeWithMap(code, source);
      expect(raw.value).toBe("  猫🐈,犬\rA,B\r\n最後");
      expect(originalCodeText(code, source)).toBe(raw.value);
      const emoji = raw.value.indexOf("🐈");
      const newline = raw.value.indexOf("\r\n");
      for (const [from, to, expected] of [
        [0, 2, "\t"],
        [emoji, emoji + 2, "🐈"],
        [newline, newline + 2, "\r\n"],
      ] as const) {
        const pieces = originalRanges(raw.sourceMap, from, to);
        expect(pieces.map(({ from, to }) => source.slice(from, to)).join("")).toBe(expected);
      }
    },
  );

  it("keeps a language hint while leaving unknown fence content literal and recoverable", () => {
    const raw = "一つの &amp; と * 印\r\n";
    const source = "~~~unknown &amp;\r\n" + raw + "~~~";
    const [block] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (block.kind !== "codeBlock") throw new Error("fence missing");
    expect(block.info).toBe("unknown &");
    expect(block.value).toBe("一つの &amp; と * 印\n");
    expect(originalCodeText(block, source)).toBe(raw);
  });
});

describe("inline text and source coordinates", () => {
  it.each(dialects)(
    "%s ignores a leading BOM, normalizes NUL, and retains UTF-16 source coordinates",
    (dialect) => {
      const source = "\uFEFF# 𐐨\r\n\r\n後\0続";
      const doc = parseMarkdown(source, { dialect });
      expect(doc.range).toEqual({ from: 0, to: source.length });
      expect(doc.children).toMatchObject([
        {
          kind: "heading",
          range: { from: 1, to: 7 },
          children: [{ value: "𐐨", range: { from: 3, to: 5 } }],
        },
        { kind: "paragraph", children: [{ value: "後\uFFFD続" }] },
      ]);
      expect(doc.children[0].marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([
        "#",
      ]);
    },
  );

  it.each(dialects)(
    "%s keeps code spans literal and applies emphasis, escapes and entities to text",
    (dialect) => {
      const tick = String.fromCharCode(96);
      const source = "**強** _弱_ " + tick + "&amp;" + tick + " \\* &amp;";
      const [paragraph] = parseMarkdown(source, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      expect(paragraph.children.filter((node) => node.kind !== "text")).toMatchObject([
        { kind: "strong", children: [{ value: "強" }] },
        { kind: "emphasis", children: [{ value: "弱" }] },
        { kind: "codeSpan", value: "&amp;" },
      ]);
      expect(paragraph.children.at(-1)).toMatchObject({ kind: "text", value: " * &" });
    },
  );

  it.each([
    ["a tab followed by two spaces", "hardBreak", "\t  \r\n"],
    ["two spaces followed by a tab", "softBreak", "  \t\r\n"],
    ["a backslash before LF", "hardBreak", "\\\n"],
    ["a lone CR", "softBreak", "\r"],
  ] as const)("classifies %s as %s and keeps its original source range", (_name, kind, ending) => {
    const source = "葉" + ending + "次";
    for (const dialect of dialects) {
      const [paragraph] = parseMarkdown(source, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      expect(paragraph.children[1]).toMatchObject({
        kind,
        range: { from: 1, to: 1 + ending.length },
      });
    }
  });

  it.each(dialects)(
    "%s resolves references by case folding and rejects DEL auto-link syntax",
    (dialect) => {
      const bad = "<https://example.invalid/a\u007fb>";
      const good = "<https://example.invalid/a%7Fb>";
      const input =
        "[呼称][Äbec] ![図](fig.png) " + bad + " " + good + '\n\n[äBEC]: ./notes "見出し"';
      const [paragraph] = parseMarkdown(input, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      expect(paragraph.children.filter((n) => n.kind === "link")).toMatchObject([
        { destination: "./notes", title: "見出し", children: [{ value: "呼称" }] },
        { destination: "https://example.invalid/a%7Fb" },
      ]);
      expect(paragraph.children.find((n) => n.kind === "image")).toMatchObject({
        kind: "image",
        destination: "fig.png",
        children: [{ value: "図" }],
      });
      expect(
        paragraph.children.find((n) => n.kind === "text" && n.value.includes(bad)),
      ).toMatchObject({
        kind: "text",
        value: " " + bad + " ",
      });
    },
  );

  it("keeps leading underscores in GFM email addresses and their original ranges", () => {
    const address = "__ops@example.org";
    const prefix = "書類 📮 ";
    const source = prefix + address + ".";
    const range = { from: prefix.length, to: prefix.length + address.length };
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "paragraph",
        children: [
          { kind: "text", value: prefix },
          {
            kind: "link",
            destination: "mailto:" + address,
            range,
            children: [{ kind: "text", value: address, range }],
            marks: [{ role: "linkLabel", range }],
          },
          { kind: "text", value: "." },
        ],
      },
    ]);
    expect(parseMarkdown("_ops@example.org_", { dialect: "gfm" }).children).toMatchObject([
      { children: [{ kind: "emphasis", children: [{ kind: "text", value: "ops@example.org" }] }] },
    ]);
    expect(parseMarkdown("[" + address + "](help.md)", { dialect: "gfm" }).children).toMatchObject([
      {
        children: [
          { kind: "link", destination: "help.md", children: [{ kind: "text", value: address }] },
        ],
      },
    ]);
    for (const options of [
      { dialect: "commonmark" },
      { dialect: "gfm", extendedAutolinks: false },
    ] as const)
      expect(parseMarkdown(source, options).children).toMatchObject([
        { children: [{ kind: "text", value: source }] },
      ]);
  });

  it("recognises email after adjacent punctuation without widening the boundary for web links", () => {
    const source = "窓口📮：__ops@example.org。宛先=mailto:team@example.org、資料：www.example.org";
    const links = ["__ops@example.org", "mailto:team@example.org"];
    const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(
      paragraph.children.flatMap((node) =>
        node.kind === "link"
          ? [
              {
                destination: node.destination,
                original: source.slice(node.range.from, node.range.to),
                label: node.marks.map(({ range }) => source.slice(range.from, range.to)),
              },
            ]
          : [],
      ),
    ).toEqual(
      links.map((address) => ({
        destination: address.startsWith("mailto:") ? address : "mailto:" + address,
        original: address,
        label: [address],
      })),
    );
    for (const options of [
      { dialect: "commonmark" },
      { dialect: "gfm", extendedAutolinks: false },
    ] as const)
      expect(parseMarkdown(source, options).children).toMatchObject([
        { children: [{ kind: "text", value: source }] },
      ]);
    expect(
      parseMarkdown("`窓口：ops@example.org` [宛先=info@example.org](contacts.md)", {
        dialect: "gfm",
      }).children,
    ).toMatchObject([
      {
        children: [
          { kind: "codeSpan", value: "窓口：ops@example.org" },
          { kind: "text", value: " " },
          {
            kind: "link",
            destination: "contacts.md",
            children: [{ kind: "text", value: "宛先=info@example.org" }],
          },
        ],
      },
    ]);
  });

  it.each(dialects)(
    "%s decodes entities once in angle-bracket autolinks and keeps their source ranges",
    (dialect) => {
      const raw = "https://example.invalid/猫?first=1&amp;second=&#50;&amp;amp;literal=\\*";
      const value = "https://example.invalid/猫?first=1&second=2&amp;literal=\\*";
      const source = "閲覧🐈 <" + raw + ">。\r\n";
      const [paragraph] = parseMarkdown(source, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      const from = source.indexOf("<");
      const range = { from: from + 1, to: from + 1 + raw.length };
      expect(paragraph.children.find((node) => node.kind === "link")).toMatchObject({
        range: { from, to: range.to + 1 },
        destination: value,
        children: [{ kind: "text", value, range }],
        marks: [{ role: "linkLabel", range }],
      });
    },
  );

  it("recognizes declaration syntax in its Markdown dialect and retains the original ranges", () => {
    const block = "Intro\r\n<!note>\r\n*after*\r\n";
    const from = block.indexOf("<!note>");
    expect(parseMarkdown(block, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "paragraph" },
      { kind: "rawHtml", value: "<!note>\n", range: { from, to: from + "<!note>\r\n".length } },
      { kind: "paragraph", children: [{ kind: "emphasis" }] },
    ]);
    expect(parseMarkdown(block, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "paragraph",
        children: [
          { kind: "text", value: "Intro" },
          { kind: "softBreak" },
          { kind: "text", value: "<!note>" },
          { kind: "softBreak" },
          { kind: "emphasis" },
        ],
      },
    ]);

    const inline = "Read <!Note> and <!DOCTYPE html> and <!part lower>.";
    for (const dialect of dialects) {
      const [paragraph] = parseMarkdown(inline, { dialect }).children;
      if (paragraph.kind !== "paragraph") throw new Error("Expected paragraph");
      const expected =
        dialect === "commonmark"
          ? ["<!Note>", "<!DOCTYPE html>", "<!part lower>"]
          : ["<!DOCTYPE html>"];
      const declarations = paragraph.children.filter((node) => node.kind === "rawHtml");
      expect(declarations.map((node) => node.value)).toEqual(expected);
      expect(declarations.map(({ range }) => inline.slice(range.from, range.to))).toEqual(expected);
    }
  });
});

describe("GFM additions", () => {
  it("parses explicit GFM tables after prose, respecting escaped pipes and absent cells", () => {
    const source =
      "在庫の集計。\r\n| 名 | 値 |\r\n| --- | :---: |\r\n| A\\|B | **12** |\r\n| C |\r\n";
    const gfm = parseMarkdown(source, { dialect: "gfm" });
    expect(gfm.children).toMatchObject([
      { kind: "paragraph", children: [{ value: "在庫の集計。" }] },
      {
        kind: "table",
        align: [null, "center"],
        rows: [
          [{ children: [{ value: "A|B" }] }, { children: [{ kind: "strong" }] }],
          [{ children: [{ value: "C" }] }, { children: [] }],
        ],
      },
    ]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      {
        kind: "paragraph",
        range: { from: 0, to: source.length },
        children: [
          { value: "在庫の集計。" },
          { kind: "softBreak" },
          { value: "| 名 | 値 |" },
          { kind: "softBreak" },
          { value: "| --- | :---: |" },
          { kind: "softBreak" },
          { value: "| A|B | " },
          { kind: "strong", children: [{ value: "12" }] },
          { value: " |" },
          { kind: "softBreak" },
          { value: "| C |" },
        ],
      },
    ]);
  });

  it.each(["\n", "\r\n", "\r"])("keeps a bare GFM task marker as text across %j", (eol) => {
    const source = ["- [x]", "  続き", "- [ ]", "- [X]"].join(eol);
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "list",
        children: [
          {
            task: null,
            children: [{ children: [{ value: "[x]" }, { kind: "softBreak" }, { value: "続き" }] }],
          },
          { task: null, children: [{ children: [{ value: "[ ]" }] }] },
          { task: null, children: [{ children: [{ value: "[X]" }] }] },
        ],
      },
    ]);
  });

  it("recognizes a GFM task when same-line whitespace follows its marker", () => {
    const source = "- [x] \r\n  続き\r\n- [ ]\t未完\r\n- [X] 完了";
    expect(parseMarkdown(source, { dialect: "gfm" }).children).toMatchObject([
      {
        kind: "list",
        children: [{ task: "checked" }, { task: "unchecked" }, { task: "checked" }],
      },
    ]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "list", children: [{ task: null }, { task: null }, { task: null }] },
    ]);
  });

  it("recognizes GFM tasks and one/two tildes but not triples", () => {
    const source = "- [X] 済\r\n- [ ] 未\r\n\r\n~旧~ ~~修正~~ ~~~保持~~~";
    const [list, paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
    expect(list).toMatchObject({
      kind: "list",
      children: [{ task: "checked" }, { task: "unchecked" }],
    });
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children.filter((i) => i.kind === "delete")).toHaveLength(2);
    expect(paragraph.children.at(-1)).toMatchObject({ kind: "text", value: " ~~~保持~~~" });
  });

  it.each([
    ["English estimates", "Build ~0.8~~ or ~~0.9~ (estimates), ", "removed", "."],
    ["Japanese estimates", "以前 ~1分~~、変更後は ~~2分~。 ", "廃止", ""],
  ] as const)("keeps unequal tilde runs literal in %s", (_context, prefix, label, suffix) => {
    const source = prefix + "~~" + label + "~~" + suffix;
    const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children).toMatchObject([
      { kind: "text", value: prefix },
      { kind: "delete", children: [{ kind: "text", value: label }] },
      ...(suffix ? [{ kind: "text", value: suffix }] : []),
    ]);
    expect(
      paragraph.children[1].marks.map(({ range }) => source.slice(range.from, range.to)),
    ).toEqual(["~~", "~~"]);
    expect(parseMarkdown(source, { dialect: "commonmark" }).children).toMatchObject([
      { kind: "paragraph", children: [{ kind: "text", value: source }] },
    ]);
  });

  it("keeps valid nested and neighboring GFM strikethrough pairs", () => {
    const [paragraph] = parseMarkdown("~outer ~~inner~~ outer~; ~a~~ and ~valid~", {
      dialect: "gfm",
    }).children;
    if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
    expect(paragraph.children).toMatchObject([
      {
        kind: "delete",
        children: [
          { kind: "text", value: "outer " },
          { kind: "delete", children: [{ kind: "text", value: "inner" }] },
          { kind: "text", value: " outer" },
        ],
      },
      { kind: "text", value: "; ~a~~ and " },
      { kind: "delete", children: [{ kind: "text", value: "valid" }] },
    ]);
  });

  it.each([
    ["default", undefined, undefined, true, true],
    ["only autolinks disabled", false, undefined, false, true],
    ["only tag filter disabled", undefined, false, true, false],
    ["both disabled", false, false, false, false],
  ] as const)(
    "%s: controls autolinks independently from tag filter metadata",
    (_scenario, autolink, filter, linkExpected, filterExpected) => {
      const source = "資料 <textarea>注記</textarea> <b>太字</b> https://example.invalid/info";
      const [paragraph] = parseMarkdown(source, {
        dialect: "gfm",
        ...(autolink !== undefined && { extendedAutolinks: autolink }),
        ...(filter !== undefined && { tagFilter: filter }),
      }).children;
      if (paragraph.kind !== "paragraph") throw new Error("paragraph missing");
      expect(paragraph.children.some((i) => i.kind === "link")).toBe(linkExpected);
      const tag = paragraph.children.find((i) => i.kind === "rawHtml");
      expect(tag?.value).toBe("<textarea>");
      if (filterExpected) expect(tag).toHaveProperty("filteredValue", "&lt;textarea>");
      else expect(tag).not.toHaveProperty("filteredValue");
      const allowed = paragraph.children.find((i) => i.kind === "rawHtml" && i.value === "<b>");
      expect(allowed).toBeDefined();
      expect(allowed).not.toHaveProperty("filteredValue");
    },
  );
});

describe("parser limits", () => {
  it("enforces requested node limits with a typed error, not a partial document", () => {
    expect(() =>
      parseMarkdown("# Report", { dialect: "gfm", limits: { maxNodes: 1, maxDepth: 4 } }),
    ).toThrow(MarkdownLimitError);
  });

  it("counts table header and body cells with their inline content in the document budget", () => {
    const source = "| A |\n| - |\n| *B* |";
    const parse = (maxNodes: number, maxDepth: number) =>
      parseMarkdown(source, { dialect: "gfm", limits: { maxNodes, maxDepth } });
    expect(parse(7, 4).children).toMatchObject([
      {
        kind: "table",
        header: [{ children: [{ kind: "text", value: "A" }] }],
        rows: [[{ children: [{ kind: "emphasis", children: [{ kind: "text", value: "B" }] }] }]],
      },
    ]);
    expect(() => parse(6, 4)).toThrow(MarkdownLimitError);
    expect(() => parse(7, 3)).toThrow(MarkdownLimitError);
  });

  it("applies depth independently from node count and accepts the same input below the cap", () => {
    const source = "> > > Three nested quotes";
    expect(() =>
      parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 100, maxDepth: 1 } }),
    ).toThrow(MarkdownLimitError);
    expect(
      parseMarkdown(source, { dialect: "gfm", limits: { maxNodes: 100, maxDepth: 8 } }).children[0]
        ?.kind,
    ).toBe("blockQuote");
  });
});

it.each(["\v", "\f"])(
  "respects the GFM-only inline tag spaces %j without rewriting raw text",
  (space) => {
    const open = "<mark" + space + "data-label" + space + "=" + space + '"花' + space + '🐈">';
    const close = "</mark" + space + ">";
    const title = "<title" + space + ">";
    const source = "前 " + open + "内容" + close + " " + title + " 後";
    const [paragraph] = parseMarkdown(source, { dialect: "gfm" }).children;
    if (paragraph.kind !== "paragraph") throw new Error("expected paragraph");
    const tags = paragraph.children.filter((n) => n.kind === "rawHtml");
    expect(tags.map((n) => n.value)).toEqual([open, close, title]);
    expect(tags.map((n) => source.slice(n.range.from, n.range.to))).toEqual([open, close, title]);
    expect(tags[2].filteredValue).toBe("&lt;" + title.slice(1));
    const [common] = parseMarkdown(source, { dialect: "commonmark" }).children;
    expect(common).toMatchObject({
      kind: "paragraph",
      children: [{ kind: "text", value: source }],
    });
  },
);

it.each(dialects)(
  "%s resolves caret-prefixed references normally without consuming footnote-like prose",
  (dialect) => {
    const reference = "[表][^STRASSE]";
    const label = "^Straße";
    const note = "[^資料]: 詳細は別資料にあります。 続きはこちら。";
    const source =
      "読む " +
      reference +
      "、[^資料]、[別][missing]。\r\n\r\n" +
      "> - [" +
      label +
      ']: <folder/章 1.md> "日本語🐈"\r\n\r\n' +
      "[^strasse]: later.md\r\n" +
      note;
    const [intro, quote, duplicate, visibleNote] = parseMarkdown(source, { dialect }).children;
    if (
      intro.kind !== "paragraph" ||
      quote.kind !== "blockQuote" ||
      quote.children[0]?.kind !== "list"
    )
      throw new Error("reference containers missing");
    const links = intro.children.filter((node) => node.kind === "link");
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ destination: "folder/章 1.md", title: "日本語🐈" });
    expect(source.slice(links[0].range.from, links[0].range.to)).toBe(reference);
    expect(intro.children.at(-1)).toMatchObject({
      kind: "text",
      value: "、[^資料]、[別][missing]。",
    });
    const first = quote.children[0].children[0].children[0];
    expect(first).toMatchObject({
      kind: "definition",
      label: "^strasse",
      destination: "folder/章 1.md",
    });
    expect(first.marks.map(({ range }) => source.slice(range.from, range.to))).toEqual([label]);
    expect(duplicate).toMatchObject({
      kind: "definition",
      label: "^strasse",
      destination: "later.md",
    });
    expect(visibleNote).toMatchObject({
      kind: "paragraph",
      children: [{ kind: "text", value: note }],
    });
  },
);
