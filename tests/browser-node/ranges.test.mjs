import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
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
