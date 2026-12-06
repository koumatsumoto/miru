import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

// One-pixel PNGs in different colors: the browser still decodes actual images.
const red =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const blue =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC";
const png = (source) => Buffer.from(source, "base64");

const tree = (page) => page.getByRole("navigation", { name: "ファイルツリー" });
const entry = (page, name) => tree(page).getByText(name, { exact: true });
const pane = (page) => page.getByRole("region", { name: "ファイルの内容" });
const preview = (page) => page.frameLocator("iframe.document-preview");
const mode = (page, name) => page.locator(`[data-mode=${name}]`);
const diagramChunk = /\/assets\/browser-[\w-]+\.js$/u;

async function selectedMode(page, name) {
  await mode(page, name).and(page.locator('[aria-pressed="true"]')).waitFor();
}

async function select(page, filename, expectedMode) {
  await entry(page, filename).click();
  await expect(page.locator("#file-name")).toHaveText(filename);
  await selectedMode(page, expectedMode);
}

test("Markdown resolves each document's relative images locally and leaves unavailable images readable", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        for (const [directory, name, color] of [
          ["first", "最初のノート", red],
          ["second", "次のノート", blue],
        ]) {
          const folder = join(root, directory);
          await mkdir(folder);
          await writeFile(join(folder, "cover.png"), png(color));
          await writeFile(
            join(folder, "notes.md"),
            `# ${name}\n\n![表紙](cover.png)\n\n![もう一度](cover.png)\n`,
          );
        }
        await writeFile(
          join(root, "figures.md"),
          [
            "# 図を読む",
            "![ローカルの図](図%201.png)",
            "![添付なし](missing.png)",
            "![外部の参考図](https://example.invalid/reference.png)",
            "## 続きの説明",
          ].join("\n\n"),
        );
        await writeFile(join(root, "図 1.png"), png(red));
      },
    },
    async ({ page, context, url }) => {
      const resources = [];
      const api = new URL("/api", url).href;
      context.on("request", (request) => {
        if (request.url() === api && request.method() === "POST") {
          const operation = request.postDataJSON();
          if (operation.op === "resource") resources.push(operation.reference);
        }
      });
      for (const [directory, title, expected] of [
        ["first", "最初のノート", red],
        ["second", "次のノート", blue],
      ]) {
        await entry(page, directory).click();
        const row = entry(page, "notes.md");
        await expect(row).toHaveCount(directory === "first" ? 1 : 2);
        await (directory === "first" ? row.first() : row.last()).click();
        const frame = preview(page);
        await frame.getByRole("heading", { name: title, exact: true }).waitFor();
        for (const description of ["表紙", "もう一度"]) {
          const image = frame.getByAltText(description, { exact: true });
          assert.equal(await image.getAttribute("src"), `data:image/png;base64,${expected}`);
          assert.equal(
            await image.evaluate(async (element) => {
              await element.decode();
              return element.naturalWidth;
            }),
            1,
          );
        }
      }
      assert.deepEqual(resources, ["cover.png", "cover.png"]);

      await select(page, "figures.md", "preview");
      const frame = preview(page);
      await frame.getByRole("heading", { name: "続きの説明", exact: true }).waitFor();
      await frame.getByAltText("ローカルの図", { exact: true }).waitFor();
      await frame.getByText("添付なし（読み込めません）", { exact: true }).waitFor();
      await frame.getByText("外部の参考図（読み込めません）", { exact: true }).waitFor();
      assert.deepEqual(resources, ["cover.png", "cover.png", "図%201.png", "missing.png"]);
    },
  );
});

