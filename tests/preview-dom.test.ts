import { MarkdownLimitError, parseMarkdown } from "@koumatsumoto/miru-markdown";
import { expect, it, vi } from "vite-plus/test";
import { disposePreview, renderPreview, renderSource } from "../src/web/preview/document";
import { resolveImages } from "../src/web/preview/images";
import * as reading from "../src/web/reading/worker-client";
import { markdownDom } from "../src/web/preview/markdown-dom";

interface FixtureElement {
  localName: string;
  childNodes: FixtureElement[];
  readonly children: FixtureElement[];
  readonly textContent: string;
  append(node: FixtureElement): void;
}

function elementFixture(localName = "", value = ""): FixtureElement {
  const childNodes: FixtureElement[] = [];
  return {
    localName,
    childNodes,
    get children() {
      return childNodes.filter((node) => node.localName);
    },
    get textContent() {
      return value + childNodes.map((node) => node.textContent).join("");
    },
    append(node: FixtureElement) {
      childNodes.push(node);
    },
  };
}

it.each([127, 128, 129])("bounds DOM construction at 128 reading sections (%i)", (depth) => {
  const source = "<details>".repeat(depth) + "Notes" + "</details>".repeat(depth);
  const ast = parseMarkdown(source, {
    dialect: "gfm",
    limits: { maxNodes: 100_000, maxDepth: 128 },
  });
  // Count element creation, not just the fallback that's visible after rejection.
  const createElement = vi.fn(elementFixture);
  const doc = {
    body: elementFixture("body"),
    createElement,
    createTextNode: () => elementFixture(),
  } as unknown as Document;
  const render = () => markdownDom(doc, ast, source, new Map());
  if (depth > 128) {
    let failure: unknown;
    try {
      render();
    } catch (error) {
      failure = error;
    }
    expect(failure).toHaveProperty("message", "Preview DOM nesting limit");
    expect(failure).not.toBeInstanceOf(MarkdownLimitError);
  } else expect(render().root).toBe(doc.body);
  expect(createElement).toHaveBeenCalledTimes(Math.min(depth, 128));
});

it("displays quoted fence breaks without rewriting the highlight or diagram input", () => {
  const original = "print('猫🐈')  \rprint('夜')\r\n";
  const source =
    "> ~~~py\r\n> print('猫🐈')  \r> print('夜')\r\n> ~~~\r\n\r\n~~~mermaid\rflowchart LR\r~~~";
  const ast = parseMarkdown(source, { dialect: "gfm" });
  const quote = ast.children[0];
  if (quote.kind !== "blockQuote") throw new Error("expected fixture quote");
  const selected = new Map([
    [quote.children[0].range.from, "python"],
    [ast.children[1].range.from, "javascript"],
  ]);
  const doc = {
    body: elementFixture("body"),
    createElement: elementFixture,
    createTextNode: (value: string) => elementFixture("", value),
  } as unknown as Document;
  const result = markdownDom(doc, ast, source, selected);
  expect(result.root.children[0]?.textContent).toBe("print('猫🐈')  \nprint('夜')\r\n");
  expect(result.highlights).toEqual([
    {
      node: expect.objectContaining({ localName: "code" }),
      source: original,
      languageId: "python",
    },
  ]);
  expect(result.diagrams).toHaveLength(1);
  expect(result.diagrams[0]?.textContent).toBe("flowchart LR\r");
});

function previewBody(source: string) {
  const body = elementFixture("body");
  const doc = {
    body,
    createElement: elementFixture,
    createTextNode: (text: string) => elementFixture("", text),
  } as unknown as Document;
  markdownDom(doc, parseMarkdown(source, { dialect: "gfm" }), source, new Map());
  return body;
}

it.each([
  ["flowchart LR", "  A --> B", "  B --> C"],
  ["pie", '  "invalid": nope', '  "next": 1'],
])(
  "keeps exact %s source and adds a visual break only after standalone CR",
  (header, line, last) => {
    const raw = `${header}\r${line}\r\n${last}\n`;
    const code = previewBody(`~~~mermaid\n${raw}~~~\n`).children[0]?.children[0];
    expect(code?.textContent).toBe(raw);
    expect(code?.childNodes.map((node) => [node.localName, node.textContent])).toEqual([
      ["", header + "\r"],
      ["br", ""],
      ["", `${line}\r\n${last}\n`],
    ]);
  },
);

