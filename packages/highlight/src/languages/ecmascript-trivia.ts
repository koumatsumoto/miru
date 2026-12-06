export const lineTerminator = /[\r\n\u2028\u2029]/u;

export function lineCommentEnd(source: string, at: number) {
  while (at < source.length && !lineTerminator.test(source.charAt(at))) at++;
  return at;
}

export function commentEnd(source: string, start: number) {
  if (source.startsWith("/*", start)) {
    const end = source.indexOf("*/", start + 2);
    return end < 0 ? source.length : end + 2;
  }
  if (source.startsWith("//", start)) return lineCommentEnd(source, start + 2);
  return undefined;
}

export function skipTrivia(
  source: string,
  start: number,
  onComment?: (from: number, to: number) => void,
): number {
  let at = start;
  while (at < source.length) {
    if (/\s/u.test(source.charAt(at))) at++;
    else {
      const end = commentEnd(source, at);
      if (end === undefined) break;
      onComment?.(at, end);
      at = end;
    }
  }
  return at;
}
