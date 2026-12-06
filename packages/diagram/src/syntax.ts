import { diagramLimits } from "./limits.ts";

const identifier = /[A-Za-z0-9_][A-Za-z0-9_.]*(?:-[A-Za-z0-9_][A-Za-z0-9_.]*)*/y;
export function rejectAt(number: number, reason = "対応していないMermaid構文です"): never {
  throw new Error(reason + "（" + number + "行目）。");
}

export function unsupportedConfiguration(number: number): never {
  return rejectAt(number, "Mermaidの初期化指示・frontmatterには対応していません");
}

// Call only at a position where the diagram grammar permits a comment.
// The same spelling inside a quoted label remains text.
export function diagramComment(text: string, at: number, number: number) {
  if (!text.startsWith("%%", at)) return false;
  if (/^%%[ \t]*\{/u.test(text.slice(at))) unsupportedConfiguration(number);
  return true;
}

export function row(text: string, number: number) {
  let at = 0;
  const invalid = (reason?: string) => rejectAt(number, reason);
  function peek() {
    while (text[at] === " " || text[at] === "\t") at++;
    return text[at];
  }
  function take(value: string) {
    peek();
    if (!text.startsWith(value, at)) return false;
    at += value.length;
    return true;
  }
  function optionalName(pattern = identifier) {
    peek();
    pattern.lastIndex = at;
    const token = pattern.exec(text);
    if (!token) return;
    at = pattern.lastIndex;
    return token[0];
  }
  function name(pattern = identifier) {
    return optionalName(pattern) ?? invalid();
  }
  function spaceAhead() {
    return text[at] === " " || text[at] === "\t";
  }
  function checkpoint() {
    const position = at;
    return () => {
      at = position;
    };
  }
  function end() {
    if (!peek()) return true;
    if (!diagramComment(text, at, number)) return false;
    at = text.length;
    return true;
  }
  function finish() {
    if (!end() && !take(";")) invalid();
  }
  function quoted() {
    if (!take('"')) return invalid();
    let result = "";
    let start = at;
    while (at < text.length) {
      const char = text[at++];
      if (char === '"') return result + text.slice(start, at - 1);
      if (char === "\\" && (text[at] === '"' || text[at] === "\\")) {
        result += text.slice(start, at - 1) + text[at++];
        start = at;
      }
    }
    return invalid();
  }
  // Class and ER fields close at the next delimiter; unlike flowchart
  // labels and sequence messages, a backslash does not escape it.
  function literal(delimiter = '"') {
    if (!take(delimiter)) return invalid();
    const close = text.indexOf(delimiter, at);
    if (close === -1) return invalid();
    const value = text.slice(at, close);
    at = close + 1;
    return value;
  }
  function rest() {
    peek();
    const value = text.slice(at).trimEnd();
    at = text.length;
    return value;
  }
  function plainUntil(delimiter: () => boolean) {
    peek();
    const start = at;
    while (at < text.length && !delimiter()) at++;
    return text.slice(start, at).trim();
  }
  function label(close: string, opener?: string) {
    const start = at;
    const first = peek();
    const compound = close.length > 1;
    // Rich shapes should fall back to source instead of becoming a basic node.
    // A quoted label can still contain these characters.
    if (
      opener &&
      !compound &&
      (["[", "(", "{", "/", "\\"].includes(first ?? "") || (opener === "[" && text[start] === "|"))
    )
      return invalid();
    const content =
      first === '"'
        ? quoted()
        : plainUntil(() =>
            compound
              ? '[](){}|"'.includes(text.charAt(at))
              : text[at] === close || text[at] === opener,
          );
    // Mermaid reserves the adjacent delimiters (-…-) for an elliptical node.
    const ellipse = opener === "(" && text[start] === "-" && at > start + 2 && text[at - 1] === "-";
    if (ellipse || (compound && at === start) || !take(close)) return invalid();
    return content;
  }
  function rejectAttachedMarker() {
    // An adjacent o/x belongs to an unsupported link operator, not to a label or node ID.
    if (text[at] === "o" || text[at] === "x") invalid();
  }
  function takeLine(line: string) {
    if (!take(line)) return false;
    rejectAttachedMarker();
    return true;
  }
  function edgeLabel(arrow: string, line: string, markerMayFollowPrefix: boolean) {
    if (markerMayFollowPrefix) rejectAttachedMarker();
    if (peek() === '"') return quoted();
    const stem = line.slice(0, -1);
    function unsupportedEndMarker() {
      const next = text[at + stem.length];
      return markerMayFollowPrefix && (next === "o" || next === "x") && text.startsWith(stem, at);
    }
    const content = plainUntil(
      () =>
        text[at] === ";" ||
        text.startsWith("%%", at) ||
        text.startsWith(arrow, at) ||
        text.startsWith(line, at) ||
        unsupportedEndMarker(),
    );
    // Do not absorb an unsupported arrow marker or an extra dot into the label.
    if (!content || unsupportedEndMarker() || (line === ".-" && text[at - 1] === "."))
      return invalid();
    return content;
  }
  function alias() {
    return peek() === '"'
      ? quoted()
      : plainUntil(() => text[at] === ";" || text.startsWith("%%", at));
  }
  function message(stopAtComment = false) {
    if (peek() === '"') return quoted();
    // In plain sequence messages Mermaid uses these escapes for the statement
    // separator and its escape prefix. Consume them before splitting statements.
    let result = "";
    let start = at;
    while (at < text.length && text[at] !== ";" && !(stopAtComment && text.startsWith("%%", at))) {
      const code = text[at] === "#" ? text.slice(at + 1, at + 4) : "";
      if (code === "59;" || code === "35;") {
        result += text.slice(start, at) + (code === "59;" ? ";" : "#");
        at += 4;
        start = at;
      } else at++;
    }
    return (result + text.slice(start, at)).trim();
  }
  return {
    number,
    peek,
    take,
    name,
    optionalName,
    literal,
    rest,
    spaceAhead,
    checkpoint,
    end,
    finish,
    label,
    takeLine,
    edgeLabel,
    alias,
    message,
    invalid,
  };
}

export type Row = ReturnType<typeof row>;

export function remember<T extends { id: string }>(
  items: Map<string, T>,
  item: NoInfer<T>,
  explicit: boolean,
  number: number,
) {
  if (items.has(item.id)) {
    if (explicit) items.set(item.id, item);
    return;
  }
  // Semicolon-delimited declarations cannot bypass the bound on named items.
  itemBudget(items.size + 1, number);
  items.set(item.id, item);
}

export function itemBudget(total: number, number: number) {
  if (total > diagramLimits.sourceLines)
    rejectAt(number, "Mermaidの項目は" + diagramLimits.sourceLines + "件までです");
}

export function edgeBudget(total: number, number: number) {
  if (total > diagramLimits.edges)
    rejectAt(number, "Mermaidの接続・メッセージは" + diagramLimits.edges + "件までです");
}