test("a height-only Markdown image keeps its proportions when the reading pane narrows", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await writeFile(join(root, "logo.png"), png(red));
        await writeFile(join(root, "notes.md"), '<img src="logo.png" alt="ロゴ" height="640">');
      },
    },
    async ({ page }) => {
      await select(page, "notes.md", "preview");
      const logo = preview(page).getByAltText("ロゴ");
      await logo.evaluate((image) => image.decode());
      for (const windowWidth of [900, 1200]) {
        await page.setViewportSize({ width: windowWidth, height: 800 });
        const box = await logo.boundingBox();
        assert.equal(box.height, 640);
        if (windowWidth === 900) assert.ok(box.width < box.height);
        else assert.equal(box.width, box.height);
        // Measure the painted square, not just its HTML box, which keeps the requested height.
        const pixel = (row) =>
          page.screenshot({
            clip: {
              x: Math.round(box.x + box.width / 2),
              y: Math.round(box.y + row),
              width: 1,
              height: 1,
            },
          });
        const center = await pixel(box.height / 2);
        const margin = (box.height - box.width) / 2;
        assert.deepEqual(await pixel(margin + 2), center);
        if (margin > 2) assert.notDeepEqual(await pixel(margin - 2), center);
      }
    },
  );
});

test("tabs keep the same width and original text in Markdown fences, code, and Git diffs", async ({
  browser,
}) => {
  const source = 'function note() {\n\treturn "週報";\n}\n';
  const filename = "note.ts";
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        await writeFile(join(root, "notes.md"), "```ts\n" + source + "```\n");
        await writeFile(join(root, filename), source.replace("週報", "原稿"));
        await git("init", "-q");
        await git("add", "--", filename);
        await git("commit", "-qm", "Draft");
        await writeFile(join(root, filename), source);
      },
    },
    async ({ page }) => {
      await select(page, "notes.md", "preview");
      const fence = preview(page).locator("pre");
      await expect(fence.getByText("return", { exact: true })).toBeVisible();
      await expect(fence).toHaveCSS("tab-size", "4");
      expect(await fence.textContent()).toContain("\treturn");
      await select(page, filename, "code");
      const code = pane(page).locator("pre.code");
      await expect(code).toHaveCSS("tab-size", "4");
      await expect(code).toHaveJSProperty("textContent", source);
      await mode(page, "diff").click();
      for (const [name, text] of [
        ["変更前", "原稿"],
        ["変更後", "週報"],
      ]) {
        const side = pane(page).getByRole("region", { name, exact: true });
        const changed = side.locator(".diff-line").filter({ hasText: text });
        await expect(changed).toHaveCSS("tab-size", "4");
        expect(await changed.textContent()).toContain("\treturn");
      }
    },
  );
});

test("Markdown switches between a rendered diagram and the original source without losing the reading position", async ({
  browser,
}) => {
  const document =
    "# 配置の確認\n\n```mermaid\nflowchart LR\n  A[準備] --> B[完了]\n```\n\n## 続き\n\n" +
    Array.from({ length: 64 }, (_, i) => `- 作業${i + 1}: ${"確認事項 ".repeat(28)}`).join("\n");
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await writeFile(join(root, "diagram.md"), document);
        await writeFile(join(root, "empty.md"), "");
        await writeFile(
          join(root, "ordinary.md"),
          "# 図のない文書\n\n```ts\nconst value = 1;\n```\n",
        );
      },
    },
    async ({ page }) => {
      const frame = preview(page);
      const ordinary = frame.getByRole("heading", { name: "図のない文書", exact: true });
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let loads = 0;
      await page.route(diagramChunk, async (route) => {
        loads++;
        started.resolve();
        await resume.promise;
        await route.fallback();
      });
      try {
        await select(page, "ordinary.md", "preview");
        await expect(ordinary).toBeVisible();
        await expect(frame.locator("pre code")).toContainText("const value = 1;");
        assert.equal(loads, 0);
        await select(page, "diagram.md", "preview");
        await started.promise;
        await select(page, "ordinary.md", "preview");
        await expect(ordinary).toBeVisible();
      } finally {
        resume.resolve();
      }

      await select(page, "diagram.md", "preview");
      const figure = frame.locator(".mermaid-figure img");
      await figure.waitFor();
      assert.ok(
        await figure.evaluate(async (image) => {
          await image.decode();
          return image.naturalWidth > 0 && image.naturalHeight > 0;
        }),
      );
      assert.equal(loads, 1);
      await frame.getByRole("heading", { name: "続き", exact: true }).waitFor();

      await mode(page, "code").click();
      await selectedMode(page, "code");
      const source = pane(page).locator("pre.code");
      await source.waitFor();
      assert.equal(await source.textContent(), document);
      assert.equal(await page.locator("iframe.document-preview").count(), 0);

      const gutter = page.getByRole("group", { name: "コードの行番号" });
      const status = gutter.locator(".code-range-status");
      await gutter.press("End");
      await gutter.press("Shift+ArrowUp");
      const lastLine = document.split("\n").length;
      const selectedLines = `${lastLine - 1}〜${lastLine}行を選択`;
      await expect(status).toHaveText(selectedLines);
      const content = page.locator("#content");
      const position = () =>
        content.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);
      await expect.poll(async () => (await position())[1]).toBeGreaterThan(0);
      await content.evaluate((element) => (element.scrollLeft = 110));
      const saved = await position();
      assert.ok(saved[0] > 0);

      await mode(page, "preview").click();
      await figure.waitFor();
      await frame.getByRole("heading", { name: "配置の確認", exact: true }).waitFor();
      await mode(page, "code").click();
      await expect(status).toHaveText(selectedLines);
      await expect.poll(position).toEqual(saved);

      await mode(page, "preview").click();
      await select(page, "empty.md", "preview");
      await pane(page).getByText("このMarkdownファイルは空です。", { exact: true }).waitFor();
      assert.equal(await page.locator("iframe.document-preview").count(), 0);
    },
  );
});

