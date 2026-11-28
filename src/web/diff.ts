import { countDiffLines, maxDiffLines } from "@koumatsumoto/miru-diff";
import { compareLines } from "./reading/worker-client";

export async function renderDiff(
  before: string,
  after: string,
  compare = compareLines,
): Promise<HTMLElement> {
  const wrapper = document.createElement("div");
  wrapper.className = "diff-grid";
  const left = document.createElement("div"),
    right = document.createElement("div");
  left.className = right.className = "diff-side";
  const ending = (source: string) =>
    source.endsWith("\r\n") ? "CRLF" : source.endsWith("\n") ? "LF" : "なし";
  const oldEnding = ending(before);
  const newEnding = ending(after);
  for (const [pane, label, last] of [
    [left, "変更前", oldEnding],
    [right, "変更後", newEnding],
  ] as const) {
    pane.tabIndex = 0;
    pane.setAttribute("role", "region");
    pane.setAttribute("aria-label", label);
    const heading = document.createElement("strong");
    heading.textContent =
      before && after && oldEnding !== newEnding ? `${label}（末尾改行: ${last}）` : label;
    pane.append(heading);
  }
  let oldLine = 1,
    newLine = 1;
  function block(pane: HTMLElement, text: string, numbers: string, kind: string) {
    const line = document.createElement("div");
    line.className = `diff-line ${kind}`;
    const gutter = document.createElement("span");
    gutter.textContent = numbers;
    gutter.className = "line-number";
    const code = document.createElement("span");
    code.textContent = text || " ";
    line.append(gutter, code);
    pane.append(line);
  }
  if (countDiffLines(before) + countDiffLines(after) > maxDiffLines) {
    const message = document.createElement("p");
    message.className = "message";
    message.textContent =
      "行数が多すぎます（前後の合計3万行まで）。専用の差分ツールを使ってください。";
    return message;
  }
  const comparison = await compare(before, after);
  if (comparison.status !== "ok") {
    const message = document.createElement("p");
    message.className = "message";
    message.textContent =
      comparison.status === "limit"
        ? "この差分は複雑すぎるため表示できません。専用の差分ツールを使ってください。"
        : "差分を計算できませんでした。ファイルを開き直してください。";
    return message;
  }
  for (const part of comparison.parts) {
    const lines = part.value.split(/\r?\n/u);
    if (lines.at(-1) === "") lines.pop();
    if (!lines.length) continue;
    // Keep each hunk searchable and selectable as plain text. Both panes
    // use the same line count, including blank lines and alignment gaps.
    const text = lines.map((line) => line || " ").join("\n");
    const gap = " \n".repeat(lines.length - 1) + " ";
    if (part.added) block(left, gap, "", "gap");
    else
      block(
        left,
        text,
        lines.map(() => String(oldLine++)).join("\n"),
        part.removed ? "removed" : "",
      );
    if (part.removed) block(right, gap, "", "gap");
    else
      block(right, text, lines.map(() => String(newLine++)).join("\n"), part.added ? "added" : "");
  }
  if (!before && !after) {
    block(left, "（空）", "", "");
    block(right, "（空）", "", "");
  }
  let syncing = false;
  for (const [source, target] of [
    [left, right],
    [right, left],
  ])
    source.onscroll = () => {
      if (syncing) return;
      syncing = true;
      target.scrollTop = source.scrollTop;
      target.scrollLeft = source.scrollLeft;
      requestAnimationFrame(() => {
        syncing = false;
      });
    };
  wrapper.append(left, right);
  return wrapper;
}
