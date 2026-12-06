import {
  type Block,
  type Definition,
  type Inline,
  type ListItem,
  type TableCell,
  type Mark,
  type Node,
  type ParseOptions,
  type DocumentNode,
  MarkdownLimitError,
} from "./ast.ts";
import { unescape } from "./characters.ts";
import {
  gfmTagSyntax,
  tagFilterMetadata,
  tableAlignment,
  tableCellInline,
  tableRow,
} from "./gfm.ts";
import { parseInlines } from "./inlines.ts";
import {
  indent,
  lineContentRanges,
  lineRange,
  linesOf,
  mapped,
  originalRanges,
  removeIndent,
  sliceLine,
  sourceOffset,
  trimIndent,
  trimLineEnd,
  type Line,
} from "./lines.ts";
import { definitionAt, startsDefinition } from "./references.ts";

const blank = (line: Line) => /^[ \t]*$/u.test(line.text);
const thematic = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const quote = /^[ \t]*>/u;
const heading = /^[ \t]*(#{1,6})(?:[ \t]+|$)/u;
const fence = /^[ \t]*(\x60{3,}|~{3,})(.*)$/su;
const fenceEnd = /^[ \t]*(\x60+|~+)[ \t]*$/u;
const list = /^[ \t]*([-+*]|\d{1,9}[.)])(?=[ \t]|$)/u;
const setext = /^[ \t]*(=+|-+)[ \t]*$/u;
const blockTags = new Set(
  `address article aside base basefont blockquote body caption center col colgroup dd details dialog
dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr
html iframe legend li link main menu menuitem nav noframes ol optgroup option p param section summary
table tbody td tfoot th thead title tr track ul`.split(/\s+/u),
);
const tagName = /^<\/?[A-Za-z][A-Za-z0-9-]*(?=[ \t]|\/?>|$)/u;
const standaloneTag =
  /^(?:<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>|<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>\x60]+|"[^"]*"|'[^']*'))?)*[ \t]*\/?>)[ \t]*$/u;

function htmlBlock(text: string, gfm: boolean): { end?: RegExp; paragraph: boolean } | undefined {
  if (!text.startsWith("<")) return;
  if (text.startsWith("<!--")) return { end: /-->/u, paragraph: true };
  if (text.startsWith("<?")) return { end: /\?>/u, paragraph: true };
  if ((gfm ? /^<![A-Z]/u : /^<![A-Za-z]/u).test(text)) return { end: />/u, paragraph: true };
  if (text.startsWith("<![CDATA[")) return { end: /\]\]>/u, paragraph: true };

  // GFM 0.29 also accepts form feed and vertical tab as tag whitespace.
  // Normalize only for classification: raw value and source ranges still use the original text.
  const syntax = gfm ? gfmTagSyntax(text) : text;
  const tag = tagName.exec(syntax);
  if (!tag) return;
  const closing = syntax[1] === "/";
  const name = tag[0].slice(closing ? 2 : 1).toLowerCase();
  const raw =
    name === "pre" || name === "script" || name === "style" || (!gfm && name === "textarea");
  if (raw && !closing) {
    if (syntax[tag[0].length] === "/") return;
    return {
      end: gfm ? /<\/(?:pre|script|style)>/i : /<\/(?:pre|script|style|textarea)>/i,
      paragraph: true,
    };
  }
  if (blockTags.has(name) || name === (gfm ? "source" : "search")) return { paragraph: true };
  if (standaloneTag.test(syntax)) return { paragraph: false };
  return undefined;
}
// Container prefixes can leave a literal tab representing fewer than four
// columns. Check indentation separately and keep regex indices in source units.
function matchBlock(line: Line, pattern: RegExp) {
  return indent(line) < 4 ? pattern.exec(line.text) : null;
}
function fenceAt(line: Line) {
  const m = fence.exec(line.text);
  return m && !(m[1][0] === "\x60" && m[2].includes("\x60")) ? m : undefined;
}
function fenceCloseAt(line: Line, opener: string) {
  const closing = matchBlock(line, fenceEnd)?.[1];
  return closing && closing[0] === opener[0] && closing.length >= opener.length
    ? closing
    : undefined;
}
function tableStart(header: Line, delimiter?: Line, requirePipe = false) {
  if (!delimiter || delimiter.lazy || indent(delimiter) >= 4 || setext.test(delimiter.text)) return;
  // A leading list marker (e.g. "- | ---") opens a list before the GFM table extension.
  if (list.test(delimiter.text)) return;
  const align = tableAlignment(delimiter);
  if (!align) return;
  const { cells, pipes } = tableRow(header);
  // Either line can disambiguate an explicit table that follows prose. The
  // validated alignment line cannot contain an escaped pipe.
  return cells.length === align.length &&
    (!requirePipe || pipes.length || delimiter.text.includes("|"))
    ? align
    : undefined;
}
function infoForList(line: Line) {
  const columns = indent(line);
  if (columns >= 4) return;
  const found = list.exec(line.text);
  if (!found) return;
  const marker = found[1];
  const markStart = found[0].length - marker.length;
  const rest = sliceLine(line, found[0].length);
  const empty = blank(rest);
  const offset = indent(rest);
  const padding = empty || offset > 4 ? 1 : offset;
  return {
    content: removeIndent(rest, padding),
    markStart,
    markEnd: found[0].length,
    marker: marker.at(-1)!,
    ordered: marker.length > 1,
    start: marker.length > 1 ? Number(marker.slice(0, -1)) : 1,
    width: columns + marker.length + padding,
    empty,
  };
}

