import type { CodeBlock } from "@koumatsumoto/miru-markdown";

export function displayCode(block: CodeBlock, source: string) {
  return block.sourceMap
    .map(({ from, to, valueFrom, valueTo }) => {
      if (from === to) return "";
      const value = block.value.slice(valueFrom, valueTo);
      return /^ *$/u.test(value) && valueTo - valueFrom !== to - from
        ? value
        : value === " " && source[from] === "\t"
          ? value
          : source.slice(from, to);
    })
    .join("");
}

export function fenceInfo(info: string) {
  return info.trim().split(/\s/u, 1)[0].toLowerCase();
}
