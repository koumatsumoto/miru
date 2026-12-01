import type { Language } from "../index.ts";

const keywords = new Set(
  (
    "ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN CONSTRAINT " +
    "COMMIT CONFLICT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED " +
    "DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING " +
    "FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD KEY " +
    "INTERSECT INTO IS ISNULL JOIN LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULLS OF OFFSET ON OR " +
    "ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES " +
    "REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT " +
    "SET STRICT TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING " +
    "VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT"
  ).split(" "),
);
const literals = new Set(["TRUE", "FALSE", "NULL"]);
const operators = new Set(["->", "||", "==", "!=", "<=", ">=", "<>", "<<", ">>"]);
const identifier = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
const identifierTail = /[A-Za-z0-9_$\u0080-\uffff]+/y;
const bindName = /(?:::)*[A-Za-z0-9_$\u0080-\uffff](?:[A-Za-z0-9_$\u0080-\uffff]|::)*/y;
const parameterIndex = /[0-9]+/y;
const number =
  /(?:0[xX][0-9A-Fa-f](?:_?[0-9A-Fa-f])*|(?:[0-9](?:_?[0-9])*(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?)/y;

function quoteEnd(source: string, at: number, close: string, doubled: boolean) {
  while (at < source.length) {
    if (source[at++] === close) {
      if (!doubled || source[at] !== close) break;
      at++;
    }
  }
  return at;
}

export const sql: Language = {
  id: "sql",
  aliases: [],
  extensions: [".sql"],
  scan({ source, emit }) {
    let at = 0;
    while (at < source.length) {
      const start = at;
      const c = source.charAt(at++);
      const next = source.charAt(at);
      if (c === "\ufeff") continue;
      if (c === "-" && next === "-") {
        // In SQLite a lone CR is still part of the comment.
        const lf = source.indexOf("\n", at + 1);
        at = lf < 0 ? source.length : lf;
        emit(start, lf >= 0 && source[lf - 1] === "\r" ? lf - 1 : at, "comment");
      } else if (c === "/" && next === "*") {
        const end = source.indexOf("*/", at + 1);
        at = end < 0 ? source.length : end + 2;
        emit(start, at, "comment");
      } else if (c === "'" || c === '"' || c === "`" || c === "[") {
        at = quoteEnd(source, at, c === "[" ? "]" : c, c !== "[");
        emit(start, at, c === "'" ? "string" : "property");
      } else if ((c === "X" || c === "x") && next === "'") {
        at = quoteEnd(source, at + 1, "'", true);
        emit(start, at, "string");
      } else if (source.startsWith("->>", start)) {
        at += 2;
        emit(start, at, "operator");
      } else if (operators.has(source.slice(start, start + 2))) {
        at++;
        emit(start, at, "operator");
      } else if (c === "?") {
        parameterIndex.lastIndex = at;
        if (parameterIndex.test(source)) at = parameterIndex.lastIndex;
        emit(start, at, "property");
      } else if (c === ":" || c === "@" || c === "$" || (c === "#" && !/[0-9]/u.test(next))) {
        // Numeric # registers are internal to SQLite; only named # binds use this path.
        bindName.lastIndex = at;
        if (bindName.test(source)) {
          at = bindName.lastIndex;
          // SQLite's named bind token can include namespaces and one opaque index.
          if (source[at] === "(") {
            at++;
            while (at < source.length && !") \t\n\r\v\f\0".includes(source.charAt(at))) at++;
            if (source[at] !== ")") continue;
            at++;
          }
          emit(start, at, "property");
        } else if (c === ":" && next === ":") emit(start, ++at, "operator");
      } else if ((c >= "0" && c <= "9") || (c === "." && next >= "0" && next <= "9")) {
        number.lastIndex = start;
        if (number.test(source)) {
          at = number.lastIndex;
          identifierTail.lastIndex = at;
          // An incomplete or invalid number followed by an identifier is not a keyword.
          if (identifierTail.test(source)) at = identifierTail.lastIndex;
          else emit(start, at, "number");
        }
      } else if (",.;()".includes(c)) emit(start, at, "punctuation");
      else if ("+-*/%<>=!&|~".includes(c)) emit(start, at, "operator");
      else {
        identifier.lastIndex = start;
        const word = identifier.exec(source)?.[0];
        if (!word) continue;
        at = identifier.lastIndex;
        if (!/^[A-Za-z_]+$/.test(word)) continue;
        const upper = word.toUpperCase();
        if (keywords.has(upper)) emit(start, at, "keyword");
        else if (literals.has(upper)) emit(start, at, "literal");
      }
    }
  },
};
