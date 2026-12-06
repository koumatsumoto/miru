import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("a dragged source range copies its path or contents and the same CLI reference opens it", async ({
  browser,
}) => {
  const filename = "日本 語.ts";
  const source =
    Array.from({ length: 90 }, (_, i) => `const value${i + 1} = "🐈";`).join("\r\n") + "\r\n";
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await mkdir(path.join(root, "src"));
        await writeFile(path.join(root, "src", filename), source);
        // A directory mistake should open an observably different file, not just fail to open.
        await writeFile(path.join(root, filename), "// Another file\n".repeat(90));
      },
    },
    async ({ page, context, startCli }) => {
      const tree = page.getByRole("navigation", { name: "ファイルツリー" });
      await tree.getByRole("button", { name: "src", exact: true }).click();
      const row = tree
        .locator(".tree-children")
        .getByRole("button", { name: filename, exact: true });
      await row.click();
      const code = page.locator("#content .code");
      await expect(code).toHaveJSProperty("textContent", source);
      const gutter = page.getByRole("group", { name: "コードの行番号" });
      const bounds = await gutter.boundingBox();
      assert.ok(bounds);
      const { y, step } = await code.evaluate((el) => ({
        y: el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop),
        step: parseFloat(getComputedStyle(el).lineHeight),
      }));
      const x = bounds.x + bounds.width / 2;
      const lineY = (n) => y + step * (n - 0.5);
      const status = gutter.locator(".code-range-status");
      await page.mouse.click(x, lineY(2));
      await expect(status).toHaveText("2行を選択");
      await page.keyboard.down("Shift");
      try {
        await page.mouse.click(x, lineY(5));
      } finally {
        await page.keyboard.up("Shift");
      }
      await expect(status).toHaveText("2〜5行を選択");
      await page.mouse.move(x, lineY(6));
      await page.mouse.down();
      await page.mouse.move(x, lineY(3), { steps: 3 });
      await page.mouse.up();
      await expect(status).toHaveText("3〜6行を選択");
      await page.mouse.click(x, lineY(4), { button: "right" });
      await page.getByRole("menuitem", { name: "行のパスをコピー", exact: true }).click();
      const expected = `src/${filename}:3-6`;
      const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
      await expect.poll(clipboard).toBe(expected);
      const reference = await clipboard();
      await gutter.press("Shift+F10");
      await page.getByRole("menuitem", { name: "行の内容をコピー", exact: true }).click();
      // The system clipboard may normalize native line endings; the viewer must select
      // the same four lines (including original indentation, without line numbers).
      const selected = source.split("\r\n").slice(2, 6).join("\n");
      await expect.poll(async () => (await clipboard()).replaceAll("\r\n", "\n")).toBe(selected);
      assert.ok(await gutter.evaluate((el) => el.matches(":focus")));
      const second = await context.newPage();
      await second.goto(await startCli(reference));
      await expect(second.locator(".code-range-status")).toHaveText("3〜6行を選択");
      await expect(second.locator("#content .code")).toHaveJSProperty("textContent", source);
      await second.close();
    },
  );
});

test("choosing the same file after an external save refreshes its text and Git modes without losing the current range", async ({
  browser,
}) => {
  const filename = "notes.md";
  const source = (note) =>
    Array.from({ length: 180 }, (_, i) => (i === 87 ? note : `# 議事録 ${i + 1}`)).join("\n") +
    "\n";
  await withViewer(
    {
      browser,
      target: `${filename}:88-91`,
      async prepare({ root, git }) {
        await writeFile(path.join(root, filename), source("変更前"));
        await git("init", "-q");
        await git("add", "--", filename);
        await git("commit", "-qm", "Original");
      },
    },
    async ({ page, root }) => {
      const reader = page.getByRole("region", { name: "ファイルの内容" });
      const gutter = reader.getByRole("group", { name: "コードの行番号" });
      const selection = gutter.locator(".code-range-status");
      const modes = page.getByRole("group", { name: "ファイルの表示方式" });
      const code = modes.getByRole("button", { name: "コード", exact: true });
      const diff = modes.getByRole("button", { name: "差分", exact: true });
      const row = page
        .getByRole("navigation", { name: "ファイルツリー" })
        .getByRole("button", { name: filename, exact: true });
      const scrollTop = () => reader.evaluate((el) => el.scrollTop);

      await expect(selection).toHaveText("88〜91行を選択");
      await expect(diff).toBeDisabled();
      await expect.poll(scrollTop).toBeGreaterThan(1000);
      const originalTop = await scrollTop();

      const temporary = path.join(root, "notes.edit");
      await writeFile(temporary, source("編集後"));
      await rename(temporary, path.join(root, filename));
      await row.press("Enter");

      await expect(reader.locator(".code")).toContainText("編集後");
      await expect(code).toHaveAttribute("aria-pressed", "true");
      await expect(selection).toHaveText("88〜91行を選択");
      await expect.poll(scrollTop).toBe(originalTop);
      await expect(diff).toBeEnabled();
      await expect(row).toBeFocused();

      await gutter.press("Shift+F10");
      await page.getByRole("menuitem", { name: "行のパスをコピー", exact: true }).press("Enter");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(`${filename}:88-91`);
    },
  );
});
