import type { Block, DocumentNode, Inline } from "../../src/index.ts";

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function href(text: string) {
  return escape(
    encodeURI(text)
      .replace(/%25(?=[a-f\d]{2})/giu, "%")
      .replaceAll("[", "%5B")
      .replaceAll("]", "%5D"),
  );
}
function raw(text: string, gfm: boolean) {
  return gfm
    ? text.replace(
        /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?=[ />\t\n]))/giu,
        "&lt;",
      )
    : text;
}
export function renderSpecHtml(doc: DocumentNode, gfm: boolean): string {
  function plain(nodes: Inline[]): string {
    return nodes
      .map((n) =>
        n.kind === "text" || n.kind === "codeSpan"
          ? n.value
          : "children" in n
            ? plain(n.children)
            : n.kind === "softBreak" || n.kind === "hardBreak"
              ? "\n"
              : "",
      )
      .join("");
  }
  function inline(nodes: Inline[]): string {
    return nodes
      .map((n) => {
        switch (n.kind) {
          case "text":
            return escape(n.value);
          case "codeSpan":
            return "<code>" + escape(n.value) + "</code>";
          case "softBreak":
            return "\n";
          case "hardBreak":
            return "<br />\n";
          case "rawHtml":
            return raw(n.value, gfm);
          case "image":
            return (
              '<img src="' +
              href(n.destination) +
              '" alt="' +
              escape(plain(n.children)) +
              '"' +
              (n.title === null ? "" : ' title="' + escape(n.title) + '"') +
              " />"
            );
          case "link":
            return (
              '<a href="' +
              href(n.destination) +
              '"' +
              (n.title === null ? "" : ' title="' + escape(n.title) + '"') +
              ">" +
              inline(n.children) +
              "</a>"
            );
          case "strong":
            return "<strong>" + inline(n.children) + "</strong>";
          case "emphasis":
            return "<em>" + inline(n.children) + "</em>";
          case "delete":
            return "<del>" + inline(n.children) + "</del>";
        }
      })
      .join("");
  }
  function blocks(nodes: Block[]): string {
    return nodes.map(block).join("");
  }
  function block(node: Block): string {
    switch (node.kind) {
      case "definition":
        return "";
      case "rawHtml":
        return raw(node.value, gfm).replace(/\n?$/u, "\n");
      case "paragraph":
        return "<p>" + inline(node.children) + "</p>\n";
      case "heading":
        return "<h" + node.level + ">" + inline(node.children) + "</h" + node.level + ">\n";
      case "thematicBreak":
        return "<hr />\n";
      case "blockQuote":
        return "<blockquote>\n" + blocks(node.children) + "</blockquote>\n";
      case "codeBlock": {
        const language = node.info.split(/[ \t]/u)[0];
        return (
          "<pre><code" +
          (language ? ' class="language-' + escape(language) + '"' : "") +
          ">" +
          escape(node.value) +
          "</code></pre>\n"
        );
      }
      case "list": {
        const tag = node.ordered ? "ol" : "ul";
        const attrs = node.ordered && node.start !== 1 ? ' start="' + node.start + '"' : "";
        return (
          "<" +
          tag +
          attrs +
          ">\n" +
          node.children
            .map((item) => {
              const parts = item.children.filter((child) => child.kind !== "definition");
              let text = "";
              const checkbox = item.task
                ? "<input " +
                  (item.task === "checked" ? 'checked="" ' : "") +
                  'disabled="" type="checkbox"> '
                : "";
              for (const [i, child] of parts.entries()) {
                if (child.kind === "paragraph" && node.tight) text += inline(child.children);
                else if (child.kind === "paragraph" && i === 0 && checkbox)
                  text += "\n<p>" + checkbox + inline(child.children) + "</p>\n";
                else text += (text === "" || !text.endsWith("\n") ? "\n" : "") + block(child);
              }
              return "<li>" + (node.tight ? checkbox : "") + text + "</li>\n";
            })
            .join("") +
          "</" +
          tag +
          ">\n"
        );
      }
      case "table": {
        const row = (cells: typeof node.header, tag: string) =>
          "<tr>\n" +
          cells
            .map(
              (cell, i) =>
                "<" +
                tag +
                (node.align[i] ? ' align="' + node.align[i] + '"' : "") +
                ">" +
                inline(cell.children) +
                "</" +
                tag +
                ">\n",
            )
            .join("") +
          "</tr>\n";
        return (
          "<table>\n<thead>\n" +
          row(node.header, "th") +
          "</thead>\n" +
          (node.rows.length
            ? "<tbody>\n" + node.rows.map((r) => row(r, "td")).join("") + "</tbody>\n"
            : "") +
          "</table>\n"
        );
      }
    }
  }
  return blocks(doc.children);
}
