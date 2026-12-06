import type { Language, ScanContext } from "../index.ts";

const commandWords = new Set(
  "if then elif else fi for select while until do done case esac function".split(" "),
);
const declarationCommands = new Set(["alias", "declare", "export", "local", "readonly", "typeset"]);
const commandFollows = new Set(["if", "then", "elif", "else", "while", "until", "do"]);
// Longest spelling first for each leading character.
const operators: Readonly<Record<string, readonly string[]>> = {
  "<": ["<<<", "<<-", "<<", "<&", "<>"],
  ">": [">>", ">&", ">|"],
  ";": [";;&", ";;", ";&"],
  "&": ["&>>", "&&", "&>"],
  "|": ["||", "|&"],
};
const isNewline = (c: string | undefined) => c === "\r" || c === "\n";
const isBlank = (c: string | undefined) => c === " " || c === "\t";
const isBoundary = (c: string | undefined) =>
  c === undefined || isNewline(c) || isBlank(c) || "|&;()<>".includes(c);
// A trailing join before a separator is not part of the parameter's last character.
const parameterName = /[A-Za-z_][A-Za-z_0-9]*(?:(?:\\(?:\r\n?|\n))+[A-Za-z_0-9]+)*/y;
// A descriptor number or Bash's unquoted {name} must touch the redirection.
const redirectFd = /(?:[0-9](?:[0-9]|\\(?:\r\n?|\n))*|\{[A-Za-z_][A-Za-z_0-9]*\})(?=[<>])/y;
const maxPendingHereDocs = 32;
const maxGroupDepth = 64;
const isDoubleEscape = (c: string | undefined) =>
  c === '"' || c === "\\" || c === "$" || c === "`" || isNewline(c);

function lineEnd(source: string, at: number) {
  while (at < source.length && !isNewline(source[at])) at++;
  return at;
}

function nextLine(source: string, at: number) {
  if (source[at] === "\r" && source[at + 1] === "\n") return at + 2;
  return at < source.length ? at + 1 : at;
}

function escapeEnd(source: string, at: number) {
  return isNewline(source[at + 1]) ? nextLine(source, at + 1) : Math.min(at + 2, source.length);
}

function afterLineJoins(source: string, at: number) {
  while (source[at] === "\\" && isNewline(source[at + 1])) at = escapeEnd(source, at);
  return at;
}

// Command words may be separated by horizontal blanks and physical line joins,
// but an unescaped newline is not part of this gap.
function afterWordGap(source: string, start: number) {
  let at = start;
  for (;;) {
    while (isBlank(source[at])) at++;
    if (source[at] !== "\\" || !isNewline(source[at + 1])) break;
    at = escapeEnd(source, at);
  }
  return at;
}

function isProcessOpening(source: string, at: number) {
  const c = source.charAt(at);
  return (c === "<" || c === ">") && source[afterLineJoins(source, at + 1)] === "(";
}

// Bash's pipeline grammar permits time [-p] [--], not arbitrary utility options.
function timeOptionEnd(source: string, start: number, option: "-p" | "--") {
  const at = afterWordGap(source, start);
  if (source[at] !== "-") return start;
  const second = afterLineJoins(source, at + 1);
  if (source[second] !== option[1]) return start;
  const end = afterLineJoins(source, second + 1);
  return isBoundary(source[end]) ? end : start;
}

function operatorAt(source: string, start: number) {
  for (const operator of operators[source.charAt(start)] ?? []) {
    if (source.startsWith(operator, start)) return [operator, start + operator.length] as const;
    // Match the logical operator, but keep its original source interval.
    let at = start + 1;
    let index = 1;
    for (; index < operator.length; index++) {
      at = afterLineJoins(source, at);
      if (source[at] !== operator[index]) break;
      at++;
    }
    if (index === operator.length) return [operator, at] as const;
  }
  return [source.charAt(start), start + 1] as const;
}

type Group = ")" | "}" | '"' | "'" | "`" | "ansi";

