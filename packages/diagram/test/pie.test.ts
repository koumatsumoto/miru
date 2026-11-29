import { describe, expect, it } from "vite-plus/test";
import { parseDiagram } from "../src/index.ts";

function pie(source: string) {
  const result = parseDiagram(source);
  if (result.kind !== "pie") throw new Error("Expected a pie chart");
  return result;
}

describe("pie chart data", () => {
  it("keeps the inline title, showData, and slice order without rounding the values", () => {
    expect(pie('pie showData title 在庫; 店舗別\n"倉庫": 8.1\n"店頭": 14\n"移動中": 0.07')).toEqual(
      {
        kind: "pie",
        title: "在庫; 店舗別",
        showData: true,
        slices: [
          { label: "倉庫", hundredths: 810 },
          { label: "店頭", hundredths: 1400 },
          { label: "移動中", hundredths: 7 },
        ],
        totalHundredths: 2217,
      },
    );
  });

  it("reads a separate title and comment rows, with values hidden by default", () => {
    expect(pie('\uFEFF%% stock\r\npie\rtitle  stock\t  today %% note\r\n"ready": 1\r\n')).toEqual({
      kind: "pie",
      title: "stock today",
      showData: false,
      slices: [{ label: "ready", hundredths: 100 }],
      totalHundredths: 100,
    });
  });

  it("allows a first entry on the header row and an ordinary showData label", () => {
    expect(pie('pie "showData": 4')).toEqual({
      kind: "pie",
      showData: false,
      slices: [{ label: "showData", hundredths: 400 }],
      totalHundredths: 400,
    });
  });

  it("treats URL-like text, colons, comment markers and escaped quotes in labels as text", () => {
    const result = pie(
      "pie\n'click: https://example.invalid/a;b': 2\n" +
        '"label \\"A\\" %% {x} \\\\ end": 1 %% comment\n' +
        '"__proto__": 0\n"<b>文字</b>": 1',
    );
    expect(result.slices.map(({ label }) => label)).toEqual([
      "click: https://example.invalid/a;b",
      'label "A" %% {x} \\ end',
      "__proto__",
      "<b>文字</b>",
    ]);
  });

  it("retains both zero and the smallest positive value, even beside a much larger value", () => {
    const result = pie('pie showData\n"empty": 0.00\n"trace": 0.01\n"base": 90071992547409.90');
    expect(result.slices.map(({ hundredths }) => hundredths)).toEqual([0, 1, 9007199254740990]);
    expect(result.totalHundredths).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rejects an empty dataset or a dataset with no positive value", () => {
    expect(() => pie("pie title no observations")).toThrow(/項目がありません.*1行目/u);
    expect(() => pie('pie\n"empty": 0\n"none": 0.00')).toThrow(/正の値.*1行目/u);
  });

  it("rejects duplicate label text across quoting styles", () => {
    expect(() => pie("pie\n\"same\": 1\n'same': 2")).toThrow(/ラベルが重複.*3行目/u);
  });

  it.each([
    "-2",
    "-0",
    "+1",
    ".2",
    "1.",
    "1.005",
    "1e3",
    "NaN",
    "Infinity",
    "0x10",
    "01",
    '"1"',
    "1 extra",
  ])("rejects unsupported number %s at the offending row", (value) => {
    expect(() => pie('pie\n"valid": 2\n"invalid": ' + value)).toThrow(/非負値.*3行目/u);
  });

  it("rejects an oversized value or combined total without silently rounding", () => {
    expect(() => pie('pie\n"overflow": 90071992547409.92')).toThrow(/上限.*2行目/u);
    expect(() => pie('pie\n"full": 90071992547409.91\n"excess": 0.01')).toThrow(/合計.*3行目/u);
  });

  it("keeps the shared 200-line limit without imposing a 150-slice connection limit", () => {
    const input =
      "pie\n" + Array.from({ length: 199 }, (_, index) => '"bin ' + index + '": 1').join("\n");
    expect(pie(input).slices).toHaveLength(199);
    expect(() => pie(input + '\n"too many": 1')).toThrow(/200行まで/u);
  });

  it.each([
    "click slice https://example.invalid",
    "style slice fill:red",
    "accTitle: alternate title",
    '"extra": 1; "another": 2',
  ])("does not return a partial chart when it encounters %s", (statement) => {
    expect(() => pie('pie\n"valid": 2\n' + statement)).toThrow(/3行目/u);
  });

  it("never interprets an initialization directive, even after a valid title or entry", () => {
    expect(() => pie('pie\n"valid": 1 %%{init: {}}%%')).toThrow(/初期化指示/u);
    expect(() => pie('pie title stock %%{init: {}}%%\n"valid": 1')).toThrow(/初期化指示/u);
  });

  it("does not accept a title twice or match a showData keyword prefix", () => {
    expect(() => pie('pie title stock\ntitle changed\n"valid": 1')).toThrow(
      /タイトルが重複.*2行目/u,
    );
    expect(() => pie('pie showDataset\n"valid": 1')).toThrow(/1行目/u);
  });
});
