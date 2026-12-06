import type { Language } from "../types.ts";

const keywords = new Set(
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);
const suiteHeads = new Set(
  "async class def elif else except finally for if try while with".split(" "),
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
type Field = { raw: boolean; recoverAtQuote?: string };
type Boundary = number | { resume: number };

export const python: Language = {
  id: "python",
  extensions: [".py", ".pyw", ".pyi"],
  aliases: ["py"],
  scan({ source, emit }) {
    let output = emit;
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
    function logicalSpaces(i: number) {
      i = spaces(i);
      // Explicit joins separate tokens without ending a logical statement.
      while (at(i) === "\\" && newline(at(i + 1))) i = spaces(nextLine(i + 1));
      return i;
    }
    function lineEnd(i: number) {
      while (i < source.length && !newline(at(i))) i++;
      return i;
    }
    function classKeywordLabel(i: number) {
      // Inside a class pattern's parentheses, NAME and '=' may span physical lines.
      i = logicalSpaces(i);
      while (at(i) === "#" || newline(at(i))) {
        if (at(i) === "#") i = lineEnd(i);
        if (!newline(at(i))) break;
        i = logicalSpaces(nextLine(i));
      }
      return at(i) === "=" && at(i + 1) !== "=";
    }
    const delimiter = (i: number) => {
      const q = at(i);
      return source.startsWith(q.repeat(3), i) ? q.repeat(3) : q;
    };
    const afterEscape = (i: number) =>
      i + 1 >= source.length ? i + 1 : newline(at(i + 1)) ? nextLine(i + 1) : step(i + 1);

    function interpolatedEscape(i: number, raw: boolean) {
      // Backslashes don't escape replacement braces. Named Unicode escapes are
      // the exception, both in interpolated text and in a format specifier.
      if (!raw && source.startsWith("\\N{", i)) {
        let end = i + 3;
        while (
          end < source.length &&
          !newline(at(end)) &&
          !quote(at(end)) &&
          !"\\{}".includes(at(end))
        )
          end++;
        if (at(end) === "}") return end + 1;
      }
      return at(i + 1) === "{" || at(i + 1) === "}" ? i + 1 : afterEscape(i);
    }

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
      const c = at(i);
      if (!c || ":=#".includes(c)) return false;
      // A soft keyword needs a token boundary, not whitespace: case-1 and
      // match"x" are headers, while match.attr and case.name are not.
      if (
        i === start &&
        !open.includes(c) &&
        !quote(c) &&
        c !== "-" &&
        !(c === "." && /[0-9]/u.test(at(i + 1))) &&
        !(c === "\\" && newline(at(i + 1))) &&
        !(blockOnly && ("+~*".includes(c) || source.startsWith("...", i)))
      )
        return false;
      let nested = 0;
      let lambdaHeads = 0;
      while (i < source.length) {
        const c = at(i);
        if (quote(c)) {
          const q = delimiter(i);
          i = plainEnd(i + q.length, q);
          continue;
        }
        const id = word(i);
        if (id) {
          if (!nested && id === "lambda") lambdaHeads++;
          const prefix = id.toLowerCase();
          const head = i + id.length;
          if (prefixes.has(prefix) && quote(at(head))) {
            // Reuse the real bounded scanner instead of guessing where a
            // nested replacement (and possibly the same quote) ends.
            const previous = output;
            output = () => undefined;
            try {
              i = string(i, head, prefix, 0);
            } finally {
              output = previous;
            }
          } else i = head;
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
          if (c === ":" && at(i + 1) === "=") {
            i += 2;
            continue;
          }
          if (c === ":") {
            // A lambda's parameter separator is not the match/case suite separator.
            if (lambdaHeads > 0) {
              lambdaHeads--;
              i++;
              continue;
            }
            if (!blockOnly) return true;
            const after = at(logicalSpaces(i + 1));
            return !after || newline(after) || after === "#";
          }
          if (!lambdaHeads && c === "=" && at(i + 1) !== "=" && !"=!<>".includes(at(i - 1)))
            return false;
        }
        if (open.includes(c)) nested++;
        if (close.includes(c)) nested = Math.max(0, nested - 1);
        i = step(i);
      }
      return false;
    }

    function decoratorEnd(start: number) {
      let i = logicalSpaces(start + 1);
      let id = word(i);
      if (!id || keywords.has(id) || literals.has(id)) return start;
      i += id.length;
      for (let dot = logicalSpaces(i); at(dot) === "."; dot = logicalSpaces(i)) {
        const next = logicalSpaces(dot + 1);
        id = word(next);
        if (!id) break;
        i = next + id.length;
      }
      return i;
    }

    function literalText(from: number, to: number) {
      if (from < to) output(from, to, "string");
    }

    function startsStatement(i: number) {
      const id = word(i);
      if (!id) return false;
      const end = i + id.length;
      const next = spaces(end);
      if (id === "def" || id === "class") return next > end && Boolean(word(next));
      if (id === "async" && next > end && word(next) === "def") {
        const declare = spaces(next + 3);
        return declare > next + 3 && Boolean(word(declare));
      }
      if (at(next) !== "=" || at(next + 1) === "=") return false;
      const value = at(logicalSpaces(next + 1));
      // A debug '=' followed by the closing, conversion or format marker is
      // valid in a replacement. Guess only on a separate assignment with a value.
      return value !== "" && !newline(value) && !"!:#}".includes(value);
    }

    function string(start: number, head: number, prefix: string, depth: number): number {
      const q = delimiter(head);
      let i = head + q.length;
      if (!prefix.includes("f") && !prefix.includes("t")) {
        i = plainEnd(i, q);
        output(start, i, "string");
        return i;
      }
      const field = {
        raw: prefix.includes("r"),
        ...(depth === 0 && q.length === 1 && { recoverAtQuote: q }),
      };
      let literal = start;
      while (i < source.length) {
        const c = at(i);
        if (source.startsWith(q, i)) {
          i += q.length;
          break;
        }
        if (q.length === 1 && newline(c)) break;
        if (c === "\\") i = interpolatedEscape(i, field.raw);
        else if ((c === "{" || c === "}") && at(i + 1) === c) i += 2;
        else if (c === "{") {
          literalText(literal, i);
          if (depth >= maxFields) return source.length;
          output(i, ++i, "punctuation");
          const end = code(i, depth + 1, field);
          if (typeof end !== "number") return end.resume;
          literal = i = end;
        } else i = step(i);
      }
      literalText(literal, i);
      return i;
    }

    function format(start: number, depth: number, field: Field): Boundary {
      let i = start;
      let literal = start;
      let inspectedLineEnd = -1;
      while (i < source.length) {
        const c = at(i);
        if (c === "}") {
          literalText(literal, i);
          output(i, i + 1, "punctuation");
          return i + 1;
        }
        // A newline alone can be legal in a format specifier. Resynchronize
        // only on an apparent closing short quote before a new statement. If
        // that quote already looked past a comment, do not rescan the line.
        if (c === field.recoverAtQuote && i > inspectedLineEnd) {
          let line = spaces(i + 1);
          if (at(line) === "#") line = inspectedLineEnd = lineEnd(line);
          if (newline(at(line))) {
            const next = spaces(nextLine(line));
            if (startsStatement(next)) {
              literalText(literal, i + 1);
              return { resume: next };
            }
          }
        }
        if (c === "{") {
          literalText(literal, i);
          if (depth >= maxFields) return source.length;
          output(i, ++i, "punctuation");
          const end = code(i, depth + 1, { raw: field.raw });
          if (typeof end !== "number") return end;
          literal = i = end;
        } else i = c === "\\" ? interpolatedEscape(i, field.raw) : step(i);
      }
      literalText(literal, i);
      return i;
    }

    function code(start: number, depth: number, field?: Field): Boundary {
      const matches: { indent: number; caseIndent?: number }[] = [];
      let first = !field;
      let simple = first;
      let nested = 0;
      let indent = 0;
      let indentFrozen = false;
      let pattern = false;
      let afterDot = false;
      let suiteLambdas: number | undefined;
      let lineStart = false;
      let definition: "function" | "type" | undefined;
      let i = start;
      while (i < source.length) {
        const from = i;
        const c = at(i);
        if (blank(c)) {
          if (first && !indentFrozen)
            indent = c === "\t" ? indent + (8 - (indent % 8)) : c === "\f" ? 0 : indent + 1;
          i++;
          continue;
        }
        if (newline(c)) {
          lineStart = Boolean(field?.recoverAtQuote);
          if (!field && !nested) {
            first = simple = true;
            indent = 0;
            indentFrozen = false;
            pattern = false;
            afterDot = false;
            suiteLambdas = undefined;
            definition = undefined;
          }
          i = nextLine(i);
          continue;
        }
        if (c === "#") {
          i = lineEnd(i);
          output(from, i, "comment");
          continue;
        }
        if (c === "\\" && newline(at(i + 1))) {
          // The first backslash ends the indentation prefix, not the logical line.
          if (first) indentFrozen = true;
          lineStart = false;
          i = nextLine(i + 1);
          continue;
        }
        if (lineStart && !nested && startsStatement(i)) return { resume: i };
        lineStart = false;
        if (field && !nested) {
          if (c === "}") {
            output(i, i + 1, "punctuation");
            return i + 1;
          }
          if (c === ":") {
            output(i, i + 1, "punctuation");
            return format(i + 1, depth, field);
          }
          if (c === "!" && at(i + 1) && "rsa".includes(at(i + 1))) {
            output(i, i + 2, "operator");
            i += 2;
            continue;
          }
        }
        const head = first;
        const simpleHead = simple;
        if (head) {
          for (
            let parent = matches.at(-1);
            parent && parent.indent >= indent;
            parent = matches.at(-1)
          )
            matches.pop();
        }
        first = simple = false;
        const qualified = afterDot;
        afterDot = false;
        const declared = definition;
        definition = undefined;
        if (c === "@" && head) {
          // Python accepts any decorator expression, not just a dotted name.
          i = Math.max(i + 1, decoratorEnd(i));
          output(from, i, "attribute");
          continue;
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
            output(from, i, "number");
            continue;
          }
          if (source.startsWith("...", i)) {
            i += 3;
            output(from, i, "literal");
            continue;
          }
        }
        const id = word(i);
        if (id) {
          i += id.length;
          const prefix = id.toLowerCase();
          if (prefixes.has(prefix) && quote(at(i))) i = string(from, i, prefix, depth);
          // The interpreter folds the unqualified constant; a lookup on an object is an attribute.
          else if (literals.has(id) || (id === "__debug__" && !qualified))
            output(from, i, "literal");
          else if (keywords.has(id)) {
            output(from, i, "keyword");
            if (simpleHead && id === "from") {
              // Relative import levels are punctuation. "yield from ..." has an ellipsis value.
              for (let dot = logicalSpaces(i); at(dot) === "."; dot = logicalSpaces(i)) {
                i = dot + 1;
                while (at(i) === ".") i++;
                output(dot, i, "punctuation");
              }
            }
            if (id === "class" || id === "def") definition = id === "class" ? "type" : "function";
            if (id === "if" && !nested) pattern = false;
            if (head && suiteHeads.has(id)) suiteLambdas = 0;
            if (id === "lambda" && !nested && suiteLambdas !== undefined) suiteLambdas++;
          } else if (declared) output(from, i, declared);
          else if (pattern && id === "_" && !qualified) {
            if (!nested || !classKeywordLabel(i)) output(from, i, "keyword");
          } else if (head && id === "match" && suite(i, true)) {
            matches.push({ indent });
            output(from, i, "keyword");
          } else if (head && id === "case") {
            const active = matches.at(-1);
            if (active && (active.caseIndent ?? indent) === indent && suite(i, false)) {
              active.caseIndent = indent;
              pattern = true;
              suiteLambdas = 0;
              output(from, i, "keyword");
            }
          } else if (simpleHead && (id === "type" || id === "lazy")) {
            const next = logicalSpaces(i);
            const subject = word(next);
            if (
              next > i &&
              subject &&
              (id === "type"
                ? ["[", "="].includes(at(logicalSpaces(next + subject.length)))
                : subject === "import" || subject === "from")
            ) {
              output(from, i, "keyword");
              if (id === "type") definition = "type";
              else simple = true; // The following import/from still introduces the import statement.
            }
          }
          continue;
        }
        operator.lastIndex = i;
        const op = operator.exec(source);
        if (op) {
          i = operator.lastIndex;
          output(from, i, "operator");
        } else if (punctuation.includes(c)) {
          // Whitespace, comments and line joins don't change the previous token.
          afterDot = c === ".";
          if (open.includes(c)) nested++;
          if (close.includes(c)) nested = Math.max(0, nested - 1);
          if (c === ":" && !nested) {
            pattern = false;
            // Lambda parameters also end with ':', but do not start a simple suite.
            if (suiteLambdas === 0) {
              simple = true;
              suiteLambdas = undefined;
            } else if (suiteLambdas !== undefined) suiteLambdas--;
          }
          if (c === ";" && !field && !nested) simple = true;
          output(from, ++i, "punctuation");
        } else i = step(i);
      }
      return i;
    }
    code(Number(at(0) === "\uFEFF"), 0);
  },
};