interface GroupFrame {
  close: Group;
  wordStart: boolean;
  command: CommandScope | undefined;
}

function frame(close: Group, pending?: HereDoc[]): GroupFrame {
  return { close, wordStart: true, command: pending && new CommandScope(pending) };
}

function substitutionHereDocs(source: string, contentStart: number): HereDoc[] | undefined {
  // $( starts a new command scope; $(( uses << as a shift.
  return source[afterLineJoins(source, contentStart)] === "(" ? undefined : [];
}

// Walk nested words iteratively. Command groups use exactly the outer command lexer,
// without painting the interior. Arithmetic and quotes keep their literal delimiters.
function groupEnd(source: string, at: number, close: Group, pending?: HereDoc[]) {
  const stack = [frame(close, pending)];
  while (at < source.length) {
    const state = stack.at(-1);
    if (!state) break;
    const c = source.charAt(at);
    const following = c === "$" ? afterLineJoins(source, at + 1) : at + 1;
    const next = source[following];
    const step = state.command?.step(source, at);
    if (typeof step === "number") {
      at = step;
      continue;
    }

    if (step === "process") {
      if (stack.length >= maxGroupDepth) return source.length;
      at = afterLineJoins(source, at + 1) + 1;
      stack.push(frame(")", []));
      continue;
    }

    const top = state.close;
    if (c === (top === "ansi" ? "'" : top)) {
      stack.pop();
    } else if (top === "'") {
      // Single quotes make every intervening character literal.
    } else if (c === "\\" && (top !== '"' || isDoubleEscape(next))) {
      if (top === ")" && !isNewline(next)) state.wordStart = false;
      at = escapeEnd(source, at);
      continue;
    } else if (top !== "`" && top !== "ansi") {
      const inQuote = top === '"';
      if (!state.command && top === ")" && c === "#" && state.wordStart) {
        at = lineEnd(source, at);
        continue;
      }
      let nested: Group | undefined;
      let nestedHereDocs: HereDoc[] | undefined;
      if (c === "$" && (next === "{" || next === "(" || (!inQuote && next === "'"))) {
        nested = next === "{" ? "}" : next === "(" ? ")" : "ansi";
        if (next === "(") nestedHereDocs = substitutionHereDocs(source, following + 1);
        at = following;
      } else if (c === "`" || (!inQuote && (c === '"' || c === "'"))) {
        nested = c;
      } else if (top === ")" && c === "(") {
        nested = ")";
        // An ordinary subshell reads from the same FIFO of pending here-documents.
        if (step === "group") nestedHereDocs = state.command?.pending;
      }
      if (nested) {
        if (stack.length >= maxGroupDepth) return source.length;
        state.wordStart = c === "(";
        stack.push(frame(nested, nestedHereDocs));
      } else if (top === ")") state.wordStart = isBoundary(c);
    }
    at++;
  }
  return at;
}

function substitutionEnd(source: string, openParen: number) {
  const at = openParen + 1;
  return groupEnd(source, at, ")", substitutionHereDocs(source, at));
}

