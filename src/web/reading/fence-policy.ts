export function isDiagramFence(info: string) {
  return /^mermaid(?:\s|$)/iu.test(info.trimStart());
}
