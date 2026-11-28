export function isDiagramFence(info: string) {
  return info.trim().split(/\s/u, 1)[0].toLowerCase() === "mermaid";
}
