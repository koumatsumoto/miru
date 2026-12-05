import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";

function classes(rows: string, header = "classDiagram") {
  const result = parseDiagram(header + "\n" + rows);
  if (result.kind !== "class") throw new Error("Expected a class diagram");
  return result;
}

describe("class diagrams", () => {
  it("keeps explicit and implicit classes in source order, independent of display names", () => {
    const result = classes(
      [
        "Counter ..> Formatter",
        'class Counter["表示"]',
        'class Formatter["表示"]',
        "class Unused {}",
      ].join("\n"),
    );
    expect(result.classes.map(({ id, label }) => [id, label])).toEqual([
      ["Counter", "表示"],
      ["Formatter", "表示"],
      ["Unused", "Unused"],
    ]);
    expect(result.relationships).toEqual([
      { from: "Counter", to: "Formatter", toMarker: "arrow", stroke: "dashed" },
    ]);
  });

  it("collects attributes and operations separately from block and colon entries", () => {
    const result = classes(
      [
        "Record : +int level",
        "Record : ~reset()",
        'class Record["計測"] {',
        "  -List~Entry~ history",
        "  #upload(path, format) bool",
        "  info() String$",
        '  +String comment "operator()"',
        "}",
        "class Record { enabled }",
      ].join("\n"),
    );
    expect(result.classes).toEqual([
      {
        id: "Record",
        label: "計測",
        attributes: [
          { text: "+int level", visibility: "+" },
          { text: "-List~Entry~ history", visibility: "-" },
          { text: '+String comment "operator()"', visibility: "+" },
          { text: "enabled" },
        ],
        operations: [
          { text: "~reset()", visibility: "~" },
          { text: "#upload(path, format) bool", visibility: "#" },
          { text: "info() String$" },
        ],
      },
    ]);
  });

  it("keeps quoted braces in members and closes the block only at its real delimiter", () => {
    const result = classes(
      [
        "class Formatter {",
        '  +String closing = "}"',
        '  +format("{name}") String } %% end of class',
        'Formatter : +String opening = "{"',
      ].join("\n"),
    );
    expect(result.classes).toEqual([
      {
        id: "Formatter",
        label: "Formatter",
        attributes: [
          { text: '+String closing = "}"', visibility: "+" },
          { text: '+String opening = "{"', visibility: "+" },
        ],
        operations: [{ text: '+format("{name}") String', visibility: "+" }],
      },
    ]);
  });

  it("keeps each marker at the written endpoint with either style of line", () => {
    const left = [
      ["", undefined],
      ["<|", "triangle"],
      ["<", "arrow"],
      ["*", "composition"],
      ["o", "aggregation"],
    ] as const;
    const right = [
      ["", undefined],
      ["|>", "triangle"],
      [">", "arrow"],
      ["*", "composition"],
      ["o", "aggregation"],
    ] as const;
    for (const [fromToken, fromMarker] of left)
      for (const [toToken, toMarker] of right)
        for (const [operator, stroke] of [
          ["--", "solid"],
          ["..", "dashed"],
        ] as const) {
          const source = "View " + fromToken + operator + toToken + " Model";
          expect(classes(source).relationships).toEqual([
            {
              from: "View",
              to: "Model",
              stroke,
              ...(fromMarker === undefined ? {} : { fromMarker }),
              ...(toMarker === undefined ? {} : { toMarker }),
            },
          ]);
        }
  });

  it("keeps quoted multiplicities by endpoint and labels from the left class", () => {
    const result = classes(
      [
        "direction RL",
        'Enrolment "0..*" o--* "exactly one" Student : retains: origin',
        'Student ..> "1, 2" Report : "class; https://example.test/from?label=title %% は文字"',
        'Student "one" -- Student : lineage',
      ].join("\n"),
      "classDiagram-v2",
    );
    expect(result.direction).toBe("RL");
    expect(result.relationships).toEqual([
      {
        from: "Enrolment",
        to: "Student",
        fromMarker: "aggregation",
        toMarker: "composition",
        fromMultiplicity: "0..*",
        toMultiplicity: "exactly one",
        stroke: "solid",
        label: "retains: origin",
      },
      {
        from: "Student",
        to: "Report",
        toMarker: "arrow",
        toMultiplicity: "1, 2",
        stroke: "dashed",
        label: "class; https://example.test/from?label=title %% は文字",
      },
      {
        from: "Student",
        to: "Student",
        fromMultiplicity: "one",
        stroke: "solid",
        label: "lineage",
      },
    ]);
  });

  it("rejects a dangling aggregation instead of inventing an entity", () => {
    expect(() => classes("A--o")).toThrow("2行目");
    expect(() => classes("A--o %% missing target")).toThrow("2行目");
    expect(() => classes("A--o: role")).toThrow("2行目");
  });

  it("does not split an identifier that starts with the aggregation letter", () => {
    const result = classes(
      [
        "base--oModel : cites",
        "base --o Report",
        "base..>otherQueue : reads https://example.test/class",
      ].join("\n"),
    );
    expect(result.relationships).toEqual([
      { from: "base", to: "oModel", stroke: "solid", label: "cites" },
      { from: "base", to: "Report", toMarker: "aggregation", stroke: "solid" },
      {
        from: "base",
        to: "otherQueue",
        toMarker: "arrow",
        stroke: "dashed",
        label: "reads https://example.test/class",
      },
    ]);
  });

  it("keeps a backtick identifier and validates comment boundaries", () => {
    const tick = String.fromCharCode(96);
    const key = tick + "注文 ID" + tick;
    const result = classes("class " + key + '["資料 %% 独立"] %% comment\n帳簿 --> ' + key);
    expect(result.classes.map(({ id, label }) => [id, label])).toEqual([
      ["注文 ID", "資料 %% 独立"],
      ["帳簿", "帳簿"],
    ]);
    expect(result.relationships[0]).toEqual({
      from: "帳簿",
      to: "注文 ID",
      toMarker: "arrow",
      stroke: "solid",
    });
  });

  it("rejects unsupported or malformed suffixes instead of showing only preceding classes", () => {
    const valid = "Screen --> Source : reads\n";
    for (const line of [
      "namespace Storage {",
      "style Source fill:yellow",
      "classDef local fill:yellow",
      "Source:::local",
      'click Source href "https://example.test/file"',
      "note for Source",
      "<<interface>> Source",
      "class Source~Result~",
      "Source ()-- Repo",
      "Source --() Repo",
      "Source ---> Repo",
      "Source --| Repo",
      "Source -->",
      'Source --> Repo : "role" role',
      'Source --> Repo : ""',
      "Source --> Repo : reads; class Repo",
      'class Source["<strong>File</strong>"]',
      'Source "" -- Repo',
      "Source : +load(",
      "Source : +load)",
      "class Source [",
      "class Source { +int id",
      "class Source { +int id } unrelated",
      "class Source { +int nested { id } }",
      'class Source { +String closing = "}"',
      'Source : +String closing = "}" }',
    ])
      expect(() => classes(valid + line)).toThrow(/3行目/u);
  });

  it("treats a Mermaid configuration directive as unsupported, not a comment", () => {
    expect(() => classes("class View\n%% {init: {}}")).toThrow(/初期化/u);
    expect(classes("%% A reading note\nclass View").classes).toHaveLength(1);
  });

  it("bounds explicit or implicit class count and number of relationships", () => {
    const links = Array.from({ length: 100 }, (_, i) => "A" + i + " <-- B" + i);
    expect(classes(links.join("\n")).classes).toHaveLength(200);
    expect(() => classes(links.concat("class Extra").join("\n"))).toThrow(/項目は200件/u);
    expect(() => classes("Start -- End\n".repeat(151))).toThrow(/接続・メッセージは150件/u);
  });
});
