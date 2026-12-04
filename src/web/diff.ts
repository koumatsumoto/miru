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
    source.endsWith("\r\n")
      ? "CRLF"
      : source.endsWith("\n")
        ? "LF"
        : source.endsWith("\r")
          ? "CR"
          : "なし";
  const oldEnding = ending(before);
  const newEnding = ending(after);
  const bothHaveText = before !== "" && after !== "";
  for (const [pane, label, last, source] of [
    [left, "変更前", oldEnding, before],
    [right, "変更後", newEnding, after],
  ] as const) {
    pane.tabIndex = 0;
    pane.setAttribute("role", "region");
    pane.setAttribute("aria-label", label);
    const heading = document.createElement("strong");
    const showEnding = bothHaveText ? oldEnding !== newEnding : source !== "" && last === "なし";
    heading.textContent = showEnding ? `${label}（末尾改行: ${last}）` : label;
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
    return line;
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
  let hunk = 0;
  let inHunk = false;
  for (const part of comparison.parts) {
    const lines = part.value.split(/\r?\n/u);
    if (lines.at(-1) === "") lines.pop();
    if (!lines.length) continue;
    // Keep each hunk searchable and selectable as plain text. Both panes
    // use the same line count, including blank lines and alignment gaps.
    const text = lines.map((line) => line || " ").join("\n");
    const gap = " \n".repeat(lines.length - 1) + " ";
    const beforeBlock = part.added
      ? block(left, gap, "", "gap")
      : block(
          left,
          text,
          lines.map(() => String(oldLine++)).join("\n"),
          part.removed ? "removed" : "",
        );
    const afterBlock = part.removed
      ? block(right, gap, "", "gap")
      : block(
          right,
          text,
          lines.map(() => String(newLine++)).join("\n"),
          part.added ? "added" : "",
        );
    const changed = !!(part.added || part.removed);
    if (changed) {
      // A replacement is one stop even though the two panes have separate
      // removed/added blocks. Alignment gaps belong to the same stop.
      if (!inHunk) hunk++;
      beforeBlock.setAttribute("data-diff-hunk", String(hunk));
      afterBlock.setAttribute("data-diff-hunk", String(hunk));
    }
    inHunk = changed;
  }
  if (!before && !after) {
    block(left, "（空）", "", "");
    block(right, "（空）", "", "");
  }
  let syncing = false;
  const horizontal = new Map([
    [left, left.scrollLeft],
    [right, right.scrollLeft],
  ]);
  for (const [source, target] of [
    [left, right],
    [right, left],
  ] as const)
    source.onscroll = () => {
      const x = source.scrollLeft;
      const movedHorizontally = x !== horizontal.get(source);
      horizontal.set(source, x);
      if (syncing) return;
      syncing = true;
      target.scrollTop = source.scrollTop;
      // Moving to a hunk changes only scrollTop, even when only one pane is wide.
      if (movedHorizontally) {
        target.scrollLeft = x;
        horizontal.set(target, target.scrollLeft);
      }
      requestAnimationFrame(() => {
        syncing = false;
      });
    };
  wrapper.append(left, right);
  return wrapper;
}