test("Markdown shows at most eight diagrams in order and leaves later diagram source readable", async ({
  browser,
}) => {
  const diagrams = Array.from(
    { length: 9 },
    (_, index) => `flowchart LR\n  A[準備] --> B[手順${index + 1}]\n`,
  );
  const source =
    "# 日次手順\n\n" +
    diagrams.map((diagram) => "```mermaid\n" + diagram + "```").join("\n\n") +
    "\n\n## 作業の続き\n";
  await withViewer(
    {
      browser,
      prepare: ({ root }) => writeFile(join(root, "runbook.md"), source),
    },
    async ({ page }) => {
      await select(page, "runbook.md", "preview");
      const frame = preview(page);
      await expect(frame.getByRole("heading", { name: "作業の続き" })).toBeVisible();
      const figures = frame.getByRole("img", { name: /^フローチャート/ });
      await expect(figures).toHaveCount(8);
      await expect(frame.getByText("Mermaidは1文書につき8個まで表示できます。")).toBeVisible();
      const visibleSource = frame.locator("pre code:visible");
      await expect(visibleSource).toHaveJSProperty("textContent", diagrams[8]);

      await frame.getByText("Mermaidソース", { exact: true }).last().click();
      await expect(visibleSource.first()).toHaveJSProperty("textContent", diagrams[7]);
      await expect(visibleSource.last()).toHaveJSProperty("textContent", diagrams[8]);
    },
  );
});

test("a missing local diagram renderer leaves the original fence and surrounding Markdown readable", async ({
  browser,
}) => {
  const source = "flowchart LR\n  A[準備] --> B[完了]\n";
  await withViewer(
    {
      browser,
      prepare: ({ root }) =>
        writeFile(join(root, "diagram.md"), "# 配置\n\n```mermaid\n" + source + "```\n\n## 続き\n"),
    },
    async ({ page }) => {
      const requested = Promise.withResolvers();
      await page.route(diagramChunk, async (route) => {
        requested.resolve();
        await route.abort();
      });
      await select(page, "diagram.md", "preview");
      await requested.promise;
      const frame = preview(page);
      await expect(frame.getByRole("heading", { name: "配置" })).toBeVisible();
      await expect(frame.locator(".mermaid-error")).toHaveText("図を描画できません。");
      await expect(frame.locator("pre code")).toHaveJSProperty("textContent", source);
      await expect(frame.getByRole("heading", { name: "続き" })).toBeVisible();
    },
  );
});

