type Direction = "previous" | "next";
type ChangedFiles = {
  availability(): Record<Direction, boolean>;
  move(direction: Direction): void;
};

function group(label: string) {
  const element = document.createElement("div");
  element.className = "diff-navigation";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", label);
  return element;
}
function control(label: string, onClick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.onclick = () => {
    // Keep native keyboard activation and retain focus when a boundary is
    // reached. Unlike disabled, aria-disabled does not blur that button.
    if (button.getAttribute("aria-disabled") === "false") onClick();
  };
  return button;
}
function enable(button: HTMLButtonElement, enabled: boolean) {
  button.setAttribute("aria-disabled", String(!enabled));
}

export function bindDiffNavigation(
  options: HTMLElement,
  content: HTMLElement,
  tree: HTMLElement,
  changedFiles: ChangedFiles,
) {
  const changes = group("ファイル内の変更");
  const files = group("ツリーに表示中の変更ファイル");
  const previousHunk = control("前の変更", () => moveHunk(-1));
  const nextHunk = control("次の変更", () => moveHunk(1));
  const previousFile = control("前の変更ファイル", () => changedFiles.move("previous"));
  const nextFile = control("次の変更ファイル", () => changedFiles.move("next"));
  const position = document.createElement("span");
  position.className = "diff-navigation-status";
  position.setAttribute("role", "status");
  position.setAttribute("aria-atomic", "true");
  changes.append(previousHunk, position, nextHunk);
  files.append(previousFile, nextFile);
  options.append(changes, files);

  let grid: HTMLElement | null = null;
  let hunks: HTMLElement[][] = [];
  let current = -1;

  function presentHunks() {
    const label = content.hasAttribute("aria-busy")
      ? "読み込み中"
      : !grid
        ? "変更位置を表示できません"
        : !hunks.length
          ? "本文の変更なし"
          : `${current < 0 ? "–" : current + 1} / ${hunks.length}`;
    if (position.textContent !== label) position.textContent = label;
    enable(previousHunk, current > 0);
    enable(nextHunk, current + 1 < hunks.length);
  }
  function updateHunks() {
    const activeGrid =
      options.hidden || content.hasAttribute("aria-busy")
        ? null
        : content.querySelector<HTMLElement>(".diff-grid");
    if (activeGrid !== grid) {
      grid = activeGrid;
      current = -1;
      const byNumber = new Map<string, HTMLElement[]>();
      for (const row of grid?.querySelectorAll<HTMLElement>("[data-diff-hunk]") ?? []) {
        const number = row.getAttribute("data-diff-hunk");
        if (number === null) continue;
        const rows = byNumber.get(number);
        if (rows) rows.push(row);
        else byNumber.set(number, [row]);
      }
      hunks = [...byNumber.values()];
    }
    if (!options.hidden) presentHunks();
  }
  function moveHunk(step: -1 | 1) {
    if (!grid?.isConnected || content.hasAttribute("aria-busy")) return;
    const index = current + step;
    const selected = hunks[index];
    if (!selected) return;
    for (const row of hunks[current] ?? []) row.removeAttribute("data-current-hunk");
    current = index;
    for (const row of selected) row.setAttribute("data-current-hunk", "");
    for (const pane of grid.querySelectorAll<HTMLElement>(".diff-side")) {
      const first = selected.find((row) => row.parentElement === pane);
      if (first)
        pane.scrollTop +=
          first.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          (pane.firstElementChild?.getBoundingClientRect().height ?? 0);
    }
    presentHunks();
  }
  function updateFiles() {
    if (options.hidden) return;
    const { previous, next } = changedFiles.availability();
    enable(previousFile, previous);
    enable(nextFile, next);
  }

  // The file pane already cancels stale results. Its committed DOM and the
  // Explorer's current rows are the inputs; navigation starts no new scans.
  const hunksObserver = new MutationObserver(updateHunks);
  hunksObserver.observe(options, { attributes: true, attributeFilter: ["hidden"] });
  hunksObserver.observe(content, {
    childList: true,
    attributes: true,
    attributeFilter: ["aria-busy"],
  });
  const filesObserver = new MutationObserver(updateFiles);
  filesObserver.observe(options, { attributes: true, attributeFilter: ["hidden"] });
  filesObserver.observe(tree, {
    childList: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "aria-current"],
    subtree: true,
  });
  updateHunks();
  updateFiles();
}
