import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";

function er(rows: string) {
  const result = parseDiagram("erDiagram\n" + rows);
  if (result.kind !== "er") throw new Error("Expected an entity relationship diagram");
  return result;
}

describe("entity relationship diagrams", () => {
  it("keeps standalone entities and defaults to top-to-bottom", () => {
    expect(er('Shelf\n"Dispatch Desk"\nArchive {}')).toEqual({
      kind: "er",
      direction: "TB",
      entities: [
        { id: "Shelf", label: "Shelf", attributes: [] },
        { id: "Dispatch Desk", label: "Dispatch Desk", attributes: [] },
        { id: "Archive", label: "Archive", attributes: [] },
      ],
      relationships: [],
    });
  });

  it("adds a later alias to the same identity without merging equal labels", () => {
    const result = er('Box ||--o{ Item : holds\nBox["記録"]\nBox[Ignored]\nItem["記録"]');
    expect(result.entities.map(({ id, label }) => [id, label])).toEqual([
      ["Box", "記録"],
      ["Item", "記録"],
    ]);
    expect(result.relationships.map(({ from, to }) => [from, to])).toEqual([["Box", "Item"]]);
  });

  it("preserves attribute order, nullable types, composite keys, and comments across declarations", () => {
    const result = er(
      [
        'Account["会員情報"] {',
        "  uuid *id",
        '  varchar(40)? nickname UK "メールでは使わない; %% はメモ"',
        '  int mentor_id PK, FK "統合キー"',
        "}",
        "Account { string[] notes bool active }",
      ].join("\n"),
    );
    expect(result.entities).toEqual([
      {
        id: "Account",
        label: "会員情報",
        attributes: [
          { type: "uuid", name: "id", keys: ["PK"] },
          {
            type: "varchar(40)?",
            name: "nickname",
            keys: ["UK"],
            comment: "メールでは使わない; %% はメモ",
          },
          { type: "int", name: "mentor_id", keys: ["PK", "FK"], comment: "統合キー" },
          { type: "string[]", name: "notes", keys: [] },
          { type: "bool", name: "active", keys: [] },
        ],
      },
    ]);
  });

  it("keeps a self-relationship and its label as written, not synthesized in reverse", () => {
    const result = er('direction RL\n社員 |o..o{ 社員 : "指示する: 夜間; %% 休日" %% memo');
    expect(result.direction).toBe("RL");
    expect(result.entities).toHaveLength(1);
    expect(result.relationships).toEqual([
      {
        from: "社員",
        to: "社員",
        fromCardinality: "zero-or-one",
        toCardinality: "zero-or-many",
        identifying: false,
        label: "指示する: 夜間; %% 休日",
      },
    ]);
  });

  it("recognizes each endpoint cardinality on the correct side for both line styles", () => {
    const left = [
      ["||", "one"],
      ["|o", "zero-or-one"],
      ["|O", "zero-or-one"],
      ["}|", "one-or-many"],
      ["}o", "zero-or-many"],
      ["}O", "zero-or-many"],
    ];
    const right = [
      ["||", "one"],
      ["o|", "zero-or-one"],
      ["O|", "zero-or-one"],
      ["|{", "one-or-many"],
      ["o{", "zero-or-many"],
      ["O{", "zero-or-many"],
    ];
    for (const [fromMark, fromCardinality] of left)
      for (const [toMark, toCardinality] of right)
        for (const [stroke, identifying] of [
          ["--", true],
          ["..", false],
        ] as const)
          expect(er("Cart " + fromMark + stroke + toMark + " Part : tracks").relationships).toEqual(
            [
              {
                from: "Cart",
                to: "Part",
                fromCardinality,
                toCardinality,
                identifying,
                label: "tracks",
              },
            ],
          );
  });

  it("does not reinterpret unsupported or unfinished source after a valid relationship", () => {
    const valid = "Cart ||--o{ Part : tracks\n";
    for (const unsupported of [
      "Cart many to many Part : tracks",
      "Cart o|--o{ Part : tracks",
      "Cart O|--O{ Part : tracks",
      "Cart }o--|o Part : tracks",
      "Cart }O--|O Part : tracks",
      "Cart |o---o{ Part : tracks",
      "Cart ||--o{ Part",
      "Cart ||--o{ Part :",
      'Cart ||--o{ Part : ""',
      'Cart[""]',
      "Cart ||--o{ Part : first and second",
      "Cart ::: reading",
      "classDef",
      "subgraph Garden",
      "direction SIDEWAYS",
      'Part["<br>"]',
      'Part["' + String.fromCharCode(96) + "formatted" + String.fromCharCode(96) + '"]',
      "Part { int id PK, }",
      "Part { int id   ",
      "Part { int id } else",
    ])
      expect(() => er(valid + unsupported)).toThrow(/3行目/u);
  });

  it("rejects Mermaid initialization rather than treating it as an ordinary comment", () => {
    expect(() => er("Shelf\n%% {init: {}}")).toThrow(/初期化/u);
    expect(er("%% regular note\nShelf").entities).toHaveLength(1);
  });

  it("rejects unsupported input that leaves no drawable entities", () => {
    expect(() => er("direction LR\n%% note")).toThrow(/描画する項目がありません/u);
  });

  it("bounds attributes even when many are declared on one line", () => {
    const columns = (count: number) =>
      "Inventory {" + Array.from({ length: count }, (_, i) => " int field" + i).join("") + " }";
    expect(er(columns(200)).entities[0].attributes).toHaveLength(200);
    expect(() => er(columns(201))).toThrow(/属性は200件/u);
  });

  it("bounds relationships and implicit entities separately", () => {
    expect(() => er("Room ||--o{ Seat : has\n".repeat(151))).toThrow(/接続・メッセージは150件/u);
    const lines = Array.from({ length: 100 }, (_, i) => "A" + i + " ||--o{ B" + i + " : owns");
    expect(er(lines.join("\n")).entities).toHaveLength(200);
    expect(() => er([...lines, "Visitor"].join("\n"))).toThrow(/項目は200件/u);
  });
});