const orphanSummary = "<summary>Release notes</summary>";
it.each([
  ["a raw document block", orphanSummary + "\n"],
  ["a GFM table cell", ["| Notes |", "| --- |", "| " + orphanSummary + " |"].join("\n")],
])("shows an orphan summary as literal text in %s", (_place, source) => {
  expect(previewBody(source).textContent).toContain(orphanSummary);
});

it("renders a summary under details and keeps the following paragraph outside it", () => {
  const body = previewBody(
    "<details><summary>Release notes</summary>\n\nFull notes.\n\n</details>\n\nNext section.\n",
  );
  const [details, next] = body.children;
  expect(details).toMatchObject({ localName: "details" });
  expect(details.children).toMatchObject([
    { localName: "summary", textContent: "Release notes" },
    { localName: "p", textContent: "Full notes." },
  ]);
  expect(next).toMatchObject({ localName: "p", textContent: "Next section." });
});

it("explains supported text encoding in both Preview and Code without showing unreadable bytes", async () => {
  vi.stubGlobal("document", {
    createElement: (localName: string) => ({ localName, className: "", textContent: "" }),
  });
  const resource = vi.fn(async () => {
    throw new Error("Unsupported source cannot request a resource");
  });
  const content = { mime: "text/plain", binary: true, text: "", data: "" };
  try {
    for (const render of [
      () => renderPreview(content, "light", "report.txt", resource),
      () => renderSource(content, "report.txt"),
    ]) {
      const view = await render();
      expect(view).not.toHaveProperty("source");
      expect(view?.element).toMatchObject({
        localName: "p",
        className: "message",
        textContent: "バイナリまたはUTF-8以外のテキストは表示できません。",
      });
    }
    expect(resource).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("explains an empty Markdown preview without changing its empty source", async () => {
  vi.stubGlobal("document", {
    createElement: (localName: string) => ({ localName, textContent: "", className: "" }),
  });
  const content = { mime: "text/markdown", binary: false, text: "", data: "" };
  try {
    const view = await renderPreview(content, "light", "notes.md", vi.fn());
    expect(view?.element).toMatchObject({
      localName: "p",
      textContent: "このMarkdownファイルは空です。",
    });
    expect(await renderSource(content, "notes.md")).toMatchObject({
      source: "",
      element: { localName: "pre", textContent: "" },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a usable raster in place and explains a decode error only in the current preview", async () => {
  const makeImage = () =>
    Object.assign(new EventTarget(), { src: "", alt: "", replaceWith: vi.fn() });
  const images = [makeImage(), makeImage(), makeImage()];
  const pending = [...images];
  vi.stubGlobal("document", {
    createElement: (tag: string) =>
      tag === "img" ? pending.shift() : { append: vi.fn(), textContent: "" },
  });
  const resource = vi.fn();
  const preview = (data: string) =>
    renderPreview(
      { mime: "image/png", binary: false, text: "", data },
      "light",
      "picture.png",
      resource,
    );
  try {
    const pixel =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    await preview(pixel);
    images[0]!.dispatchEvent(new Event("load"));
    expect(images[0]!.src).toBe("data:image/png;base64," + pixel);
    expect(images[0]!.replaceWith).not.toHaveBeenCalled();
    const corrupt = btoa("not PNG bytes");
    await preview(corrupt);
    disposePreview();
    await preview(corrupt);
    images[1]!.dispatchEvent(new Event("error"));
    expect(images[1]!.replaceWith).not.toHaveBeenCalled();
    images[2]!.dispatchEvent(new Event("error"));
    expect(images[2]!.replaceWith).toHaveBeenCalledWith(
      expect.objectContaining({
        className: "message",
        textContent: "画像を表示できません。ファイルの内容または画像形式を確認してください。",
      }),
    );
    expect(resource).not.toHaveBeenCalled();
  } finally {
    disposePreview();
    vi.unstubAllGlobals();
  }
});

const pendingSources = ["# Obsolete notes", " \t\r\n"];
it.each(pendingSources)("discards a superseded Markdown parse (%j)", async (source) => {
  const createElement = vi.fn((localName: string) => ({
    localName,
    className: "",
    textContent: "",
    append: vi.fn(),
  }));
  const terminateWorker = vi.fn();
  vi.stubGlobal("document", { createElement });
  vi.stubGlobal(
    "Worker",
    class {
      postMessage = vi.fn();
      terminate = terminateWorker;
    },
  );
  try {
    const preview = renderPreview(
      { mime: "text/markdown", binary: false, text: source, data: "" },
      "light",
      "notes.md",
      vi.fn(),
    );
    disposePreview();
    expect(await preview).toBeUndefined();
    expect(terminateWorker).toHaveBeenCalledOnce();
    expect(createElement).not.toHaveBeenCalled();
  } finally {
    disposePreview();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["", "画像"],
  [" \t ", "画像"],
  ["\u00a0", "画像"],
  ["　", "画像"],
  ["　実績図　", "　実績図　"],
])("leaves a readable label when a local image is missing (%j)", async (alt, label) => {
  const createTextNode = vi.fn((text: string) => ({ textContent: text }));
  const replaceWith = vi.fn();
  const node = { ownerDocument: { createTextNode }, replaceWith } as unknown as HTMLImageElement;
  const read = vi.fn(async () => {
    throw new Error("Image missing");
  });
  await resolveImages([{ node, reference: "cover.png", alt }], read, () => true);
  expect(read).toHaveBeenCalledWith("cover.png");
  expect(replaceWith).toHaveBeenCalledWith({ textContent: label + "（読み込めません）" });
});

it("reuses a successful image only for the same reference in the same document render", async () => {
  const read = vi.fn(async (reference: string) => ({
    mime: "image/png",
    data: reference === "chart.png" ? "AQ==" : "Ag==",
  }));
  const jobs = ["chart.png", "./chart.png", "chart.png"].map((reference) => ({
    node: {} as HTMLImageElement,
    reference,
    alt: "",
  }));
  await resolveImages(jobs, read, () => true);
  expect(read.mock.calls.map(([reference]) => reference)).toEqual(["chart.png", "./chart.png"]);
  expect(jobs.map(({ node }) => node.src)).toEqual([
    "data:image/png;base64,AQ==",
    "data:image/png;base64,Ag==",
    "data:image/png;base64,AQ==",
  ]);
  // A refresh, theme change or another document starts with its own resources.
  read.mockResolvedValue({ mime: "image/png", data: "Aw==" });
  await resolveImages(jobs, read, () => true);
  expect(read.mock.calls.slice(2).map(([reference]) => reference)).toEqual([
    "chart.png",
    "./chart.png",
  ]);
  expect(jobs.map(({ node }) => node.src)).toEqual(Array(3).fill("data:image/png;base64,Aw=="));
});

it("retries an unavailable image without expanding the forty-placement limit", async () => {
  const nodes = Array.from({ length: 41 }, () => ({
    src: "",
    ownerDocument: { createTextNode: (text: string) => text },
    replaceWith: vi.fn(),
  }));
  const read = vi.fn(async () => ({ mime: "image/png", data: "AQ==" }));
  read.mockRejectedValueOnce(new Error("Image missing"));
  await resolveImages(
    nodes.map((node) => ({
      node: node as unknown as HTMLImageElement,
      reference: "chart.png",
      alt: "Chart",
    })),
    read,
    () => true,
  );
  expect(read).toHaveBeenCalledTimes(2);
  expect(nodes[0].replaceWith).toHaveBeenCalledWith("Chart（読み込めません）");
  expect(nodes.slice(1, 40).every((node) => node.src === "data:image/png;base64,AQ==")).toBe(true);
  expect(nodes[40].src).toBe("");
  expect(nodes[40].replaceWith).toHaveBeenCalledWith("Chart（読み込めません）");
});

it("does not replace an image in a superseded preview when its request is canceled", async () => {
  const createTextNode = vi.fn();
  const replaceWith = vi.fn();
  const node = { ownerDocument: { createTextNode }, replaceWith } as unknown as HTMLImageElement;
  const controller = new AbortController();
  const pending = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(new DOMException("Preview superseded", "AbortError")),
      { once: true },
    );
  });
  const resolving = resolveImages(
    [{ node, reference: "cover.png", alt: "Cover" }],
    () => pending,
    () => !controller.signal.aborted,
  );
  controller.abort();
  await resolving;
  expect(createTextNode).not.toHaveBeenCalled();
  expect(replaceWith).not.toHaveBeenCalled();
});

it("projects supported inline content to the visible words of an image description", () => {
  const source =
    "![plain *em* **bold** ~~gone~~ [go](page) `code` <i>label</i> ![nested](nested.png)\nnext  \nend](chart.png)";
  const doc = {
    body: elementFixture("body"),
    createElement: elementFixture,
    createTextNode: (value: string) => elementFixture("", value),
  } as unknown as Document;
  const { images } = markdownDom(doc, parseMarkdown(source, { dialect: "gfm" }), source, new Map());
  expect(images).toHaveLength(1);
  expect(images[0]).toMatchObject({
    reference: "chart.png",
    alt: "plain em bold gone go code label nested next end",
  });
});

it.each(["block", "inline", "image description leaf", "image description container"] as const)(
  "keeps the complete source when the worker returns an unknown %s kind",
  async (kind) => {
    const source = "before\r\n\r\n![before *東京 🐈* after](notes.png)";
    const ast = parseMarkdown(source, { dialect: "gfm" });
    const last = ast.children.at(-1);
    if (last?.kind !== "paragraph") throw new Error("Missing fixture paragraph");
    const image = last.children[0];
    if (image?.kind !== "image") throw new Error("Missing fixture image");
    const emphasis = image.children.find((child) => child.kind === "emphasis");
    if (emphasis?.kind !== "emphasis") throw new Error("Missing fixture description");
    const target = {
      block: last,
      inline: image,
      "image description leaf": emphasis.children[0],
      "image description container": emphasis,
    };
    const node = target[kind];
    if (!node) throw new Error("Missing fixture node");
    Object.assign(node, { kind: "future-node" });
    const inner = {
      body: elementFixture("body"),
      createElement: (name: string) => elementFixture(name),
      createTextNode: (value: string) => elementFixture("", value),
    } as unknown as Document;
    expect(() => markdownDom(inner, ast, source, new Map())).toThrow("Unsupported Markdown node");
    const parse = vi.spyOn(reading, "parseDocument").mockResolvedValue({
      id: 1,
      op: "parse",
      document: ast,
      fences: [],
    });
    const panel = { append: vi.fn() };
    vi.stubGlobal("document", {
      implementation: { createHTMLDocument: () => inner },
      createElement: (localName: string) => (localName === "div" ? panel : { localName }),
    });
    try {
      const view = await renderPreview(
        { mime: "text/markdown", binary: false, text: source, data: "" },
        "light",
        "notes.md",
        vi.fn(),
      );
      expect(view?.element).toBe(panel);
      expect(panel.append).toHaveBeenCalledWith(
        expect.objectContaining({
          localName: "p",
          textContent: "Markdown のプレビューを表示できません。原文を表示します。",
        }),
        expect.objectContaining({ localName: "pre", textContent: source }),
      );
    } finally {
      parse.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

it("accepts a Markdown document root, not a nested block presented as a whole document", async () => {
  let reply: "normal" | "nested" | "limit" | "stale" = "normal";
  const source = "> quoted 🐈\r\n";
  class ParseWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    terminate() {}
    postMessage(request: { id: number; op: "parse"; source: string }) {
      const doc = parseMarkdown(request.source, { dialect: "gfm" });
      const body =
        reply === "limit"
          ? { error: "limit" }
          : {
              document: reply === "nested" ? doc.children[0] : doc,
              fences: [],
            };
      this.onmessage?.({
        data: structuredClone({
          id: request.id - Number(reply === "stale"),
          op: request.op,
          ...body,
        }),
      });
    }
  }
  vi.stubGlobal("Worker", ParseWorker);
  try {
    const actual = await reading.parseDocument(source);
    expect(actual?.document).toEqual(parseMarkdown(source, { dialect: "gfm" }));
    expect((await reading.parseDocument(""))?.document.children).toEqual([]);
    reply = "nested";
    expect(await reading.parseDocument(source)).toBeUndefined();
    reply = "limit";
    expect(await reading.parseDocument(source)).toBeUndefined();
    reply = "stale";
    expect(await reading.parseDocument(source)).toBeUndefined();
  } finally {
    reading.cancelReading();
    vi.unstubAllGlobals();
  }
});
