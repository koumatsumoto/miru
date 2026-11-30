import { decodeCharacterReferences } from "@koumatsumoto/miru-markdown";

const tag = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?=[ \t\r\n/>])/y;
const attribute =
  /[ \t\r\n]+([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)'|([^ \t\r\n"'=<>\x60]+)))?/y;
const endTag = /[ \t\r\n]*\/?>/y;
type Allowed = "details" | "summary" | "br" | "kbd" | "img";

interface Callbacks {
  text(parent: HTMLElement, value: string): void;
  element(parent: HTMLElement, name: Allowed): HTMLElement;
  image(parent: HTMLElement, attrs: Map<string, string>): void;
}
interface Level {
  name: Allowed;
  node: HTMLElement;
}
export class RawHtml {
  private levels: Level[] = [];
  private root: HTMLElement;
  private render: Callbacks;
  private inline: boolean;
  constructor(root: HTMLElement, render: Callbacks, inline = false) {
    this.root = root;
    this.render = render;
    this.inline = inline;
  }
  get parent() {
    return this.levels.at(-1)?.node ?? this.root;
  }
  append(input: string) {
    const literal = (value: string) => this.render.text(this.parent, value);
    const plain = (value: string) => literal(decodeCharacterReferences(value));
    for (let i = 0; i < input.length;) {
      const start = input.indexOf("<", i);
      if (start < 0) {
        plain(input.slice(i));
        return;
      }
      if (start > i) plain(input.slice(i, start));
      i = start;
      const special = input.startsWith("<!--", i)
        ? "-->"
        : input.startsWith("<![CDATA[", i)
          ? "]]>"
          : input.startsWith("<?", i)
            ? "?>"
            : input.startsWith("<!", i)
              ? ">"
              : undefined;
      if (special) {
        const end = input.indexOf(special, i + 2);
        i = end < 0 ? input.length : end + special.length;
        literal(input.slice(start, i));
        continue;
      }
      tag.lastIndex = start;
      const found = tag.exec(input);
      const tagName = found?.[1];
      if (!tagName) {
        literal("<");
        i++;
        continue;
      }
      const closing = input[start + 1] === "/";
      i = tag.lastIndex;
      const attrs = new Map<string, string>();
      while (!closing) {
        attribute.lastIndex = i;
        const pair = attribute.exec(input);
        if (!pair?.[1]) break;
        i = attribute.lastIndex;
        const key = pair[1].toLowerCase();
        if (!attrs.has(key))
          attrs.set(key, decodeCharacterReferences(pair[2] ?? pair[3] ?? pair[4] ?? ""));
      }
      endTag.lastIndex = i;
      const end = endTag.exec(input);
      if (!end) {
        literal(input.slice(start, i));
        continue;
      }
      i = endTag.lastIndex;
      const name = tagName.toLowerCase();
      const valid =
        name === "kbd" ||
        name === "br" ||
        name === "img" ||
        (name === "details" && !this.inline) ||
        (name === "summary" && !this.inline);
      if (!valid) {
        literal(input.slice(start, i));
        continue;
      }
      if (closing) {
        if (this.levels.at(-1)?.name === name) this.levels.pop();
        else if (name !== "summary" || this.levels.some((level) => level.name === "summary"))
          literal(input.slice(start, i));
        continue;
      }
      if (name === "img") {
        this.render.image(this.parent, attrs);
        continue;
      }
      if (name === "br") {
        this.render.element(this.parent, name);
        continue;
      }
      if (name === "summary" && this.parent.localName !== "details") continue;
      const node = this.render.element(this.parent, name);
      if (name === "details" && attrs.has("open")) node.setAttribute("open", "");
      this.levels.push({ name, node });
    }
  }
}
