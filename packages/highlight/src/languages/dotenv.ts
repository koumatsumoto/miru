import type { Language } from "../index.ts";

const horizontal = (char: string | undefined) => char === " " || char === "\t";
const newline = (char: string | undefined) => char === "\n" || char === "\r";

export const dotenv: Language = {
  id: "dotenv",
  filenames: [".env", ".dev.vars.example"],
  filenamePrefixes: [".env."],
  extensions: [],
  aliases: ["env"],
  scan({ source, emit }) {
    const assignment = /(?:(export)[ \t]+)?([A-Za-z_]\w*)[ \t]*(=)/duy;
    let at = source.charCodeAt(0) === 0xfeff ? 1 : 0;
    while (at < source.length) {
      while (horizontal(source[at])) at++;
      assignment.lastIndex = at;
      const parts = assignment.exec(source)?.indices;
      const prefix = parts?.[1];
      const key = parts?.[2];
      const equals = parts?.[3];
      if (key && equals) {
        if (prefix) emit(...prefix, "keyword");
        emit(...key, "property");
        emit(...equals, "operator");
        at = equals[1];
        while (horizontal(source[at])) at++;
        const start = at;
        const quote = source[at];
        if (quote === "'" || quote === '"' || quote === "`") {
          // Same quote closes a Node-style dotenv value; this isn't shell quoting.
          const end = source.indexOf(quote, at + 1);
          at = end < 0 ? source.length : end + 1;
          emit(start, at, "string");
        } else {
          while (at < source.length && !newline(source[at]) && source[at] !== "#") at++;
          let end = at;
          while (end > start && horizontal(source[end - 1])) end--;
          if (end > start) emit(start, end, "string");
        }
      }
      while (at < source.length && !newline(source[at]) && source[at] !== "#") at++;
      if (source[at] === "#") {
        const start = at;
        while (at < source.length && !newline(source[at])) at++;
        emit(start, at, "comment");
      }
      if (source[at] === "\r" && source[at + 1] === "\n") at++;
      at++;
    }
  },
};