function parameterEnd(source: string, dollar: number, following: number) {
  const c = source[following];
  if (c === "{") return groupEnd(source, following + 1, "}");
  if (c !== undefined && /[0-9*@#?$!-]/.test(c)) return following + 1;
  parameterName.lastIndex = following;
  return parameterName.test(source) ? parameterName.lastIndex : dollar;
}

function doubleQuoted({ source, emit }: ScanContext, start: number) {
  let at = start + 1;
  let plain = start;
  while (at < source.length) {
    const c = source.charAt(at);
    const following = c === "$" ? afterLineJoins(source, at + 1) : at + 1;
    const next = source[following];
    if (c === "\\" && isDoubleEscape(next)) {
      at = escapeEnd(source, at);
    } else if (c === "`" || (c === "$" && next === "(")) {
      at = c === "$" ? substitutionEnd(source, following) : groupEnd(source, at + 1, "`");
    } else if (c === "$") {
      const end = parameterEnd(source, at, following);
      if (end > at) {
        if (at > plain) emit(plain, at, "string");
        emit(at, end, "property");
        plain = at = end;
      } else at++;
    } else {
      at++;
      if (c === '"') break;
    }
  }
  if (at > plain) emit(plain, at, "string");
  return at;
}

interface HereDoc {
  delimiter: string;
  quoted: boolean;
  stripTabs: boolean;
}

function hereDelimiter(source: string, start: number, stripTabs: boolean) {
  let at = afterWordGap(source, start);
  const from = at;
  const parts: string[] = [];
  let quote: "'" | '"' | undefined;
  let quoted = false;
  if (source[at] === "#") return;
  while (at < source.length) {
    const c = source.charAt(at);
    if (!quote && isBoundary(c)) break;
    if (c === quote) quote = undefined;
    else if (!quote && (c === '"' || c === "'")) {
      quote = c;
      quoted = true;
    } else if (c === "\\" && quote !== "'" && (!quote || isDoubleEscape(source[at + 1]))) {
      if (!isNewline(source[at + 1])) {
        const escaped = source[at + 1];
        if (escaped === undefined) return;
        parts.push(escaped);
        quoted = true;
      }
      at = escapeEnd(source, at);
      continue;
    } else {
      // Specialized Bash quoting and substitutions in delimiter words are outside the subset.
      if (!quote && c === "$" && (source[at + 1] === "'" || source[at + 1] === "(")) return;
      parts.push(c);
    }
    at++;
  }
  if (quote || from === at) return;
  return { from, to: at, doc: { delimiter: parts.join(""), stripTabs, quoted } };
}

function hereBodyEnd(source: string, start: number, { delimiter, stripTabs, quoted }: HereDoc) {
  let at = start;
  let logicalStart = start;
  let prefixLength = 0;
  let matching = true;
  while (at < source.length) {
    const end = lineEnd(source, at);
    let word = at;
    if (stripTabs && prefixLength === 0) while (source[word] === "\t") word++;
    let fragmentEnd = end;
    let continued = false;
    if (!quoted && end < source.length && source[end - 1] === "\\") {
      let backslash = end - 1;
      while (backslash > word && source[backslash - 1] === "\\") backslash--;
      continued = (end - backslash) % 2 === 1;
      if (continued) fragmentEnd--;
    }
    if (matching) {
      const length = fragmentEnd - word;
      matching =
        prefixLength + length <= delimiter.length &&
        delimiter.startsWith(source.slice(word, fragmentEnd), prefixLength);
      prefixLength += length;
    }
    if (!continued) {
      if (matching && prefixLength === delimiter.length) {
        return { bodyEnd: logicalStart, markerEnd: end, next: nextLine(source, end) };
      }
      logicalStart = nextLine(source, end);
      prefixLength = 0;
      matching = true;
    }
    at = nextLine(source, end);
  }
  return { bodyEnd: at, markerEnd: at, next: at };
}

type CasePhase = "subject" | "delimiter" | "arm" | "pattern" | "body";
const logicalName = /[A-Za-z_](?:[A-Za-z_0-9]|\\(?:\r\n?|\n))*/y;
const plainWord = /[^ \t\r\n"'`$\\|&;()<>]+/y;
function plainWordEnd(source: string, start: number) {
  plainWord.lastIndex = start;
  return plainWord.test(source) ? plainWord.lastIndex : start + 1;
}
type Emit = ScanContext["emit"];

// One scope describes which unquoted words are reserved and which parentheses
// delimit a pattern instead of a group. It never matches or expands a pattern.
class CommandScope {
  readonly pending: HereDoc[];
  private readonly cases: CasePhase[] = [];
  private patternDepth = 0;
  private wordStart = true;
  private position: "command" | "piped" | "prefix" | "argument" = "command";
  private redirect: "target" | "word" | undefined;
  private functionName = false;
  private loopHeader: "subject" | "delimiter" | undefined;
  private conditionDepth: number | undefined;
  private declarationArgs = false;
  private arrayDepth: number | undefined;

  constructor(pending: HereDoc[]) {
    this.pending = pending;
  }

  private commandStart() {
    return this.position === "command" || this.position === "piped";
  }

  private takeWord() {
    if (this.wordStart && this.arrayDepth === undefined) {
      this.loopHeader = this.loopHeader === "subject" ? "delimiter" : undefined;
      const last = this.cases.length - 1;
      if (this.cases[last] === "subject") this.cases[last] = "delimiter";
      else if (this.cases[last] === "arm") this.cases[last] = "pattern";
      else if (this.cases[last] === "delimiter") this.cases.pop(); // no bare "in" after the subject
      if (this.redirect !== undefined) this.redirect = "word";
      else this.position = this.functionName ? "command" : "argument";
      this.functionName = false;
    }
    this.wordStart = false;
  }

  step(source: string, start: number, emit?: Emit) {
    const c = source.charAt(start);
    const next = source[start + 1];
    if (isBlank(c)) {
      if (this.redirect === "word") this.redirect = undefined;
      this.wordStart = true;
      return start + 1;
    }
    if (isNewline(c)) {
      let at = nextLine(source, start);
      for (const doc of this.pending) {
        const { bodyEnd, markerEnd, next: after } = hereBodyEnd(source, at, doc);
        if (bodyEnd > at) emit?.(at, bodyEnd, "string");
        if (markerEnd > bodyEnd) emit?.(bodyEnd, markerEnd, "marker");
        at = after;
      }
      this.pending.length = 0;
      this.wordStart = true;
      if (this.arrayDepth !== undefined) return at;
      this.declarationArgs = false;
      if (this.position !== "piped") this.position = "command";
      this.redirect = undefined;
      this.functionName = false;
      if (this.loopHeader !== "delimiter") this.loopHeader = undefined;
      return at;
    }
    if (this.wordStart && c === "#" && !this.arrayDepth) {
      const at = lineEnd(source, start);
      emit?.(start, at, "comment");
      return at;
    }
    if (c === "\\") {
      if (!isNewline(next)) this.takeWord();
      return escapeEnd(source, start);
    }
    if (c === '"' || c === "'" || c === "`" || c === "$") {
      this.takeWord();
      return "word";
    }

    const array = this.arrayDepth;
    if (array !== undefined) {
      this.wordStart = false;
      if (isProcessOpening(source, start)) return "process";
      if ("()|".includes(c)) {
        // Parentheses inside an extglob are part of the element, not a subshell.
        if (c === "(") {
          if (array >= maxGroupDepth) return source.length;
          this.arrayDepth = array + 1;
        } else if (c === ")") this.arrayDepth = array === 0 ? undefined : array - 1;
        emit?.(start, start + 1, "operator");
        return start + 1;
      }
      return plainWordEnd(source, start);
    }

    const phase = this.cases[this.cases.length - 1];
    const inCommands = phase === undefined || phase === "body";
    const condition = this.conditionDepth;
    if (
      this.wordStart &&
      ((condition === undefined &&
        c === "[" &&
        inCommands &&
        this.commandStart() &&
        this.redirect === undefined) ||
        (condition === 0 && c === "]"))
    ) {
      const second = afterLineJoins(source, start + 1);
      if (source[second] === c && isBoundary(source[second + 1])) {
        this.conditionDepth = c === "[" ? 0 : undefined;
        this.position = "argument";
        this.wordStart = false;
        emit?.(start, second + 1, "keyword");
        return second + 1;
      }
    }
    if (condition !== undefined) {
      // A conditional has operands, not commands. Group delimiters (including
      // regex parentheses) must not open subshells or end a surrounding $(...).
      if (isProcessOpening(source, start)) {
        this.wordStart = false;
        return "process";
      }
      const negation =
        c === "!" && this.wordStart && isBoundary(source[afterLineJoins(source, start + 1)]);
      if (negation || "|&;()<>".includes(c)) {
        const [, end] = operatorAt(source, start);
        if (c === "(") this.conditionDepth = condition + 1;
        else if (c === ")" && condition > 0) this.conditionDepth = condition - 1;
        this.wordStart = true;
        emit?.(start, end, "operator");
        return end;
      }
      this.wordStart = false;
      return plainWordEnd(source, start);
    }
    if (
      this.wordStart &&
      inCommands &&
      this.commandStart() &&
      "!{}".includes(c) &&
      isBoundary(next)
    ) {
      emit?.(start, start + 1, "keyword");
      this.wordStart = false;
      this.position = c === "}" ? "argument" : "command";
      return start + 1;
    }

    if ("|&;()<>".includes(c)) return this.operator(source, start, emit);
    if (
      this.wordStart &&
      this.redirect === undefined &&
      (this.position !== "argument" ||
        this.declarationArgs ||
        this.loopHeader !== undefined ||
        !inCommands)
    ) {
      const at = this.name(source, start, phase, emit);
      if (at !== undefined) return at;
    }
    this.takeWord();
    return plainWordEnd(source, start);
  }

  private operator(source: string, start: number, emit?: Emit) {
    const c = source.charAt(start);
    // A header is provisional until a whole subject and the bare "in" arrive.
    // An unrelated or incomplete command must not capture later parentheses.
    const previous = this.cases[this.cases.length - 1];
    if (previous === "subject" || previous === "delimiter") this.cases.pop();
    const last = this.cases.length - 1;
    const phase = this.cases[last];
    const pattern = phase === "arm" || phase === "pattern";
    const [op, end] = operatorAt(source, start);
    this.functionName = false;
    this.loopHeader = undefined;
    if (c === "(" && phase === "arm") {
      this.cases[last] = "pattern";
    } else if (c === "(" && phase === "pattern") {
      // Balanced parentheses inside an extended pattern are not an arm terminator.
      if (++this.patternDepth > maxGroupDepth) return source.length;
    } else if (c === "(" && this.wordStart && source[afterLineJoins(source, start + 1)] === "(") {
      this.position = "argument";
      return "arithmetic";
    } else if (c === ")" && pattern) {
      if (this.patternDepth > 0) this.patternDepth--;
      else this.cases[last] = "body";
    } else if (phase === "body" && (op === ";;" || op === ";&" || op === ";;&")) {
      this.cases[last] = "arm";
    }

    emit?.(start, end, "operator");
    if (op.includes("<") || op.includes(">")) {
      if (this.commandStart()) this.position = "prefix";
      this.redirect = "target";
    } else {
      this.declarationArgs = false;
      this.position = op === "|" || op === "|&" ? "piped" : "command";
      this.redirect = undefined;
    }
    this.wordStart = true;
    if (op === "<<" || op === "<<-") {
      const delimiter = hereDelimiter(source, end, op === "<<-");
      if (delimiter) {
        if (this.pending.length >= maxPendingHereDocs) return source.length;
        this.pending.push(delimiter.doc);
        emit?.(delimiter.from, delimiter.to, "marker");
        this.wordStart = false;
        this.redirect = undefined;
        return delimiter.to;
      }
    }
    if (c === "(" && !pattern) return "group";
    if (c === ")" && !pattern) return "close";
    return end;
  }

  private name(source: string, start: number, phase: CasePhase | undefined, emit?: Emit) {
    const c = source.charAt(start);
    const last = this.cases.length - 1;
    const inCommands = phase === undefined || phase === "body";
    if (inCommands && this.position !== "argument" && (c === "{" || (c >= "0" && c <= "9"))) {
      redirectFd.lastIndex = start;
      if (redirectFd.test(source)) return redirectFd.lastIndex;
    }
    logicalName.lastIndex = start;
    const raw = logicalName.exec(source)?.[0];
    if (!raw) return;
    const at = logicalName.lastIndex;
    const word = raw.includes("\\") ? raw.replace(/\\(?:\r\n?|\n)/g, "") : raw;
    const bare = isBoundary(source[at]);
    const assignment = source.startsWith("+=", at) ? 2 : source[at] === "=" ? 1 : 0;
    if (bare && word === "in" && (phase === "delimiter" || this.loopHeader === "delimiter")) {
      if (phase === "delimiter") this.cases[last] = "arm";
      this.loopHeader = undefined;
      this.position = "argument";
    } else if (
      bare &&
      word === "esac" &&
      (phase === "arm" || (phase === "body" && this.position === "command"))
    ) {
      this.cases.pop();
      this.position = "argument";
    } else if (inCommands && assignment && (this.position !== "argument" || this.declarationArgs)) {
      const end = at + assignment;
      const opening = afterLineJoins(source, end);
      const array = source[opening] === "(";
      if (array || this.position !== "argument") {
        emit?.(start, at, "property");
        emit?.(at, end, "operator");
        if (!this.declarationArgs) this.position = "prefix";
        this.wordStart = false;
        if (!array) return end;
        this.arrayDepth = 0;
        this.wordStart = true;
        emit?.(opening, opening + 1, "operator");
        return opening + 1;
      }
      this.takeWord();
      return end;
    } else if (
      inCommands &&
      this.loopHeader !== "subject" &&
      this.commandStart() &&
      bare &&
      (commandWords.has(word) || (word === "time" && this.position === "command"))
    ) {
      if (word === "case") {
        if (this.cases.length >= maxGroupDepth) return source.length;
        this.cases.push("subject");
      }
      this.loopHeader = word === "for" || word === "select" ? "subject" : undefined;
      this.functionName = word === "function";
      if (word === "time") {
        emit?.(start, at, "keyword");
        this.wordStart = false;
        return timeOptionEnd(source, timeOptionEnd(source, at, "-p"), "--");
      }
      this.position = commandFollows.has(word) ? "command" : "argument";
    } else {
      if (
        bare &&
        inCommands &&
        this.position !== "argument" &&
        !this.functionName &&
        declarationCommands.has(word)
      )
        this.declarationArgs = true;
      this.takeWord();
      return at;
    }
    emit?.(start, at, "keyword");
    this.wordStart = false;
    return at;
  }
}

export const shell: Language = {
  id: "shell",
  extensions: [".sh", ".bash"],
  aliases: ["bash", "sh"],
  scan(context) {
    const { source, emit } = context;
    const command = new CommandScope([]);
    let at = source[0] === "\ufeff" ? 1 : 0;
    while (at < source.length) {
      const start = at;
      const step = command.step(source, at, emit);
      if (typeof step === "number") at = step;
      else if (step === "group" || step === "close") at++;
      else if (step === "process") {
        at = groupEnd(source, afterLineJoins(source, at + 1) + 1, ")", []);
        emit(start, at, "string");
      } else if (step === "arithmetic") {
        const second = afterLineJoins(source, at + 1);
        at = groupEnd(source, second, ")");
        emit(start, second + 1, "operator");
        if (at > start + 3 && source.slice(at - 2, at) === "))") emit(at - 2, at, "operator");
      } else {
        const c = source.charAt(at);
        const following = c === "$" ? afterLineJoins(source, at + 1) : at + 1;
        const next = source[following];
        if (c === '"') at = doubleQuoted(context, at);
        else if (c === "$" && next !== "'" && next !== "(") {
          at = parameterEnd(source, at, following);
          if (at > start) emit(start, at, "property");
          else at++;
        } else {
          if (c === "'" || c === "`") at = groupEnd(source, at + 1, c);
          else if (next === "'") at = groupEnd(source, following + 1, "ansi");
          else at = substitutionEnd(source, following);
          emit(start, at, "string");
        }
      }
    }
  },
};