test("HTML and SVG files display their original source rather than rendered elements", async ({
  browser,
}) => {
  const files = [
    ["notes.html", "<h1>議事録</h1>\r\n"],
    ["circle.svg", '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>\r\n'],
  ];
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        for (const [name, text] of files) await writeFile(join(root, name), text);
      },
    },
    async ({ page }) => {
      for (const [name, text] of files) {
        await select(page, name, "code");
        await expect(page.locator("#content pre.code")).toHaveJSProperty("textContent", text);
        await expect(mode(page, "preview")).toBeHidden();
        await expect(page.locator("#content h1, #content svg, #content iframe")).toHaveCount(0);
      }
    },
  );
});

test("file-mode fallback does not replace an explicit preference or another tab's current view", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        await writeFile(join(root, "readme.md"), "# はじめに\n");
        await writeFile(join(root, "notes.md"), "# ノート\n");
        await writeFile(join(root, "status.txt"), "before\n");
        await writeFile(join(root, "pixel.png"), png(blue));
        await git("init", "-q");
        await git("add", "readme.md", "notes.md", "status.txt", "pixel.png");
        await git("commit", "-qm", "initial files");
        await writeFile(join(root, "status.txt"), "unstaged\n");
      },
    },
    async ({ page, context, url }) => {
      const other = await context.newPage();
      await other.goto(url);
      for (const tab of [page, other]) {
        await select(tab, "readme.md", "preview");
        assert.equal(await mode(tab, "diff").isDisabled(), true);
      }

      await select(page, "status.txt", "code");
      await mode(page, "preview").waitFor({ state: "hidden" });
      await select(page, "notes.md", "preview");

      await select(page, "status.txt", "code");
      await mode(page, "code").click();
      await selectedMode(other, "preview");
      await select(other, "notes.md", "code");
      await select(page, "pixel.png", "preview");
      await pane(page).locator(".image-preview img").waitFor();
      await mode(page, "code").waitFor({ state: "hidden" });
      await select(page, "notes.md", "code");

      await page.reload();
      await expect(page.locator("#file-name")).toHaveText("notes.md");
      await selectedMode(page, "code");

      await select(page, "status.txt", "code");
      await page.waitForFunction(() => !document.querySelector('[data-mode="diff"]').disabled);
      await mode(page, "diff").click();
      await selectedMode(page, "diff");
      await pane(page).locator(".diff-side .removed").filter({ hasText: "before" }).waitFor();
      await pane(page).locator(".diff-side .added").filter({ hasText: "unstaged" }).waitFor();

      await select(page, "readme.md", "preview");
      await select(page, "status.txt", "diff");
      await pane(page).locator(".diff-side .added").filter({ hasText: "unstaged" }).waitFor();
      await select(page, "readme.md", "preview");
      await mode(page, "preview").click();
      await select(page, "status.txt", "code");
      await select(page, "notes.md", "preview");
    },
  );
});

test("switching from diff through preview to code keeps the freshly saved document", async ({
  browser,
}) => {
  const file = "notes.md";
  const fresh = "# New working copy\n";
  await withViewer(
    {
      browser,
      target: file,
      async prepare({ root, git }) {
        await git("init", "-q");
        await writeFile(join(root, file), "# Committed\n");
        await git("add", "--", file);
        await git("commit", "-qm", "initial note");
        await writeFile(join(root, file), "# Earlier edit\n");
      },
    },
    async ({ root, page }) => {
      await expect(preview(page).getByRole("heading", { name: "Earlier edit" })).toBeVisible();
      await mode(page, "diff").click();
      await expect(pane(page).locator(".diff-side .added")).toContainText("Earlier edit");
      await writeFile(join(root, file), fresh);
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let reads = 0;
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON()?.op === "read") {
          reads++;
          started.resolve();
          await resume.promise;
        }
        await route.fallback();
      });
      try {
        await mode(page, "preview").click();
        await started.promise;
        await mode(page, "code").click();
      } finally {
        resume.resolve();
      }
      await expect(pane(page).locator("pre.code")).toHaveJSProperty("textContent", fresh);
      assert.equal(reads, 1);
    },
  );
});
