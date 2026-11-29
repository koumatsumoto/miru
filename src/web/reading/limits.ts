export const syntaxLimits = {
  block: 32_000,
  total: 64_000,
  lines: 800,
  line: 1_000,
  blocks: 24,
  tokens: 12_000,
};
export function isHighlightable(source: string) {
  if (!source || source.length > syntaxLimits.block) return false;
  const lines = source.split(/\r\n|[\r\n]/u, syntaxLimits.lines + 1);
  return (
    lines.length <= syntaxLimits.lines && lines.every((line) => line.length <= syntaxLimits.line)
  );
}
