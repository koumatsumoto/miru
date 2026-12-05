import { diagramLimits } from "./limits.ts";
import { noConfiguration } from "./syntax.ts";

type Period = { label: string; events: string[] };
type Section = { label: string | null; periods: Period[] };

export type Timeline = {
  kind: "timeline";
  direction: "LR" | "TD";
  title: string | null;
  sections: Section[];
};

// Reserve Mermaid commands in command form, not words within a label.
const unsupportedControl =
  /^(?:acc(?:Title|Descr)[ \t]*[:{]|direction[ \t]+(?:LR|RL|TD|TB|BT)[ \t]*;?$|(?:classDef|linkStyle|style)[ \t]+\S+[ \t]+[a-z-]+[ \t]*:|class[ \t]+[\w.,-]+[ \t]+[\w.-]+[ \t]*;?$|click[ \t]+\S+[ \t]+(?:"|'|https?:|(?:call|href)[ \t]|[a-z_$][\w$.]*[ \t]*;?$))/iu;

function eventSeparator(line: string, from: number): number {
  for (let index = line.indexOf(":", from); index !== -1; index = line.indexOf(":", index + 1)) {
    // A colon in a URL or time (e.g. 09:30) is text. A terminal
    // standalone colon is an empty event and must not turn into a label.
    if (
      line[index + 1] === " " ||
      line[index + 1] === "\t" ||
      (index === line.length - 1 && (line[index - 1] === " " || line[index - 1] === "\t"))
    )
      return index;
  }
  return -1;
}

// The package entry point bounds the source and supplies original line numbers.
export function parseTimeline(
  direction: Timeline["direction"],
  lines: readonly { text: string; number: number }[],
): Timeline {
  const sections: Section[] = [];
  let section: Section | undefined;
  let period: Period | undefined;
  let title: string | null = null;
  let items = 0;
  let periods = 0;

  function takeItem(number: number) {
    if (items >= diagramLimits.sourceLines)
      throw new Error("Mermaidの項目は200件までです（" + number + "行目）。");
    items++;
  }

  for (const { text, number } of lines) {
    let line = text.trim();
    if (/^%%[ \t]*\{/u.test(line) || line === "---")
      throw new Error(noConfiguration + "（" + number + "行目）");
    if (!line || line.startsWith("%%")) continue;
    const invalid = (): never => {
      throw new Error("対応していないMermaidタイムライン構文です（" + number + "行目）。");
    };

    const heading = /^(?:title|section)(?=[ \t]|$)/iu.exec(line);
    if (heading) {
      const label = line.slice(heading[0].length).trim() || invalid();
      if (heading[0].toLowerCase() === "title") {
        if (title !== null) invalid();
        title = label;
      } else {
        takeItem(number);
        section = { label, periods: [] };
        sections.push(section);
        period = undefined;
      }
      continue;
    }

    const continuation = line.startsWith(":");
    let separator = continuation ? 0 : eventSeparator(line, 0);
    // A hash ends period text, but is literal once an event has begun.
    // Mermaid entity spellings (e.g. #35;) are text, not comments.
    const hash = line.search(/#(?!\w+;)/u);
    if (hash === 0) continue;
    if (hash !== -1 && (separator === -1 || hash < separator)) {
      line = line.slice(0, hash).trimEnd();
      separator = -1;
    }
    if (unsupportedControl.test(line)) invalid();
    if (continuation) {
      if (!period || (line[1] !== " " && line[1] !== "\t")) invalid();
    } else {
      if (
        separator === -1 &&
        line.endsWith(":") &&
        !/(?:^|\s)[A-Za-z][\w+.-]*:\/\/\S+$/u.test(line)
      )
        invalid();
      const label = line.slice(0, separator === -1 ? undefined : separator).trim() || invalid();
      takeItem(number);
      if (!section) {
        section = { label: null, periods: [] };
        sections.push(section);
      }
      period = { label, events: [] };
      section.periods.push(period);
      periods++;
    }

    const current = period ?? invalid();
    for (let start = separator; start !== -1;) {
      const next = eventSeparator(line, start + 1);
      const label = line.slice(start + 1, next === -1 ? undefined : next).trim() || invalid();
      takeItem(number);
      current.events.push(label);
      start = next;
    }
  }

  if (periods === 0) throw new Error("Mermaidに描画する項目がありません。");
  return { kind: "timeline", direction, title, sections };
}