// A blank line may belong to a fence at the end of a nested list.
function endsAtFencedCode(block: Block | undefined, end: number) {
  while (block?.kind === "list") block = block.children.at(-1)?.children.at(-1);
  return block?.kind === "codeBlock" && block.form === "fenced" && block.range.to === end;
}

export function parseMarkdown(source: string, options: ParseOptions): DocumentNode {
  const { limits } = options;
  if (limits && (Number.isNaN(limits.maxNodes) || Number.isNaN(limits.maxDepth)))
    throw new MarkdownLimitError("Markdown limits must not be NaN");
  const gfm = options.dialect === "gfm";
  const tagFilter = gfm && options.tagFilter !== false;
  const definitions = new Map<string, Definition>();
  const pending: Array<{ lines: Line[]; children: Inline[]; table?: boolean }> = [];
  let count = 1;
  function use(depth: number) {
    if (options.limits && (++count > options.limits.maxNodes || depth > options.limits.maxDepth))
      throw new MarkdownLimitError("Markdown limit exceeded");
  }
  function mark(line: Line, role: Mark["role"], from: number, to: number): Mark {
    return { role, range: { from: sourceOffset(line, from), to: sourceOffset(line, to) } };
  }
  const interrupts = (line: Line, allowList = true) => {
    if (indent(line) > 3) return false;
    const text = trimIndent(line.text);
    if (
      quote.test(line.text) ||
      heading.test(line.text) ||
      fenceAt(line) ||
      thematic.test(text) ||
      htmlBlock(text, gfm)?.paragraph
    )
      return true;
    const item = allowList && infoForList(line);
    return !!item && !item.empty && (!item.ordered || item.start === 1);
  };
  // Without its container prefix, a list marker starts a new block rather than
  // interrupting a paragraph in the old container (including non-1 and empty items).
  const canBeLazy = (line: Line) => !blank(line) && !interrupts(line, false) && !infoForList(line);
  function tableEndsAtDefinition(lines: Line[], at: number) {
    const line = lines[at];
    // Structural pipes stay in the table, including in definition-shaped rows.
    if (!trimIndent(line.text).startsWith("[") || tableRow(line).pipes.length) return false;
    // Reference labels and their destinations can extend onto following lines.
    // Only look within the same container before the next independent block.
    function* continuation() {
      for (let i = at + 1; i < lines.length; i++) {
        const next = lines[i];
        if (
          next.lazy ||
          blank(next) ||
          tableRow(next).pipes.length ||
          matchBlock(next, setext) ||
          interrupts(next)
        )
          break;
        yield next.text;
      }
    }
    return startsDefinition(line.text, continuation(), gfm);
  }
  type ContainerPrefix = { kind: "quote" } | { kind: "list"; width: number; empty: boolean };
  function quoteContent(line: Line) {
    const marker = matchBlock(line, quote);
    return marker ? removeIndent(sliceLine(line, marker[0].length), 1) : undefined;
  }
  function continueContainer(line: Line, prefix: ContainerPrefix) {
    if (prefix.kind === "quote") return quoteContent(line);
    // A later blank may continue an item with less than its indentation.
    if (blank(line)) return prefix.empty ? undefined : removeIndent(line, prefix.width);
    if (indent(line) < prefix.width) return undefined;
    prefix.empty = false;
    return removeIndent(line, prefix.width);
  }
  function blocks(lines: Line[], depth: number): { children: Block[]; consumed: number } {
    if (options.limits && depth > options.limits.maxDepth)
      throw new MarkdownLimitError("Markdown depth exceeded");
    const out: Block[] = [];
    function add<T extends Block>(node: T) {
      use(depth);
      out.push(node);
      return node;
    }
    function body(node: { children: Inline[] }, paragraph: Line[], table = false) {
      pending.push({ lines: paragraph, children: node.children, table });
    }
    function makeCode(
      raw: Line[],
      bodyLines: Line[],
      node: Omit<
        Extract<Block, { kind: "codeBlock" }>,
        keyof Node | "kind" | "value" | "sourceMap"
      >,
      marks: Mark[] = [],
    ) {
      return add({
        kind: "codeBlock",
        range: lineRange(raw),
        marks,
        ...node,
        ...mapped(bodyLines, true),
      });
    }
    function paragraphWithDefinitions(original: Line[]) {
      if (!trimIndent(original[0].text).startsWith("[")) return original;
      const { value, sourceMap } = mapped(original);
      let start = 0;
      let offset = 0;
      while (start < original.length) {
        // Missing container markers leave the lazy line's indentation in the paragraph.
        // Indented text cannot start another leading definition there.
        if (original[start].lazy && indent(original[start]) > 0) break;
        const hit = definitionAt(value, offset, gfm);
        if (!hit) break;
        let end = start;
        do {
          offset += original[end++].text.length + 1;
        } while (offset < hit.end);
        const node: Definition = {
          kind: "definition",
          label: hit.label,
          destination: hit.destination,
          title: hit.title,
          range: { from: original[start].start, to: original[end - 1].after },
          marks: originalRanges(sourceMap, hit.labelFrom, hit.labelTo).map((range) => ({
            role: "referenceLabel",
            range,
          })),
        };
        if (!definitions.has(hit.label)) definitions.set(hit.label, node);
        add(node);
        start = end;
      }
      return original.slice(start);
    }
    function trackParagraph() {
      const containers: ContainerPrefix[] = [];
      let state:
        | { kind: "fence"; opener: string }
        | { kind: "html"; end: RegExp | undefined }
        | undefined;
      let paragraph = false;
      return (line: Line) => {
        let last = line;
        let matched = 0;
        for (const prefix of containers) {
          const child = continueContainer(last, prefix);
          if (!child) break;
          last = child;
          matched++;
        }

        if (matched < containers.length) {
          if (paragraph && canBeLazy(last)) return true;
          // Only a paragraph can cross a missing container prefix.
          containers.length = matched;
          state = undefined;
          paragraph = false;
        }
        if (state) {
          const closed =
            state.kind === "fence"
              ? fenceCloseAt(last, state.opener) !== undefined
              : state.end
                ? state.end.test(last.text)
                : blank(last);
          if (closed) state = undefined;
          return false;
        }

        for (let depth = matched; depth < 128; depth++) {
          const quoted = quoteContent(last);
          if (quoted) {
            containers.push({ kind: "quote" });
            last = quoted;
          } else {
            const listed = infoForList(last);
            if (
              !listed ||
              thematic.test(trimIndent(last.text)) ||
              (paragraph && (listed.empty || (listed.ordered && listed.start !== 1)))
            )
              break;
            containers.push({ kind: "list", width: listed.width, empty: listed.empty });
            last = listed.content;
          }
          paragraph = false;
        }
        if (blank(last)) return (paragraph = false);
        if (indent(last) >= 4) return paragraph;
        const fence = fenceAt(last);
        if (fence) {
          state = { kind: "fence", opener: fence[1] };
          return (paragraph = false);
        }
        const raw = htmlBlock(trimIndent(last.text), gfm);
        if (raw && (!paragraph || raw.paragraph)) {
          if (!raw.end?.test(last.text)) state = { kind: "html", end: raw.end };
          return (paragraph = false);
        }
        // An underline ends a paragraph only if there is a paragraph to underline.
        paragraph = !interrupts(last) && !(paragraph && setext.test(last.text));
        return paragraph;
      };
    }
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      // A lazy continuation can extend a paragraph, but cannot start a block.
      if (line.lazy) break;
      if (blank(line)) {
        i++;
        continue;
      }
      const start = i;
      const spaces = indent(line);
      const text = trimIndent(line.text);
      if (spaces >= 4) {
        const code: Line[] = [];
        let end = i;
        while (
          end < lines.length &&
          !lines[end].lazy &&
          (blank(lines[end]) || indent(lines[end]) >= 4)
        ) {
          code.push(removeIndent(lines[end++], 4));
        }
        while (code.length > 1 && blank(code.at(-1)!)) {
          code.pop();
          end--;
        }
        // A nonblank opening line always keeps at least one line in the block.
        makeCode(lines.slice(i, end), code, { form: "indented", info: "" });
        i = end;
        continue;
      }
      const f = fenceAt(line);
      if (f) {
        const sequence = f[1];
        const base = line.text.indexOf(sequence);
        const infoText = trimIndent(f[2]);
        const info = trimLineEnd(infoText);
        const infoStart = base + sequence.length + f[2].length - infoText.length;
        const marks = [mark(line, "fenceMarker", base, base + sequence.length)];
        if (info) marks.push(mark(line, "fenceInfo", infoStart, infoStart + info.length));
        const code: Line[] = [];
        i++;
        while (i < lines.length && !lines[i].lazy) {
          const l = lines[i++];
          const ending = fenceCloseAt(l, sequence);
          if (ending) {
            const markerStart = l.text.indexOf(sequence[0]);
            marks.push(mark(l, "fenceMarker", markerStart, markerStart + ending.length));
            break;
          }
          code.push(removeIndent(l, spaces));
        }
        makeCode(
          lines.slice(start, i),
          code,
          {
            form: "fenced",
            fence: { marker: sequence[0], length: sequence.length },
            info: unescape(info),
          },
          marks,
        );
        continue;
      }
      const h = heading.exec(line.text);
      if (h) {
        const begin = line.text.indexOf("#");
        const startText = h[0].length;
        const withClosing = line.text.slice(startText);
        const closing = /(?:^|[ \t]+)(#+)[ \t]*$/u.exec(withClosing);
        const content = trimLineEnd(withClosing.slice(0, closing?.index));
        const marks = [mark(line, "headingMarker", begin, begin + h[1].length)];
        if (closing) {
          const at = startText + closing.index + closing[0].indexOf("#");
          marks.push(mark(line, "headingMarker", at, at + closing[1].length));
        }
        body(
          add({
            kind: "heading",
            level: h[1].length,
            form: "atx",
            children: [],
            range: lineRange([line]),
            marks,
          }),
          [{ ...sliceLine(line, startText), text: content }],
        );
        i++;
        continue;
      }
      const q = quote.exec(line.text);
      if (q) {
        const content: Line[] = [];
        const marks: Mark[] = [];
        let lazy = false;
        const inParagraph = trackParagraph();
        for (; i < lines.length; i++) {
          const physical = lines[i];
          const prefix = matchBlock(physical, quote);
          if (prefix) {
            marks.push(mark(physical, "quoteMarker", prefix[0].length - 1, prefix[0].length));
            const child = removeIndent(sliceLine(physical, prefix[0].length), 1);
            content.push(child);
            lazy = inParagraph(child);
          } else if (lazy && canBeLazy(physical)) {
            content.push({ ...physical, lazy: true });
          } else break;
        }
        const nested = blocks(content, depth + 1);
        const returned = content.length - nested.consumed;
        i -= returned;
        const range = lineRange(lines.slice(start, i));
        add({
          kind: "blockQuote",
          children: nested.children,
          marks: returned ? marks.filter((mark) => mark.range.from < range.to) : marks,
          range,
        });
        if (returned && lines[i]?.lazy) break;
        continue;
      }
      if (thematic.test(text)) {
        add({ kind: "thematicBreak", marks: [], range: lineRange([line]) });
        i++;
        continue;
      }
      const first = infoForList(line);
      if (first) {
        const children: ListItem[] = [];
        let tight = true;
        let returned = false;
        for (; i < lines.length;) {
          if (lines[i].lazy) break;
          const current = infoForList(lines[i]);
          if (
            !current ||
            current.marker !== first.marker ||
            current.ordered !== first.ordered ||
            thematic.test(trimIndent(lines[i].text))
          )
            break;
          const itemStart = i;
          const itemLine = lines[i++];
          const content = [current.content];
          const inParagraph = trackParagraph();
          let lazy = inParagraph(current.content);
          let endedWithBlank = false;
          while (i < lines.length) {
            const candidate = lines[i];
            if (blank(candidate)) {
              if (content.length === 1 && blank(content[0])) {
                endedWithBlank = true;
                while (i < lines.length && blank(lines[i])) i++;
                break;
              }
              // List padding is not code, even on a line containing only whitespace.
              const child = removeIndent(candidate, current.width);
              endedWithBlank = true;
              lazy = inParagraph(child);
              content.push(child);
              i++;
              continue;
            }
            if (!candidate.lazy && indent(candidate) >= current.width) {
              const child = removeIndent(candidate, current.width);
              content.push(child);
              i++;
              lazy = inParagraph(child);
              endedWithBlank = false;
              continue;
            }
            if (lazy && canBeLazy(candidate)) {
              content.push({ ...candidate, lazy: true });
              i++;
              continue;
            }
            break;
          }
          const firstBody = pending.length;
          const nested = blocks(content, depth + 1);
          if (nested.consumed < content.length) {
            i -= content.length - nested.consumed;
            content.length = nested.consumed;
            endedWithBlank = content.length > 0 && blank(content.at(-1)!);
            returned = true;
          }
          const itemNodes = nested.children;
          const marks = [mark(itemLine, "listMarker", current.markStart, current.markEnd)];
          let task: ListItem["task"] = null;
          // A list marker can occupy its own line. Inspect the first paragraph's
          // actual source, not the line that opened the item. Bodies are queued in block order.
          if (gfm && itemNodes[0]?.kind === "paragraph") {
            const entry = pending[firstBody];
            const head = entry.lines[0];
            const match = /^[ \t]*\[([ \t\v\fxX])\][ \t\v\f]+/u.exec(head.text);
            if (match) {
              task = /[xX]/u.test(match[1]) ? "checked" : "unchecked";
              entry.lines[0] = sliceLine(head, match[0].length);
              const at = head.text.indexOf("[");
              marks.push(mark(head, "taskMarker", at, at + 3));
            }
          }
          // Leading definitions are hidden; spacing after visible blocks still matters.
          let firstVisible = 0;
          while (itemNodes[firstVisible]?.kind === "definition") firstVisible++;
          for (let j = firstVisible + 1; j < itemNodes.length; j++) {
            const previous = itemNodes[j - 1];
            const boundary = previous.range.to;
            const gap = content.find(
              (line) =>
                line.start >= boundary && line.after <= itemNodes[j].range.from && blank(line),
            );
            if (
              gap ||
              (content.some((line) => blank(line) && line.after === boundary) &&
                !endsAtFencedCode(previous, boundary))
            )
              tight = false;
          }
          const next = lines[i] && infoForList(lines[i]);
          if (
            endedWithBlank &&
            next &&
            next.marker === first.marker &&
            next.ordered === first.ordered &&
            !thematic.test(trimIndent(lines[i].text)) &&
            !endsAtFencedCode(itemNodes.at(-1), content.at(-1)!.after)
          )
            tight = false;
          use(depth + 1);
          children.push({
            kind: "listItem",
            range: lineRange(lines.slice(itemStart, i)),
            children: itemNodes,
            task,
            marks,
          });
          if (returned) break;
        }
        add({
          kind: "list",
          ordered: first.ordered,
          start: first.start,
          tight,
          children,
          range: lineRange(lines.slice(start, i)),
          marks: [],
        });
        if (returned && lines[i]?.lazy) break;
        continue;
      }
      const raw = htmlBlock(text, gfm);
      if (raw) {
        do {
          const candidate = lines[i++];
          if (raw.end?.test(candidate.text)) break;
        } while (i < lines.length && !lines[i].lazy && (raw.end || !blank(lines[i])));
        const selected = lines.slice(start, i);
        const content = mapped(selected, selected.at(-1)!.after > selected.at(-1)!.end);
        add({
          kind: "rawHtml",
          range: lineRange(selected),
          marks: [],
          ...content,
          ...(tagFilter && tagFilterMetadata(content.value)),
        });
        continue;
      }
      let paragraph = [line];
      i++;
      let form: RegExpExecArray | null = null;
      let align;
      while (i < lines.length && !blank(lines[i])) {
        const candidate = lines[i];
        if (!candidate.lazy && (form = matchBlock(candidate, setext))) {
          paragraph = paragraphWithDefinitions(paragraph);
          if (paragraph.length) break;
          // With no heading text left, the apparent underline is prose.
          form = null;
          paragraph = [candidate];
          i++;
          continue;
        }
        const header = paragraph.at(-1)!;
        if (
          gfm &&
          !header.lazy &&
          indent(header) < 4 &&
          (align = tableStart(header, candidate, paragraph.length > 1))
        )
          break;
        if (interrupts(candidate)) break;
        paragraph.push(candidate);
        i++;
      }
      if (align) {
        // An explicit pipe table can start at the last line of a prose group.
        const tableOffset = i - 1;
        const headerLine = paragraph.pop()!;
        const remaining = paragraph.length ? paragraphWithDefinitions(paragraph) : paragraph;
        if (remaining.length)
          body(
            add({ kind: "paragraph", range: lineRange(remaining), marks: [], children: [] }),
            remaining,
          );
        const delimiter = lines[i++];
        const marks: Mark[] = [];
        const recordPipes = (value: Line, pipes: number[]) => {
          for (const at of pipes) marks.push(mark(value, "tablePipe", at, at + 1));
        };
        const makeCells = (value: Line) => {
          const { cells: lineCells, pipes } = tableRow(value);
          recordPipes(value, pipes);
          return Array.from({ length: align!.length }, (_, column) => {
            const cell = lineCells[column];
            use(depth + 1);
            const node = {
              range: cell ? lineRange([cell]) : { from: value.end, to: value.end },
              children: [] as Inline[],
              marks: [],
            };
            if (cell) body(node, [cell], true);
            return node;
          });
        };
        const header = makeCells(headerLine);
        recordPipes(delimiter, tableRow(delimiter).pipes);
        marks.push(mark(delimiter, "tableDelimiter", 0, delimiter.text.length));
        const rows = [];
        // A table is not a paragraph: even an empty list item, a non-1
        // ordered marker, or indented code can start the following block.
        // A reference definition or an explicitly piped header/delimiter can
        // start the next block; a pair of unpiped rows stays in this table.
        // A lone optional pipe has no cell and ends the table too.
        while (
          i < lines.length &&
          !lines[i].lazy &&
          !blank(lines[i]) &&
          !/^[ \t]*\|[ \t\v\f]*$/u.test(lines[i].text) &&
          indent(lines[i]) < 4 &&
          !list.test(lines[i].text) &&
          !interrupts(lines[i], false) &&
          !htmlBlock(trimIndent(lines[i].text), gfm) &&
          !tableEndsAtDefinition(lines, i) &&
          !tableStart(lines[i], lines[i + 1], true)
        )
          rows.push(makeCells(lines[i++]));
        add({
          kind: "table",
          align,
          header,
          rows,
          range: lineRange(lines.slice(tableOffset, i)),
          marks,
        });
        // Only a paragraph can consume a lazy continuation. Let the
        // enclosing quote or list reprocess the line in its own container.
        if (lines[i]?.lazy) break;
        continue;
      }
      const remaining = form ? paragraph : paragraphWithDefinitions(paragraph);
      if (form) {
        const markerLine = lines[i++];
        const at = markerLine.text.indexOf(form[1]);
        body(
          add({
            kind: "heading",
            form: "setext",
            level: form[1][0] === "=" ? 1 : 2,
            children: [],
            range: lineRange([...remaining, markerLine]),
            sourceRanges: lineContentRanges(remaining),
            marks: [mark(markerLine, "headingMarker", at, at + form[1].length)],
          }),
          remaining,
        );
      } else if (remaining.length) {
        body(
          add({ kind: "paragraph", range: lineRange(remaining), marks: [], children: [] }),
          remaining,
        );
      }
    }
    return { children: out, consumed: i };
  }
  const { children } = blocks(linesOf(source), 0);
  for (const job of pending) {
    const trimmed = job.lines.map((line, index) => {
      const start = line.text.length - trimIndent(line.text).length;
      const l = sliceLine(line, start);
      return index === job.lines.length - 1 ? { ...l, text: trimLineEnd(l.text) } : l;
    });
    const input = job.table ? tableCellInline(trimmed[0]) : mapped(trimmed);
    const parsed = parseInlines(
      input.value,
      input.sourceMap,
      definitions,
      gfm,
      options.extendedAutolinks !== false,
      tagFilter,
    );
    for (const child of parsed) job.children.push(child);
  }
  const doc: DocumentNode = {
    kind: "document",
    range: { from: 0, to: source.length },
    marks: [],
    children,
  };
  if (!limits) return doc;
  const stack: [DocumentNode | Block | Inline | ListItem | TableCell, number][] = [[doc, 0]];
  for (let item = stack.pop(), nodes = 0; item; item = stack.pop()) {
    const [node, depth] = item;
    if (++nodes > limits.maxNodes) throw new MarkdownLimitError("Markdown node limit exceeded");
    if (depth > limits.maxDepth) throw new MarkdownLimitError("Markdown depth exceeded");
    if ("children" in node) for (const child of node.children) stack.push([child, depth + 1]);
    if ("rows" in node) {
      for (const cell of node.header) stack.push([cell, depth + 1]);
      for (const row of node.rows) for (const cell of row) stack.push([cell, depth + 1]);
    }
  }
  return doc;
}
