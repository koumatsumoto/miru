import { row } from "./syntax.ts";

export type Pie = {
  kind: "pie";
  title?: string;
  showData: boolean;
  slices: { label: string; hundredths: number }[];
  totalHundredths: number;
};

const leadingSpace = /^[ \t]*/u;
const header = /^pie(?=$|[ \t]|%%)(?:[ \t]+(showData)(?=$|[ \t]|%%))?[ \t]*/u;
const title = /^title(?=$|[ \t]|%%)/u;
const entry =
  /^(?:"((?:[^"\\]|\\[^\r\n])*)"|'((?:[^'\\]|\\[^\r\n])*)')[ \t]*:[ \t]*([0-9]+)(?:\.([0-9]{1,2}))?[ \t]*/u;

// The dispatcher has already bounded and split the source into physical rows.
// Unlike flow and sequence syntax, a pie title keeps semicolons as text.
export function parsePie(
  headerLine: string,
  headerNumber: number,
  remaining: Iterable<readonly [number, string]>,
): Pie {
  const first = headerLine.replace(leadingSpace, "");
  const head = header.exec(first);
  if (!head) return row(first, headerNumber).invalid("円グラフの開始行が不正です");

  const diagram: Pie = {
    kind: "pie",
    showData: head[1] !== undefined,
    slices: [],
    totalHundredths: 0,
  };
  const labels = new Set<string>();

  function readEntry(text: string, number: number) {
    const input = row(text, number);
    if (input.end()) return;

    if (title.test(text)) {
      if (diagram.title !== undefined) return input.invalid("円グラフのタイトルが重複しています");
      const comment = text.indexOf("%%");
      if (comment !== -1) row(text.slice(comment), number).end();
      diagram.title = text
        .slice("title".length, comment === -1 ? undefined : comment)
        .trim()
        .replace(/[ \t]{2,}/gu, " ");
      return;
    }

    const [matched, doubleQuoted, singleQuoted, whole, fraction] = entry.exec(text) ?? [];
    const rawLabel = doubleQuoted ?? singleQuoted;
    if (
      matched === undefined ||
      rawLabel === undefined ||
      whole === undefined ||
      !row(text.slice(matched.length), number).end() ||
      (fraction === undefined && whole.length > 1 && whole.startsWith("0"))
    )
      return input.invalid(
        "円グラフの項目は引用符付きラベルと小数2桁までの非負値で指定してください",
      );
    const quote = text[0];
    const label = rawLabel.replace(/\\(["'\\])/gu, (escaped, next: string) =>
      next === quote || next === "\\" ? next : escaped,
    );
    if (labels.has(label)) return input.invalid("円グラフのラベルが重複しています");

    // Convert the decimal digits directly to hundredths, without floating-point scaling.
    const hundredths = Number(whole + (fraction ?? "").padEnd(2, "0"));
    const total = diagram.totalHundredths + hundredths;
    if (!Number.isSafeInteger(total))
      return input.invalid("円グラフの値または合計が上限を超えています");
    labels.add(label);
    diagram.slices.push({ label, hundredths });
    diagram.totalHundredths = total;
  }

  readEntry(first.slice(head[0].length), headerNumber);
  for (const [lineIndex, text] of remaining)
    readEntry(text.replace(leadingSpace, ""), lineIndex + 1);

  if (!diagram.slices.length)
    return row(first, headerNumber).invalid("円グラフに描画する項目がありません");
  if (!diagram.totalHundredths)
    return row(first, headerNumber).invalid("円グラフには正の値が1件以上必要です");
  return diagram;
}
