import type { DependencyFolderKind } from "../../shared/dependency-folders.js";
import type { Entry } from "../../shared/viewer-api";

const dependencyLabels = {
  node: "Node.js の依存フォルダ",
  python: "Python の仮想環境",
  nuget: "NuGet の依存フォルダ",
};
const svgNamespace = "http://www.w3.org/2000/svg";
const iconPaths = {
  chevron: "m6 4 4 4-4 4",
  folder: "M2 4h4l1.5 2H14v7H2Z",
  folderOpen: "M2 12.5V4h4l1.5 2H14v1.5 M2 13l2.2-5.5H15L13 13Z",
  file: "M4 2h5l3 3v9H4Z M9 2v3h3",
  document: "M4 2h5l3 3v9H4Z M9 2v3h3 M6 8h4 M6 11h4",
  code: "m5 5-3 3 3 3 M11 5l3 3-3 3 M9 4l-2 8",
  media: "M2.5 3.5h11v9h-11Z M2.5 11l3-3 2 2 2-2 4 4 M10.5 6h.1",
  link: "M9 5h4v4 M13 5l-5 5 M7 4H3v9h9V9",
  top: "M3 3h10 M8 13V6m-3 3 3-3 3 3",
} as const;
type Icon = keyof typeof iconPaths;
function treeIcon(kind: Icon, className: string) {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", iconPaths[kind]);
  svg.append(path);
  return svg;
}

function fileIcon(entry: Entry): Icon {
  if (entry.directory) return "folder";
  if (entry.symlink) return "link";
  const dot = entry.name.lastIndexOf(".");
  if (dot < 0) return "file";
  const ext = entry.name.slice(dot + 1).toLowerCase();
  if (
    /^(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py[iw]?|rb|rs|go|java|csx?|sh|html|htm|css|jsonc?|ya?ml|toml|xml|sql)$/.test(
      ext,
    )
  )
    return "code";
  if (/^(?:md|markdown|mdown|txt|pdf|csv|tsv|rst)$/.test(ext)) return "document";
  if (/^(?:png|jpe?g|gif|svg|webp|avif|bmp|ico)$/.test(ext)) return "media";
  return "file";
}

export function createExplorerRowView(
  entry: Entry & { displayPath?: string },
  depth: number,
  dependency: DependencyFolderKind | undefined,
  openAsTop: () => void,
) {
  const group = document.createElement("div");
  group.className = "tree-group";
  const button = document.createElement("button");
  button.className = entry.directory ? "tree-entry" : "tree-entry tree-file";
  if (entry.directory) button.setAttribute("aria-expanded", "false");
  const kind = fileIcon(entry);
  const icon = treeIcon(kind, `tree-icon tree-icon-${kind}`);
  if (dependency) {
    const badge = document.createElementNS(svgNamespace, "path");
    badge.setAttribute("class", "tree-package-badge");
    badge.setAttribute(
      "d",
      "m8.5 9 3.25-1.75L15 9v4l-3.25 1.75L8.5 13Z M8.5 9l3.25 1.75L15 9 M11.75 10.75v4",
    );
    icon.append(badge);
  }
  const name = document.createElement("span");
  name.className = "tree-label";
  const label = entry.displayPath ?? entry.name;
  name.textContent = label;
  name.title = label;
  button.style.setProperty("--tree-depth", String(depth));
  if (entry.directory) button.append(treeIcon("chevron", "tree-chevron"));
  button.append(icon, name);
  let topButton: HTMLButtonElement | undefined;
  const row = entry.directory ? document.createElement("div") : group;
  if (entry.directory) {
    row.className = "tree-folder-row";
    group.append(row);
    topButton = document.createElement("button");
    topButton.type = "button";
    topButton.className = "icon-button tree-top-button";
    topButton.title = "このフォルダをトップにして表示する";
    topButton.setAttribute("aria-label", `「${label}」をトップにして表示する`);
    topButton.append(treeIcon("top", "tree-icon"));
    topButton.onclick = openAsTop;
  }
  let dot: HTMLElement | undefined;
  function decorate() {
    button.classList.toggle("dependency-folder", Boolean(dependency && !entry.deleted));
    button.classList.toggle("ignored-folder", Boolean(entry.ignored && !entry.deleted));
    button.classList.toggle("changed", entry.changed);
    button.classList.toggle("deleted", entry.deleted);
    const moveFocus = entry.deleted && document.activeElement === topButton;
    if (topButton) topButton.hidden = entry.deleted;
    const statuses = [
      entry.deleted ? "削除済み" : "",
      entry.symlink ? "シンボリックリンク" : "",
      dependency && !entry.deleted ? dependencyLabels[dependency] : "",
      entry.ignored && !entry.deleted ? "Gitで無視" : "",
      entry.changed ? "Gitの変更あり" : "",
    ].filter(Boolean);
    button.setAttribute("aria-label", [label, ...statuses].join(" · "));
    if (moveFocus) button.focus({ preventScroll: true });
    if (entry.changed && !dot) {
      dot = document.createElement("span");
      dot.className = "change-dot";
      dot.setAttribute("aria-hidden", "true");
      button.append(dot);
    } else if (!entry.changed && dot) {
      dot.remove();
      dot = undefined;
    }
  }
  return {
    group,
    button,
    topButton,
    decorate,
    mount(container: HTMLElement, before: HTMLElement | null) {
      decorate();
      row.append(button);
      if (topButton) row.append(topButton);
      container.insertBefore(group, before);
    },
    setExpanded(open: boolean) {
      icon.querySelector("path")?.setAttribute("d", open ? iconPaths.folderOpen : iconPaths.folder);
      button.setAttribute("aria-expanded", String(open));
    },
  };
}
