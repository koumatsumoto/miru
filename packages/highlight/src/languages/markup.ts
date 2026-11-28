import type { Language, ScanContext } from "../types.ts";

const htmlName = /[A-Za-z][^\t\n\f\r />=<"']*/y;
const htmlAttribute = /[^\t\n\f\r />=<"']+/y;
const xmlName = /[:_\p{L}][:_\p{L}\p{M}\p{N}.-]*/uy;
const reference = /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[:_\p{L}][:_\p{L}\p{M}\p{N}.-]*);/uy;
const htmlDoctype = /<!doctype(?=[\t\n\f\r >])/iy;
const xmlDoctype = /<!DOCTYPE(?=[\t\n\r ])/y;
const space = /[\t\n\f\r ]/u;
const rawTags = new Set(["script", "style", "title", "textarea"]);

function matchEnd(pattern: RegExp, source: string, from: number) {
  pattern.lastIndex = from;
  return pattern.test(source) ? pattern.lastIndex : from;
}

function delimiterEnd(source: string, delimiter: string, from: number) {
  const at = source.indexOf(delimiter, from);
  return at < 0 ? source.length : at + delimiter.length;
}

function declarationEnd(source: string, from: number, xml: boolean) {
  let subset = false;
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'") i = delimiterEnd(source, c, i + 1) - 1;
    else if (xml && source.startsWith("<!--", i)) i = delimiterEnd(source, "-->", i + 4) - 1;
    else if (xml && source.startsWith("<?", i)) i = delimiterEnd(source, "?>", i + 2) - 1;
    else if (xml && c === "[") subset = true;
    else if (xml && c === "]") subset = false;
    else if (c === ">" && !subset) return i + 1;
  }
  return source.length;
}

function rawEnd(source: string, from: number, tag: string) {
  for (let i = source.indexOf("</", from); i >= 0; i = source.indexOf("</", i + 2)) {
    const end = i + 2 + tag.length;
    const delimiter = source[end];
    if (
      delimiter &&
      (delimiter === ">" || delimiter === "/" || space.test(delimiter)) &&
      source.slice(i + 2, end).toLowerCase() === tag
    )
      return i;
  }
  return source.length;
}

function scanMarkup({ source, emit }: ScanContext, xml: boolean) {
  const names = xml ? xmlName : htmlName;
  const attributes = xml ? xmlName : htmlAttribute;
  const doctype = xml ? xmlDoctype : htmlDoctype;

  function references(from: number, to: number, isValue: boolean) {
    let start = from;
    for (let i = from; i < to; i++) {
      if (source[i] !== "&") continue;
      const end = matchEnd(reference, source, i);
      if (end > i && end <= to) {
        if (isValue && i > start) emit(start, i, "string");
        emit(i, end, "literal");
        start = end;
        i = end - 1;
      }
    }
    if (isValue && to > start) emit(start, to, "string");
  }

  for (let i = 0; i < source.length;) {
    if (source[i] === "&") {
      const end = matchEnd(reference, source, i);
      if (end > i) {
        emit(i, end, "literal");
        i = end;
      } else i++;
      continue;
    }
    if (source[i] !== "<") {
      i++;
      continue;
    }
    if (source.startsWith("<!--", i)) {
      const end = delimiterEnd(source, "-->", i + 4);
      emit(i, end, "comment");
      i = end;
      continue;
    }
    if (xml && source.startsWith("<![CDATA[", i)) {
      const end = delimiterEnd(source, "]]>", i + 9);
      emit(i, end, "string");
      i = end;
      continue;
    }
    const head = matchEnd(doctype, source, i);
    if (head > i || (xml && source.startsWith("<?", i))) {
      const end = head > i ? declarationEnd(source, head, xml) : delimiterEnd(source, "?>", i + 2);
      emit(i, end, "keyword");
      i = end;
      continue;
    }
    const closing = source[i + 1] === "/";
    const start = i + (closing ? 2 : 1);
    const end = matchEnd(names, source, start);
    if (end === start) {
      i++;
      continue;
    }
    emit(i, start, "punctuation");
    emit(start, end, "tag");
    const tag = xml || closing ? "" : source.slice(start, end).toLowerCase();
    i = end;
    let ending = false;
    let selfClosing = false;
    while (i < source.length) {
      const c = source[i];
      if (c === ">" || source.startsWith("/>", i)) {
        selfClosing = c === "/";
        const next = i + (selfClosing ? 2 : 1);
        emit(i, next, "punctuation");
        i = next;
        ending = true;
        break;
      }
      if (c === "<") break;
      const attr = matchEnd(attributes, source, i);
      if (attr === i) {
        i++;
        continue;
      }
      emit(i, attr, "attribute");
      i = attr;
      while (i < source.length && space.test(source[i])) i++;
      if (source[i] !== "=") continue;
      emit(i, i + 1, "operator");
      i++;
      while (i < source.length && space.test(source[i])) i++;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        const end = delimiterEnd(source, quote, i + 1);
        references(i, end, true);
        i = end;
      } else if (!xml) {
        const start = i;
        while (i < source.length && source[i] !== ">" && !space.test(source[i])) i++;
        references(start, i, true);
      }
    }
    if (ending && !selfClosing && rawTags.has(tag)) {
      const end = rawEnd(source, i, tag);
      // RCDATA references are visible; script/style payload is not scanned as code.
      if (tag === "title" || tag === "textarea") references(i, end, false);
      i = end;
    }
  }
}

export const html: Language = {
  id: "html",
  extensions: [".html", ".htm"],
  aliases: ["htm"],
  scan: (context) => scanMarkup(context, false),
};

export const xml: Language = {
  id: "xml",
  extensions: [".xml", ".xbrl", ".xsd", ".svg"],
  aliases: ["xbrl", "xsd", "svg"],
  scan: (context) => scanMarkup(context, true),
};
