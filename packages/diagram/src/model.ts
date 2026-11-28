export const diagramLimits = {
  sourceCharacters: 12000,
  sourceLines: 200,
  edges: 150,
  pixels: 4000000,
  maxDimension: 4096,
  imageCharacters: 2 * 1024 * 1024,
} as const;

type Node = {
  id: string;
  label: string;
  shape: "box" | "round" | "decision";
};

type Edge = { from: string; to: string; label: string; style: "arrow" | "line" };

type Flow = {
  kind: "flow";
  direction: "LR" | "RL" | "TB" | "BT";
  nodes: Node[];
  edges: Edge[];
};

type Participant = { id: string; label: string };

type Message = { from: string; to: string; label: string; style: "solid" | "dashed" };

type Sequence = {
  kind: "sequence";
  participants: Participant[];
  messages: Message[];
};

export type Diagram = Flow | Sequence;

const identifier = /[A-Za-z0-9_][A-Za-z0-9_.]*(?:-[A-Za-z0-9_][A-Za-z0-9_.]*)*/y;
const noConfiguration = "Mermaidの初期化指示・frontmatterには対応していません。";

function row(text: string, number: number) {
  let at = 0;
  const invalid = (): never => {
    throw new Error("対応していないMermaid構文です（" + number + "行目）。");
  };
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
  function name() {
    peek();
    identifier.lastIndex = at;
    const token = identifier.exec(text);
    if (!token) return invalid();
    at = identifier.lastIndex;
    return token[0];
  }
  function end() {
    if (!peek()) return true;
    if (!text.startsWith("%%", at)) return false;
    if (/^%%[ \t]*\{/u.test(text.slice(at))) throw new Error(noConfiguration);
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
  function plainUntil(delimiter: () => boolean) {
    peek();
    const start = at;
    while (at < text.length && !delimiter()) at++;
    return text.slice(start, at).trim();
  }
  function label(close: string, opener?: string) {
    const start = at;
    const first = peek();
    // Rich shapes should fall back to source instead of becoming a basic node.
    // A quoted label can still contain these characters.
    if (
      opener &&
      (["[", "(", "{", "/", "\\"].includes(first ?? "") || (opener === "[" && text[start] === "|"))
    )
      return invalid();
    const content =
      first === '"' ? quoted() : plainUntil(() => text[at] === close || text[at] === opener);
    // Mermaid reserves the adjacent delimiters (-…-) for an elliptical node.
    const ellipse = opener === "(" && text[start] === "-" && at > start + 2 && text[at - 1] === "-";
    if (ellipse || !take(close)) return invalid();
    return content;
  }
  function rejectAttachedMarker() {
    // An adjacent o/x belongs to an unsupported link operator, not to a label or node ID.
    if (text[at] === "o" || text[at] === "x") invalid();
  }
  function takeLine() {
    if (!take("---")) return false;
    rejectAttachedMarker();
    return true;
  }
  function edgeLabel() {
    rejectAttachedMarker();
    if (peek() === '"') return quoted();
    return (
      plainUntil(
        () =>
          text[at] === ";" ||
          text.startsWith("%%", at) ||
          text.startsWith("-->", at) ||
          text.startsWith("---", at),
      ) || invalid()
    );
  }
  function alias() {
    return peek() === '"'
      ? quoted()
      : plainUntil(() => text[at] === ";" || text.startsWith("%%", at));
  }
  function message() {
    if (peek() === '"') return quoted();
    // In plain sequence messages Mermaid uses these escapes for the statement
    // separator and its escape prefix. Consume them before splitting statements.
    let result = "";
    let start = at;
    while (at < text.length && text[at] !== ";") {
      const code = text[at] === "#" ? text.slice(at + 1, at + 4) : "";
      if (code === "59;" || code === "35;") {
        result += text.slice(start, at) + (code === "59;" ? ";" : "#");
        at += 4;
        start = at;
      } else at++;
    }
    return (result + text.slice(start, at)).trim();
  }
  return { peek, take, name, end, finish, label, takeLine, edgeLabel, alias, message, invalid };
}

type Row = ReturnType<typeof row>;

function remember<T extends { id: string }>(items: Map<string, T>, item: T, explicit: boolean) {
  if (items.has(item.id)) {
    if (explicit) items.set(item.id, item);
    return;
  }
  // Semicolon-delimited declarations cannot bypass the bound on named items.
  if (items.size >= diagramLimits.sourceLines) throw new Error("Mermaidの項目は200件までです。");
  items.set(item.id, item);
}

function edgeBudget(total: number) {
  if (total > diagramLimits.edges) throw new Error("Mermaidの接続・メッセージは150件までです。");
}

function flowStatement(input: Row, nodes: Map<string, Node>, edges: Edge[]) {
  function group(atStatementStart = false) {
    const ids = new Set<string>();
    do {
      const id = input.name();
      const opener = input.peek();
      // Mermaid permits an anonymous subgraph. Do not display it as a bare node.
      if (atStatementStart && !ids.size && id === "subgraph" && (opener === ";" || input.end()))
        return input.invalid();
      if (opener === "[" || opener === "(" || opener === "{") {
        input.take(opener);
        const shape = opener === "[" ? "box" : opener === "(" ? "round" : "decision";
        const close = opener === "[" ? "]" : opener === "(" ? ")" : "}";
        remember(nodes, { id, shape, label: input.label(close, opener) }, true);
      } else remember(nodes, { id, shape: "box", label: id }, false);
      ids.add(id);
    } while (input.take("&"));
    return ids;
  }

  let left = group(true);
  for (;;) {
    let label: string | undefined;
    let style: Edge["style"];
    if (input.take("-->")) style = "arrow";
    else if (input.takeLine()) style = "line";
    else if (input.take("--")) {
      label = input.edgeLabel();
      if (input.take("-->")) style = "arrow";
      else if (input.takeLine()) style = "line";
      else return input.invalid();
    } else return;
    if (input.take("|")) {
      if (label !== undefined) input.invalid();
      label = input.label("|");
    }
    const right = group();
    edgeBudget(edges.length + left.size * right.size);
    for (const from of left)
      for (const to of right) edges.push({ from, to, label: label ?? "", style });
    left = right;
  }
}

function sequenceStatement(
  input: Row,
  participants: Map<string, Participant>,
  messages: Message[],
) {
  const from = input.name();
  const style = input.take("-->>") ? "dashed" : input.take("->>") ? "solid" : undefined;
  if (style) {
    edgeBudget(messages.length + 1);
    const to = input.name();
    if (!input.take(":")) return input.invalid();
    const label = input.message();
    remember(participants, { id: from, label: from }, false);
    remember(participants, { id: to, label: to }, false);
    messages.push({ from, to, label, style });
    return;
  }
  if (from !== "participant" && from !== "actor") return input.invalid();
  const id = input.name();
  if (input.peek() === ";" || input.end()) {
    remember(participants, { id, label: id }, false);
    return;
  }
  if (input.name() !== "as") return input.invalid();
  const label = input.alias();
  if (!label) return input.invalid();
  remember(participants, { id, label }, true);
}

export function parseDiagram(source: string): Diagram {
  const tooLarge = "Mermaidが大きすぎます（12,000文字・200行まで）。";
  if (source.length > diagramLimits.sourceCharacters) throw new Error(tooLarge);
  // Limit the split as well as the input length, before allocating parser state.
  const lines = source.replace(/^\uFEFF/u, "").split(/\r\n|[\r\n]/u, diagramLimits.sourceLines + 2);
  // A final newline terminates its physical row; it does not start a new one.
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > diagramLimits.sourceLines) throw new Error(tooLarge);

  let header: Pick<Flow, "kind" | "direction"> | Pick<Sequence, "kind"> | undefined;
  const nodes = new Map<string, Node>();
  const participants = new Map<string, Participant>();
  const edges: Edge[] = [];
  const messages: Message[] = [];

  for (const [index, line] of lines.entries()) {
    const input = row(line, index + 1);
    while (!input.end()) {
      if (input.take(";")) continue;
      if (header?.kind === "flow") flowStatement(input, nodes, edges);
      else if (header?.kind === "sequence") sequenceStatement(input, participants, messages);
      else {
        if (input.take("---")) throw new Error(noConfiguration);
        const kind = input.name();
        if (kind === "flowchart" || kind === "graph") {
          const value = input.name();
          const direction = value === "TD" ? "TB" : value;
          if (direction !== "LR" && direction !== "RL" && direction !== "TB" && direction !== "BT")
            return input.invalid();
          header = { kind: "flow", direction };
        } else if (kind === "sequenceDiagram") header = { kind: "sequence" };
        else return input.invalid();
      }
      input.finish();
    }
  }
  if (!header) throw new Error("Mermaidの内容が空です。");
  if (header.kind === "flow" && nodes.size) return { ...header, nodes: [...nodes.values()], edges };
  if (header.kind === "sequence" && participants.size)
    return { ...header, participants: [...participants.values()], messages };
  throw new Error("Mermaidに描画する項目がありません。");
}
