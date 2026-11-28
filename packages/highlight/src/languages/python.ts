import type { Language } from "../types.ts";

const keywords = new Set(
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);
const literals = new Set(["True", "False", "None"]);
const prefixes = new Set(["r", "u", "b", "br", "rb", "f", "fr", "rf", "t", "tr", "rt"]);
const maxFields = 12;
const blank = (c: string) => c === " " || c === "\t" || c === "\f";
const newline = (c: string) => c === "\r" || c === "\n";
const quote = (c: string) => c === '"' || c === "'";
const open = "([{",
  close = ")]}",
  punctuation = "()[]{}:,.;";
const digits = "[0-9](?:_?[0-9])*";

export const python: Language = {
  id: "python",
  extensions: [".py", ".pyw", ".pyi"],
  aliases: ["py"],
  scan({ source, emit }) {
    const name = /[_\p{XID_Start}]\p{XID_Continue}*/uy;
    const number = new RegExp(
      `0(?:[xX](?:_?[0-9a-fA-F])+|[oO](?:_?[0-7])+|[bB](?:_?[01])+)|` +
        `(?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:[eE][+-]?${digits})?[jJ]?`,
      "y",
    );
    const operator =
      /\*\*=|\/\/=|<<=|>>=|:=|\*\*|\/\/|<<|>>|->|[!=<>]=|[+\-*/%@&|^]=|[+\-*/%@&|^~<>=]/y;
    const at = (i: number) => source[i] ?? "";
    const step = (i: number) => i + ((source.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
    const nextLine = (i: number) => i + (source.startsWith("\r\n", i) ? 2 : 1);
    const word = (i: number) => {
      name.lastIndex = i;
      return name.exec(source)?.[0] ?? "";
    };
    function spaces(i: number) {
      while (blank(at(i))) i++;
      return i;
    }
    function previous(i: number) {
      let previous = i - 1;
      while (blank(at(previous))) previous--;
      return at(previous);
    }
    function lineEnd(i: number) {
      while (i < source.length && !newline(at(i))) i++;
      return i;
    }
    const delimiter = (i: number) => {
      const q = at(i);
      return source.startsWith(q.repeat(3), i) ? q.repeat(3) : q;
    };
    const afterEscape = (i: number) =>
      i + 1 >= source.length ? i + 1 : newline(at(i + 1)) ? nextLine(i + 1) : step(i + 1);

    function plainEnd(i: number, q: string) {
      while (i < source.length) {
        if (source.startsWith(q, i)) return i + q.length;
        if (q.length === 1 && newline(at(i))) return i;
        i = at(i) === "\\" ? afterEscape(i) : step(i);
      }
      return i;
    }

    // Contextual names are never globally reserved. This lookahead is limited
    // to one logical header and does not try to validate its Python expression.
    function suite(start: number, blockOnly: boolean) {
      let i = spaces(start);
      if (i === start || !at(i) || ":=#".includes(at(i))) return false;
      let nested = 0;
      while (i < source.length) {
        const c = at(i);
        if (quote(c)) {
          const q = delimiter(i);
          i = plainEnd(i + q.length, q);
          continue;
        }
        if (c === "\\" && newline(at(i + 1))) {
          i = nextLine(i + 1);
          continue;
        }
        if (c === "#") {
          if (!nested) return false;
          i = lineEnd(i);
          continue;
        }
        if (!nested) {
          if (newline(c) || c === ";") return false;
          if (c === ":") {
            const after = at(spaces(i + 1));
            return !blockOnly || !after || newline(after) || after === "#";
          }
          if (c === "=" && at(i + 1) !== "=" && !"=!<>".includes(at(i - 1))) return false;
        }
        if (open.includes(c)) nested++;
        if (close.includes(c)) nested = Math.max(0, nested - 1);
        i = step(i);
      }
      return false;
    }

    function decoratorEnd(start: number) {
      let i = spaces(start + 1);
      let id = word(i);
      if (!id) return start;
      i += id.length;
      while (at(spaces(i)) === ".") {
        const next = spaces(spaces(i) + 1);
        id = word(next);
        if (!id) break;
        i = next + id.length;
      }
      return i;
    }

    function literalText(from: number, to: number) {
      if (from < to) emit(from, to, "string");
    }

    function startsAssignment(i: number) {
      const id = word(i);
      const equals = spaces(i + id.length);
      if (!id || at(equals) !== "=" || at(equals + 1) === "=") return false;
      const value = at(spaces(equals + 1));
      // A debug '=' followed by the closing, conversion or format marker is
      // valid in a replacement. Guess only on a separate assignment with a value.
      return value !== "" && !newline(value) && !"!:#}".includes(value);
    }

    function string(start: number, head: number, prefix: string, depth: number): number {
      const q = delimiter(head);
      let i = head + q.length;
      if (!prefix.includes("f") && !prefix.includes("t")) {
        i = plainEnd(i, q);
        emit(start, i, "string");
        return i;
      }
      let literal = start;
      while (i < source.length) {
        const c = at(i);
        if (source.startsWith(q, i)) {
          i += q.length;
          break;
        }
        if (q.length === 1 && newline(c)) break;
        if (c === "\\") {
          // A backslash is not an escape for a replacement brace. A named
          // Unicode escape in a non-raw literal is an exception to that rule.
          if (!prefix.includes("r") && source.startsWith("\\N{", i)) {
            let end = i + 3;
            while (
              end < source.length &&
              !newline(at(end)) &&
              !quote(at(end)) &&
              !"\\{}".includes(at(end))
            )
              end++;
            if (at(end) === "}") {
              i = end + 1;
              continue;
            }
          }
          i = at(i + 1) === "{" || at(i + 1) === "}" ? i + 1 : afterEscape(i);
        } else if ((c === "{" || c === "}") && at(i + 1) === c) i += 2;
        else if (c === "{") {
          literalText(literal, i);
          if (depth >= maxFields) return source.length;
          emit(i, ++i, "punctuation");
          const end = code(i, depth + 1, depth === 0 && q.length === 1);
          if (typeof end !== "number") return end.resume;
          literal = i = end;
        } else i = step(i);
      }
      literalText(literal, i);
      return i;
    }

    function format(start: number, depth: number): number {
      let i = start;
      let literal = start;
      while (i < source.length) {
        const c = at(i);
        if (c === "}") {
          literalText(literal, i);
          emit(i, i + 1, "punctuation");
          return i + 1;
        }
        if (c === "{") {
          literalText(literal, i);
          if (depth >= maxFields) return source.length;
          emit(i, ++i, "punctuation");
          const end = code(i, depth + 1);
          literal = i = typeof end === "number" ? end : end.resume;
        } else i = step(i);
      }
      literalText(literal, i);
      return i;
    }

    function code(
      start: number,
      depth: number,
      recoverAssignment = false,
    ): number | { resume: number } {
      const field = depth > 0;
      const matches: { indent: number; caseIndent?: number }[] = [];
      let first = !field;
      let simple = first;
      let nested = 0;
      let indent = 0;
      let pattern = false;
      let lineStart = false;
      let definition: "function" | "type" | undefined;
      let i = start;
      while (i < source.length) {
        const from = i;
        const c = at(i);
        if (blank(c)) {
          if (first)
            indent = c === "\t" ? indent + (8 - (indent % 8)) : c === "\f" ? 0 : indent + 1;
          i++;
          continue;
        }
        if (newline(c)) {
          lineStart = recoverAssignment;
          if (!field && !nested) {
            first = simple = true;
            indent = 0;
            pattern = false;
            definition = undefined;
          }
          i = nextLine(i);
          continue;
        }
        if (c === "#") {
          i = lineEnd(i);
          emit(from, i, "comment");
          continue;
        }
        if (c === "\\" && newline(at(i + 1))) {
          lineStart = false;
          i = nextLine(i + 1);
          continue;
        }
        if (lineStart && !nested && startsAssignment(i)) return { resume: i };
        lineStart = false;
        if (field && !nested) {
          if (c === "}") {
            emit(i, i + 1, "punctuation");
            return i + 1;
          }
          if (c === ":") {
            emit(i, i + 1, "punctuation");
            return format(i + 1, depth);
          }
          if (c === "!" && at(i + 1) && "rsa".includes(at(i + 1))) {
            emit(i, i + 2, "operator");
            i += 2;
            continue;
          }
        }
        const head = first;
        const simpleHead = simple;
        if (head) while (matches.length && matches.at(-1)!.indent >= indent) matches.pop();
        first = simple = false;
        const declared = definition;
        definition = undefined;
        if (c === "@" && head) {
          const end = decoratorEnd(i);
          if (end > i) {
            i = end;
            emit(from, i, "attribute");
            continue;
          }
        }
        if (quote(c)) {
          i = string(i, i, "", depth);
          continue;
        }
        if (/[0-9.]/u.test(c)) {
          number.lastIndex = i;
          const result = number.exec(source);
          if (result) {
            i = number.lastIndex;
            emit(from, i, "number");
            continue;
          }
          if (source.startsWith("...", i)) {
            i += 3;
            emit(from, i, "literal");
            continue;
          }
        }
        const id = word(i);
        if (id) {
          i += id.length;
          const prefix = id.toLowerCase();
          if (prefixes.has(prefix) && quote(at(i))) i = string(from, i, prefix, depth);
          else if (literals.has(id)) emit(from, i, "literal");
          else if (keywords.has(id)) {
            emit(from, i, "keyword");
            if (id === "class" || id === "def") definition = id === "class" ? "type" : "function";
            if (id === "if" && !nested) pattern = false;
          } else if (declared) emit(from, i, declared);
          else if (pattern && id === "_" && previous(from) !== ".") emit(from, i, "keyword");
          else if (head && id === "match" && suite(i, true)) {
            matches.push({ indent });
            emit(from, i, "keyword");
          } else if (head && id === "case") {
            const active = matches.at(-1);
            if (active && (active.caseIndent ?? indent) === indent && suite(i, false)) {
              active.caseIndent = indent;
              pattern = true;
              emit(from, i, "keyword");
            }
          } else if (simpleHead && (id === "type" || id === "lazy")) {
            const next = spaces(i);
            const subject = word(next);
            if (
              next > i &&
              subject &&
              (id === "type"
                ? ["[", "="].includes(at(spaces(next + subject.length)))
                : subject === "import" || subject === "from")
            ) {
              emit(from, i, "keyword");
              if (id === "type") definition = "type";
            }
          }
          continue;
        }
        operator.lastIndex = i;
        const op = operator.exec(source);
        if (op) {
          i = operator.lastIndex;
          emit(from, i, "operator");
        } else if (punctuation.includes(c)) {
          if (open.includes(c)) nested++;
          if (close.includes(c)) nested = Math.max(0, nested - 1);
          if (c === ":" && !nested) pattern = false;
          if (c === ";" && !field && !nested) simple = true;
          emit(from, ++i, "punctuation");
        } else i = step(i);
      }
      return i;
    }
    code(0, 0);
  },
};
