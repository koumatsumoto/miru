import type { Language, ScanContext, TokenKind } from "../index.ts";
import { lineTerminator, skipTrivia } from "./ecmascript-trivia.ts";
import { jsxOpening, scanJsx } from "./jsx.ts";

const words = (text: string, extra?: ReadonlySet<string>) =>
  new Set([...text.split(" "), ...(extra ?? [])]);
const contextualKeywords = words("as async from get set using");
const reservedTypeWords = words("enum implements interface private protected public");
const keywords = words(
  "await break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return static super switch throw try typeof var void while with yield",
  contextualKeywords,
);
const types = words(
  "abstract accessor asserts declare infer is keyof namespace out override readonly satisfies type unique",
  reservedTypeWords,
);
const builtinTypes = words(
  "any bigint boolean never number object string symbol undefined unknown",
);
const literals = words("false null this true");
const beforeExpression = words(
  "await case delete do else in instanceof new return throw typeof void yield",
);
const control = words("if while for with catch switch");
const blockLead = words("catch do else finally try");
// A bare name immediately after one of these cannot end the constraint of a conditional type.
const valueChoiceStarts = words("= ( [ , return throw yield");
const nestingLimit = 128;
const operator =
  />>>=|===|!==|\*\*=|>>>|>>=|<<=|\?\?=|&&=|\|\|=|=>|\.\.\.|\?\.(?![0-9])|==|!=|<=|>=|\+\+|--|\*\*|&&|\|\||\?\?|<<|>>|[-+*/%&|^]=|[=+*/%!~<>?:&|^-]/y;

