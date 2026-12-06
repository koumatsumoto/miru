import type { Inline, Mark, Range, SourceSegment } from "./ast.ts";
import { decodeCharacterReferences, escapeable, isPunctuation, whitespace } from "./characters.ts";
import {
  extendedEmailStarts,
  extendedLink,
  webLinkBoundary,
  gfmTagSyntax,
  tagFilterMetadata,
} from "./gfm.ts";
import { originalRanges, subsections } from "./lines.ts";
import { inlineDestination, labelAt, labelKey, type Destination } from "./references.ts";

const html =
  /^(?:<!--(?:>|->|[\s\S]*?-->)|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/[A-Za-z][A-Za-z0-9-]*[ \t\n]*>|<[A-Za-z][A-Za-z0-9-]*(?:[ \t\n]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t\n]*=[ \t\n]*(?:[^ \t\n"'=<>\x60]+|"[^"]*"|'[^']*'))?)*[ \t\n]*\/?>)/u;
const commonmarkDeclaration = /^<![A-Za-z][^>]*>/u;
const gfmDeclaration = /^<![A-Z]+[ \t\n\v\f]+[^>]*>/u;
// The CommonMark URI autolink production excludes ASCII controls and spaces.
const auto =
  // eslint-disable-next-line no-control-regex
  /^<(?:([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^<>\u0000-\u0020\u007f]*)|([a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*))>/u;
interface Delimiter {
  char: string;
  // The rule of three uses the whole source run, even after a pair consumes part of it.
  readonly originalLength: number;
  start: number;
  end: number;
  open: boolean;
  close: boolean;
}
interface Piece {
  node: Inline;
  plain?: boolean;
  delimiter: Delimiter | undefined;
  next: Piece | undefined;
}
interface Bracket {
  at: number;
  content: number;
  image: boolean;
  piece: Piece;
  delimiterIndex: number;
  active: boolean;
  provisionalAutolink: boolean;
}

export function parseInlines(
  source: string,
  map: SourceSegment[],
  definitions: ReadonlyMap<string, Omit<Destination, "end">>,
  gfm: boolean,
  extendedAutolinks: boolean,
  tagFilter: boolean,
): Inline[] {
  const emailStarts = gfm && extendedAutolinks ? extendedEmailStarts(source) : undefined;
  let first: Piece | undefined;
  let last: Piece | undefined;
  const delimiters: Piece[] = [];
  const brackets: Bracket[] = [];
  const bounds = (parts: Range[]): Range => {
    const from = parts[0]?.from ?? map.at(-1)?.to ?? 0;
    return { from, to: parts.at(-1)?.to ?? from };
  };
  const span = (from: number, to: number) => bounds(originalRanges(map, from, to));
  function styledSpan(from: number, to: number) {
    const parts = originalRanges(map, from, to);
    const range = bounds(parts);
    return parts.some((part, i) => i > 0 && part.from > parts[i - 1].to)
      ? { range, sourceRanges: parts }
      : { range };
  }
  const marker = (role: Mark["role"], from: number, to: number): Mark[] =>
    originalRanges(map, from, to).map((range) => ({ role, range }));
  const literal = (from: number, to: number, value = source.slice(from, to)): Inline => ({
    kind: "text",
    value,
    range: span(from, to),
    marks: [],
  });
  function append(node: Inline, delimiter?: Delimiter) {
    const piece: Piece = { node, delimiter, next: undefined };
    if (last) last.next = piece;
    else first = piece;
    last = piece;
    if (delimiter) delimiters.push(piece);
    return piece;
  }
  function appendText(from: number, to: number, value?: string) {
    value ??= source.slice(from, to);
    const node = literal(from, to, value);
    if (last?.plain && last.node.kind === "text" && last.node.range.to === node.range.from) {
      last.node.value += value;
      last.node.range.to = node.range.to;
    } else {
      const piece: Piece = append(node);
      piece.plain = true;
    }
  }
  function nodesBetween(first: Piece | undefined, stop?: Piece) {
    const out: Inline[] = [];
    for (let p = first; p && p !== stop; p = p.next) {
      const curr = p.node;
      if (curr.kind === "text" && !curr.value) continue;
      const prev = out.at(-1);
      if (
        prev?.kind === "text" &&
        curr.kind === "text" &&
        !prev.marks.length &&
        !curr.marks.length &&
        prev.range.to === curr.range.from
      ) {
        prev.value += curr.value;
        prev.range.to = curr.range.to;
      } else out.push(curr);
    }
    return out;
  }
  function emphasis(bottom: number) {
    const floor = new Map<string, number>();
    for (let ci = bottom; ci < delimiters.length; ci++) {
      const closer = delimiters[ci];
      const close = closer.delimiter;
      if (!close?.close) continue;
      const size = close.end - close.start;
      const key = close.char + Number(close.open) + (close.originalLength % 3);
      let oi = ci - 1;
      for (; oi >= Math.max(bottom, floor.get(key) ?? bottom); oi--) {
        const open = delimiters[oi].delimiter;
        if (!open?.open || open.char !== close.char) continue;
        if (
          !(
            (open.close || close.open) &&
            (open.originalLength + close.originalLength) % 3 === 0 &&
            (open.originalLength % 3 !== 0 || close.originalLength % 3 !== 0)
          )
        )
          break;
      }
      if (oi < Math.max(bottom, floor.get(key) ?? bottom)) {
        floor.set(key, ci);
        continue;
      }
      const opener = delimiters[oi];
      const open = opener.delimiter!;
      if (close.char === "~" && open.end - open.start !== size) {
        // A selected unequal GFM pair stays literal, rather than joining more distant runs.
        for (let i = oi; i <= ci; i++) delimiters[i].delimiter = undefined;
        continue;
      }
      const length = close.char === "~" ? size : Math.min(2, size, open.end - open.start);
      const from = open.end - length;
      const to = close.start + length;
      const children = nodesBetween(opener.next, closer);
      const node: Inline = {
        kind: close.char === "~" ? "delete" : length === 2 ? "strong" : "emphasis",
        children,
        ...styledSpan(from, to),
        marks: [
          ...marker("emphasisDelimiter", from, open.end),
          ...marker("emphasisDelimiter", close.start, to),
        ],
      };
      opener.next = { node, delimiter: undefined, next: closer };
      open.end = from;
      close.start = to;
      opener.node = literal(open.start, open.end);
      closer.node = literal(close.start, close.end);
      for (let i = oi + 1; i < ci; i++) delimiters[i].delimiter = undefined;
      if (open.start === open.end) opener.delimiter = undefined;
      if (close.start === close.end) closer.delimiter = undefined;
      else ci--;
    }
    for (let i = bottom; i < delimiters.length; i++) delimiters[i].delimiter = undefined;
    delimiters.length = bottom;
  }
  const tickNext = new Map<number, number>();
  const tickEnds = new Map<number, number>();
  for (const run of [...source.matchAll(/\x60+/gu)].reverse()) {
    const len = run[0].length;
    const next = tickNext.get(len);
    if (next !== undefined) tickEnds.set(run.index, next);
    // An escape can consume the first character of an opening run. Inside a
    // code span the closing run still has its full length.
    const afterEscape = tickNext.get(len - 1);
    if (afterEscape !== undefined) tickEnds.set(run.index + 1, afterEscape);
    tickNext.set(len, run.index);
  }
  let tagSource: string | undefined;
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "\\" && escapeable.test(source[i + 1] ?? "")) {
      appendText(i, i + 2, source[i + 1]);
      i += 2;
      continue;
    }
    if (c === "&") {
      const entity = /^&(?:#[\d]{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/u.exec(
        source.slice(i),
      )?.[0];
      if (entity) {
        appendText(i, i + entity.length, decodeCharacterReferences(entity));
        i += entity.length;
        continue;
      }
    }
    if (c === "\x60") {
      let end = i + 1;
      while (source[end] === c) end++;
      const close = tickEnds.get(i);
      if (close !== undefined) {
        let value = source.slice(end, close).replaceAll("\n", " ");
        if (value.startsWith(" ") && value.endsWith(" ") && /[^ ]/u.test(value))
          value = value.slice(1, -1);
        const next = close + end - i;
        append({
          kind: "codeSpan",
          value,
          ...styledSpan(i, next),
          marks: [...marker("codeDelimiter", i, end), ...marker("codeDelimiter", close, next)],
        });
        i = next;
        continue;
      }
      appendText(i, end);
      i = end;
      continue;
    }
    if (c === "<") {
      const rest = source.slice(i);
      const link = auto.exec(rest);
      if (link) {
        const end = i + link[0].length;
        const value = decodeCharacterReferences(link[1] ?? link[2]);
        append({
          kind: "link",
          ...styledSpan(i, end),
          children: [literal(i + 1, end - 1, value)],
          destination: link[1] === undefined ? "mailto:" + value : value,
          title: null,
          marks: marker("linkLabel", i + 1, end - 1),
        });
        i = end;
        continue;
      }
      tagSource ??= gfm ? gfmTagSyntax(source) : source;
      const tag =
        html.exec(tagSource.slice(i)) ?? (gfm ? gfmDeclaration : commonmarkDeclaration).exec(rest);
      if (
        tag &&
        !(
          gfm &&
          tag[0].startsWith("<!--") &&
          !/^<!--(?!>|->)(?:(?!--)[\s\S])*?(?<!-)-->$/u.test(tag[0])
        )
      ) {
        const value = rest.slice(0, tag[0].length);
        const end = i + value.length;
        append({
          kind: "rawHtml",
          value,
          ...(tagFilter && tagFilterMetadata(value)),
          range: span(i, end),
          marks: [],
          sourceMap: subsections(map, i, end),
        });
        i = end;
        continue;
      }
    }
    if (c === "[" || (c === "!" && source[i + 1] === "[")) {
      const image = c === "!";
      const content = i + (image ? 2 : 1);
      const piece = append(literal(i, content));
      brackets.push({
        at: i,
        content,
        image,
        piece,
        delimiterIndex: delimiters.length,
        active: true,
        provisionalAutolink: false,
      });
      i = content;
      continue;
    }
    if (c === "]" && brackets.length) {
      const b = brackets.pop()!;
      if (b.active) {
        let target = inlineDestination(source, i + 1, gfm);
        if (!target) {
          const next = labelAt(source, i + 1);
          const shortcut = next?.value ? undefined : labelAt(source, b.content - 1);
          const label = next?.value || (shortcut?.end === i + 1 ? shortcut.value : undefined);
          const def = label === undefined ? undefined : definitions.get(labelKey(label, gfm));
          if (def) target = { ...def, end: next?.end ?? i + 1 };
        }
        if (target) {
          emphasis(b.delimiterIndex);
          // A resolved label is inline Markdown, not an extended URL containing its closing
          // bracket. Reparse only the bracket that owns provisional autolinks.
          const children = b.provisionalAutolink
            ? parseInlines(
                source.slice(b.content, i),
                subsections(map, b.content, i),
                definitions,
                gfm,
                false,
                tagFilter,
              )
            : nodesBetween(b.piece.next);
          const marks = [
            ...marker("linkDelimiter", b.at, b.content),
            ...marker("linkLabel", b.content, i),
            ...marker("linkDelimiter", i, i + 1),
          ];
          if (target.end > i + 1) marks.push(...marker("linkDestination", i + 1, target.end));
          b.piece.node = {
            kind: b.image ? "image" : "link",
            ...styledSpan(b.at, target.end),
            children,
            destination: target.destination,
            title: target.title,
            marks,
          };
          b.piece.next = undefined;
          last = b.piece;
          if (!b.image) {
            for (const earlier of brackets) if (!earlier.image) earlier.active = false;
          }
          i = target.end;
          continue;
        }
      }
      // An unresolved bracket stays literal; its contents now belong to the parent.
      const parent = brackets.at(-1);
      if (parent && b.provisionalAutolink) parent.provisionalAutolink = true;
    }
    // A leading underscore can belong to a complete GFM email address, not emphasis.
    if (emailStarts) {
      const bracket = brackets.at(-1);
      const ext = extendedLink(source, i, bracket !== undefined, emailStarts.has(i));
      if (ext) {
        const end = i + ext.text.length;
        if (bracket) bracket.provisionalAutolink = true;
        append({
          kind: "link",
          children: [literal(i, end)],
          ...styledSpan(i, end),
          destination: ext.destination,
          title: null,
          marks: marker("linkLabel", i, end),
        });
        i = end;
        continue;
      }
    }
    if (c === "*" || c === "_" || (gfm && c === "~")) {
      let end = i + 1;
      while (source[end] === c) end++;
      if (c !== "~" || end - i <= 2) {
        const before = Array.from(source.slice(Math.max(0, i - 2), i)).at(-1) ?? " ";
        const after = String.fromCodePoint(source.codePointAt(end) ?? 32);
        const spaceBefore = whitespace.test(before);
        const spaceAfter = whitespace.test(after);
        const punctBefore = isPunctuation(before, gfm);
        const punctAfter = isPunctuation(after, gfm);
        const left = !spaceAfter && (!punctAfter || spaceBefore || punctBefore);
        const right = !spaceBefore && (!punctBefore || spaceAfter || punctAfter);
        append(literal(i, end), {
          char: c,
          originalLength: end - i,
          start: i,
          end,
          open: left && (c !== "_" || !right || punctBefore),
          close: right && (c !== "_" || !left || punctAfter),
        });
      } else appendText(i, end);
      i = end;
      continue;
    }
    if (c === "\n" || (c === "\\" && source[i + 1] === "\n") || c === " " || c === "\t") {
      let end = i;
      while (source[end] === " " || source[end] === "\t") end++;
      const escaped = c === "\\" && source[i + 1] === "\n";
      if (escaped || source[end] === "\n") {
        const next = (escaped ? i + 1 : end) + 1;
        append({
          kind: escaped || source.endsWith("  ", end) ? "hardBreak" : "softBreak",
          range: span(i, next),
          marks: [],
        });
        i = next;
        while (source[i] === " " || source[i] === "\t") i++;
        continue;
      }
      if (end > i) {
        appendText(i, end);
        i = end;
        continue;
      }
    }
    let end = i + (source.codePointAt(i)! > 0xffff ? 2 : 1);
    while (
      end < source.length &&
      !/[\\&\x60<![\]*_~\n \t]/u.test(source[end]) &&
      (!emailStarts || (!webLinkBoundary(source[end - 1]) && !emailStarts.has(end)))
    )
      end++;
    appendText(i, end);
    i = end;
  }
  emphasis(0);
  return nodesBetween(first);
}
