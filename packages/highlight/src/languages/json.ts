import type { Language } from "../index.ts";

export function jsonLanguage(comments: boolean): Language {
  const id = comments ? "jsonc" : "json";
  return {
    id,
    ...(comments ? { filenames: ["tsconfig.json", "jsconfig.json"] } : {}),
    extensions: comments ? [".jsonc"] : [".json", ".webmanifest"],
    aliases: [],
    scan({ source, emit }) {
      const stack: Array<{ object: boolean; key: boolean }> = [];
      const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
      const word = /[a-zA-Z_$][\w$]*/y;
      for (let i = 0; i < source.length;) {
        const start = i;
        const c = source.charAt(i++);
        const parent = stack.at(-1);
        if (c === '"') {
          while (i < source.length && !/[\r\n]/u.test(source.charAt(i))) {
            if (source[i++] === '"') break;
            // JSON has no backslash-newline continuation, even while editing.
            if (source[i - 1] === "\\" && i < source.length && !/[\r\n]/u.test(source.charAt(i)))
              i++;
          }
          emit(start, i, parent?.object && parent.key ? "property" : "string");
        } else if (c === "{" || c === "[") {
          stack.push({ object: c === "{", key: c === "{" });
          emit(start, i, "punctuation");
        } else if (c === "}" || c === "]" || c === "," || c === ":") {
          if (c === "}" || c === "]") stack.pop();
          else if (parent?.object) parent.key = c === ",";
          emit(start, i, "punctuation");
        } else if (c === "/" && (source[i] === "/" || source[i] === "*")) {
          if (source[i++] === "/") {
            while (i < source.length && !/[\r\n]/u.test(source.charAt(i))) i++;
          } else {
            const end = source.indexOf("*/", i);
            i = end < 0 ? source.length : end + 2;
          }
          if (comments) emit(start, i, "comment");
        } else {
          number.lastIndex = word.lastIndex = start;
          const hit = number.exec(source);
          if (hit) {
            i = number.lastIndex;
            emit(start, i, "number");
          } else if (/^[a-zA-Z_$]$/u.test(c)) {
            const value = word.exec(source);
            if (value) {
              i = word.lastIndex;
              if (["true", "false", "null"].includes(value[0])) emit(start, i, "literal");
            }
          }
        }
      }
    },
  };
}