export function ecmascript(id: string, extensions: string[], aliases: string[]): Language {
  return {
    id,
    extensions,
    aliases,
    scan(ctx) {
      scan(ctx, id === "typescript" || id === "tsx", id === "jsx" || id === "tsx");
    },
  };
}
function scan(ctx: ScanContext, typed: boolean, jsx: boolean, inTypeArguments = false) {
  const { source, emit } = ctx;
  const identifier =
    /#?(?:[$_\p{ID_Start}]|\\u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\}))(?:[$\u200c\u200d\p{ID_Continue}]|\\u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\}))*/uy;
  const number =
    /(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*n?|0[bB][01](?:_?[01])*n?|0[oO][0-7](?:_?[0-7])*n?|(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?n?)/y;
  const operators = new RegExp(operator);
  function lineEnd(at: number) {
    while (at < source.length && !lineTerminator.test(source.charAt(at))) at++;
    return at;
  }
  function quoted(at: number, quote: string) {
    let i = at + 1;
    // LS and PS can occur literally in a quoted string, unlike bare CR and LF.
    while (i < source.length && source[i] !== "\r" && source[i] !== "\n") {
      if (source[i++] === "\\")
        i = Math.min(source.length, i + (source.startsWith("\r\n", i) ? 2 : 1));
      else if (source[i - 1] === quote) break;
    }
    return i;
  }
  function template(at: number, depth: number): number {
    let start = at;
    let i = at + 1;
    while (i < source.length) {
      const c = source[i++];
      if (c === "\x60") break;
      if (c === "\\") i = Math.min(source.length, i + 1);
      else if (c === "$" && source[i] === "{" && depth < nestingLimit) {
        if (i - 1 > start) emit(start, i - 1, "string");
        emit(i - 1, ++i, "punctuation");
        i = code(i, true, depth + 1);
        start = i;
      }
    }
    if (i > start) emit(start, i, "string");
    return i;
  }
  function regexp(at: number) {
    let set = false;
    for (let i = at + 1; i < source.length; i++) {
      const c = source.charAt(i);
      if (lineTerminator.test(c)) break;
      if (c === "\\") {
        if (lineTerminator.test(source[i + 1] ?? "")) break;
        i++;
      } else if (c === "[") set = true;
      else if (c === "]") set = false;
      else if (c === "/" && !set) {
        i++;
        while (/[a-z]/iu.test(source[i] ?? "")) i++;
        return i;
      }
    }
    return undefined;
  }
  function code(start: number, expression: boolean, depth: number): number {
    let i = start;
    let expectsValue = true;
    let statement = !expression && !inTypeArguments;
    let afterDot = false;
    let possibleLabel = false;
    let previous = "";
    let typeHint = false;
    let nextChoiceArm = expression && !inTypeArguments ? skipTrivia(source, start) : -1;
    let pendingChoices = 0;
    let valueColon = -1;
    let declarationLead = false;
    let lineBreak = false;
    let pendingStatementEnd: "jump" | "complete" | undefined;
    const parens: string[] = [];
    const braces: boolean[] = [];
    const declarations: { parenDepth: number; braceDepth: number; needsParameters: boolean }[] = [];
    function currentDeclaration() {
      const body = declarations.at(-1);
      if (body?.parenDepth === parens.length && body.braceDepth === braces.length) return body;
      return undefined;
    }
    while (i < source.length) {
      const at = i;
      const char = source.charAt(i++);
      const next = source[i];
      if (/\s/u.test(char)) {
        lineBreak ||= lineTerminator.test(char);
        continue;
      }
      if ((at === 0 && char === "#" && next === "!") || (char === "/" && next === "/")) {
        i = lineEnd(i + 1);
        emit(at, i, "comment");
        continue;
      }
      if (char === "/" && next === "*") {
        const end = source.indexOf("*/", i + 1);
        i = end < 0 ? source.length : end + 2;
        lineBreak ||= lineTerminator.test(source.slice(at, i));
        emit(at, i, "comment");
        continue;
      }
      const pendingEnd = pendingStatementEnd;
      pendingStatementEnd = undefined;
      // A line break ends a bare return or debugger, or a jump with or without a label.
      if (pendingEnd && lineBreak) expectsValue = statement = true;
      const startsStatement = statement;
      const startsDeclaration = startsStatement || declarationLead;
      const afterValue: boolean = !expectsValue;
      const lineBreakBefore = lineBreak;
      statement = char === ":" && possibleLabel;
      possibleLabel = false;
      declarationLead = false;
      lineBreak = false;
      if (char === "'" || char === '"') {
        i = quoted(at, char);
        emit(at, i, "string");
        expectsValue = false;
        typeHint = false;
        continue;
      }
      if (char === "\x60") {
        i = template(at, depth);
        expectsValue = false;
        typeHint = false;
        continue;
      }
      if (char === "/" && expectsValue) {
        const end = regexp(at);
        if (end) {
          i = end;
          emit(at, i, "regexp");
          expectsValue = false;
          continue;
        }
      }
      if (
        jsx &&
        char === "<" &&
        expectsValue &&
        depth < nestingLimit &&
        jsxOpening(source, at, typed)
      ) {
        i = scanJsx(
          ctx,
          at,
          nestingLimit - depth - 1,
          (next, attributeDepth) => code(next, true, depth + attributeDepth + 1),
          typed
            ? (start, end) =>
                scan(
                  {
                    ...ctx,
                    source: source.slice(start, end),
                    emit: (from, to, kind) => emit(start + from, start + to, kind),
                  },
                  true,
                  false,
                  true,
                )
            : undefined,
        );
        expectsValue = false;
        continue;
      }
      number.lastIndex = at;
      identifier.lastIndex = at;
      if (number.exec(source)) {
        i = number.lastIndex;
        emit(at, i, "number");
        expectsValue = false;
        typeHint = false;
        continue;
      }
      const id = identifier.exec(source);
      if (id) {
        const word = id[0];
        i = identifier.lastIndex;
        const after = skipTrivia(source, i);
        const following = source[after];
        // Trace only named operands connected by ? and :. Exact source positions
        // break the chain on any other syntax (notably a typed arrow parameter).
        if (!inTypeArguments) {
          const inChoice = at === nextChoiceArm;
          if (following === "?" && (inChoice || !typed || valueChoiceStarts.has(previous))) {
            pendingChoices = (inChoice ? pendingChoices : 0) + 1;
            nextChoiceArm = skipTrivia(source, after + 1);
          } else if (inChoice && pendingChoices > 0 && following === ":") {
            valueColon = after;
            pendingChoices--;
            nextChoiceArm = skipTrivia(source, after + 1);
          }
        }
        const forOf: boolean =
          word === "of" &&
          parens.at(-1) === "for" &&
          afterValue &&
          !afterDot &&
          !["const", "let", "var", "using"].includes(previous);
        let kind: TokenKind | undefined;
        // A bare value immediately after a conditional ? is not the owner of its colon.
        if (
          afterDot ||
          (following === ":" &&
            after !== valueColon &&
            previous !== "?" &&
            !keywords.has(word) &&
            !typeHint)
        )
          kind = "property";
        else if (literals.has(word)) kind = "literal";
        else if (
          previous === "function" &&
          (following === "(" || (typed && following === "<")) &&
          (contextualKeywords.has(word) || (!keywords.has(word) && !reservedTypeWords.has(word)))
        )
          kind = "function";
        else if (forOf || keywords.has(word) || (typed && types.has(word))) kind = "keyword";
        else if (
          typed &&
          (inTypeArguments ||
            typeHint ||
            builtinTypes.has(word) ||
            previous === "interface" ||
            previous === "type" ||
            previous === "class")
        )
          kind = "type";
        else if (previous === "function" || following === "(") kind = "function";
        if (kind) emit(at, i, kind);
        if (pendingEnd === "jump" && !lineBreakBefore) pendingStatementEnd = "complete";
        else if (kind === "keyword") {
          if (word === "break" || word === "continue") pendingStatementEnd = "jump";
          else if (word === "debugger" || (word === "return" && braces.length > 0))
            pendingStatementEnd = "complete";
        }
        // Comments and whitespace may separate a statement label from its colon.
        // Object keys are in expression context; switch arms use distinct syntax.
        possibleLabel =
          startsStatement &&
          !afterDot &&
          !word.startsWith("#") &&
          !literals.has(word) &&
          word !== "case" &&
          word !== "default";
        afterDot = false;
        expectsValue =
          kind === "keyword" &&
          (forOf || beforeExpression.has(word) || (word === "default" && previous === "export"));
        statement = kind === "keyword" && blockLead.has(word);
        // An interface needs its name on the same line. In a script a bare
        // identifier named interface can instead end a statement at a line break.
        let interfaceHead = false;
        if (typed && word === "interface" && !lineTerminator.test(source.slice(i, after))) {
          identifier.lastIndex = after;
          interfaceHead = identifier.test(source);
        }
        // These heads cannot extend a preceding value across a line break.
        // An async head only leads into a declaration if the next tokens form one.
        // Do not infer a boundary inside groups, JSX expressions, or type-argument slices.
        const declarationAfterLineBreak =
          lineBreakBefore &&
          afterValue &&
          !afterDot &&
          !expression &&
          !inTypeArguments &&
          parens.length === 0 &&
          braces.length === 0 &&
          (word === "function" ||
            word === "class" ||
            word === "export" ||
            word === "async" ||
            interfaceHead);
        if ((startsDeclaration || declarationAfterLineBreak) && kind === "keyword") {
          declarationLead = ["export", "default", "async"].includes(word);
          if (word === "function" || word === "class" || interfaceHead)
            declarations.push({
              parenDepth: parens.length,
              braceDepth: braces.length,
              needsParameters: word === "function",
            });
        }
        typeHint =
          typed &&
          kind === "keyword" &&
          ["as", "satisfies", "extends", "keyof", "infer", "implements"].includes(word);
        if (kind === "property") previous = "";
        else if (word !== "await" || previous !== "for") previous = word;
        continue;
      }
      // A declaration body ends a statement, unlike a class/function expression.
      // Do not guess where a typed declaration's generic or return type ends.
      if (typed && (char === "<" || char === ":") && currentDeclaration()) declarations.pop();
      if (char === "(") {
        parens.push(control.has(previous) ? previous : "");
        expectsValue = true;
      } else if (char === ")") {
        expectsValue = statement = Boolean(parens.pop());
        const body = currentDeclaration();
        if (body) body.needsParameters = false;
      } else if (char === "{") {
        const declaration = currentDeclaration()?.needsParameters === false;
        if (declaration) declarations.pop();
        const block = startsStatement || declaration;
        braces.push(block);
        statement = block || previous === "=>";
        expectsValue = true;
      } else if (char === "}") {
        emit(at, i, "punctuation");
        if (expression && braces.length === 0) return i;
        expectsValue = statement = braces.pop() ?? false;
        previous = char;
        continue;
      } else if (char === "]") expectsValue = false;
      else expectsValue = true;
      operators.lastIndex = at;
      const op = operators.exec(source);
      if (op) {
        i = operators.lastIndex;
        emit(at, i, "operator");
        afterDot = op[0] === "?.";
        // With a same-line operand to the left these operators are postfix.
        if (
          afterValue &&
          !lineBreakBefore &&
          (op[0] === "++" || op[0] === "--" || (typed && op[0] === "!"))
        )
          expectsValue = false;
        typeHint = typed && char === ":" && at !== valueColon;
      } else {
        if (/[()[\]{},;.]/u.test(char)) emit(at, i, "punctuation");
        afterDot = char === ".";
        if (afterDot) expectsValue = false;
        typeHint = false;
      }
      if (char === ";") {
        if (!parens.length) statement = true;
        if (currentDeclaration()) declarations.pop();
      }
      // A generator star is part of the function head, not the owner of its name.
      if (previous !== "function" || op?.[0] !== "*") previous = op?.[0] ?? char;
    }
    return i;
  }
  code(0, false, 0);
}
