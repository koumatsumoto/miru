import { exceedsDiffLineLimit } from "@koumatsumoto/miru-diff";
import type { DiffPart } from "@koumatsumoto/miru-diff";
import { compareLines } from "./reading/worker-client";

type InlineLines = NonNullable<DiffPart["inline"]>;

function sourceLines(value: string) {
  const lines = value.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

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
  function block(pane: HTMLElement, text: string, numbers: string, kind: string, hunk?: number) {
    const line = document.createElement("div");
    line.className = `diff-line ${kind}`;
    const gutter = document.createElement("span");
    gutter.textContent = numbers;
    gutter.className = "line-number";
    const code = document.createElement("span");
    code.textContent = text;
    line.append(gutter, code);
    if (hunk !== undefined) line.setAttribute("data-diff-hunk", String(hunk));
    pane.append(line);
    return code;
  }
  if (exceedsDiffLineLimit(before, after)) {
    const message = document.createElement("p");
    message.className = "message";
    message.textContent =
      "行数が多すぎます（前後の合計3万行まで）。専用の差分ツールを使ってください。";
    return message;
  }
  const comparison = await compare(before, after);
  // A worker failure is retryable, not a completed view like a documented limit.
  if (comparison.status === "unavailable")
    throw new Error("差分を計算できませんでした。「差分」を選び直してください。");
  if (comparison.status === "limit") {
    const message = document.createElement("p");
    message.className = "message";
    message.textContent =
      "この差分は複雑すぎるため表示できません。専用の差分ツールを使ってください。";
    return message;
  }
  let hunk = 0;
  function changedBlock(
    pane: HTMLElement,
    lines: string[],
    kind: "removed" | "added",
    inline: InlineLines = [],
  ) {
    if (!lines.length) return;
    // The numbered gutter gives blank source lines their height without changing copied text.
    const text = lines.join("\n");
    const numbers = lines.map(() => String(kind === "removed" ? oldLine++ : newLine++)).join("\n");
    const code = block(pane, text, numbers, kind, hunk);
    if (!inline.some(({ ranges }) => ranges.length)) return;
    // Contiguous text shares a text node, including newlines. Create elements only
    // for changed ranges so large blocks keep their compact DOM and native selection.
    code.textContent = "";
    let start = 0;
    let cursor = 0;
    for (const [index, { ranges }] of inline.entries()) {
      for (const { from, to } of ranges) {
        if (start + from > cursor) code.append(text.slice(cursor, start + from));
        const change = document.createElement("span");
        change.className = "diff-inline";
        change.textContent = text.slice(start + from, start + to);
        code.append(change);
        cursor = start + to;
      }
      start += lines[index].length + 1;
    }
    if (cursor < text.length) code.append(text.slice(cursor));
  }
  function gap(pane: HTMLElement, count: number) {
    if (count) block(pane, " \n".repeat(count - 1) + " ", "", "gap", hunk);
  }
  function changedRun(removed?: DiffPart, added?: DiffPart) {
    hunk++;
    const old = sourceLines(removed?.value ?? "");
    const next = sourceLines(added?.value ?? "");
    const oldInline = removed?.inline ?? [];
    const newInline = added?.inline ?? [];
    let oldStart = 0;
    let newStart = 0;
    function unpaired(oldEnd: number, newEnd: number) {
      changedBlock(left, old.slice(oldStart, oldEnd), "removed");
      gap(right, oldEnd - oldStart);
      gap(left, newEnd - newStart);
      changedBlock(right, next.slice(newStart, newEnd), "added");
    }
    // The package returns matched lines in ascending order on both sides.
    // Keep consecutive matches together and add gaps only between groups.
    for (let index = 0; index < oldInline.length;) {
      const oldMatch = oldInline[index].line;
      const newMatch = newInline[index].line;
      unpaired(oldMatch, newMatch);
      let end = index + 1;
      while (
        end < oldInline.length &&
        oldInline[end].line === oldMatch + end - index &&
        newInline[end].line === newMatch + end - index
      )
        end++;
      oldStart = oldMatch + end - index;
      newStart = newMatch + end - index;
      changedBlock(left, old.slice(oldMatch, oldStart), "removed", oldInline.slice(index, end));
      changedBlock(right, next.slice(newMatch, newStart), "added", newInline.slice(index, end));
      index = end;
    }
    unpaired(old.length, next.length);
  }
  const { parts } = comparison;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part.removed) {
      const added = parts[index + 1]?.added ? parts[++index] : undefined;
      changedRun(part, added);
    } else if (part.added) {
      changedRun(undefined, part);
    } else {
      const lines = sourceLines(part.value);
      if (!lines.length) continue;
      const text = lines.join("\n");
      block(left, text, lines.map(() => String(oldLine++)).join("\n"), "");
      block(right, text, lines.map(() => String(newLine++)).join("\n"), "");
    }
  }
  if (!before && !after) {
    block(left, "（空）", "", "");
    block(right, "（空）", "", "");
  }
  // A scroll event describes both axes. Ignore only the coordinate mirrored
  // onto this pane, not a simultaneous independent movement on its other axis.
  const leftPosition = { top: 0, x: 0 };
  const rightPosition = { top: 0, x: 0 };
  for (const [source, target, own, peer] of [
    [left, right, leftPosition, rightPosition],
    [right, left, rightPosition, leftPosition],
  ] as const)
    source.onscroll = () => {
      if (source.scrollTop !== own.top) {
        own.top = source.scrollTop;
        target.scrollTop = own.top;
        peer.top = target.scrollTop;
      }
      if (source.scrollLeft !== own.x) {
        own.x = source.scrollLeft;
        target.scrollLeft = own.x;
        // The narrower side may clamp the requested movement.
        peer.x = target.scrollLeft;
      }
    };
  wrapper.append(left, right);
  return wrapper;
}
