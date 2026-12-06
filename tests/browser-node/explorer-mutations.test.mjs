import assert from "node:assert/strict";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("the Explorer creates files and folders on disk, keeps a file on cancel, and deletes only the confirmed file", async ({
  browser,
}) => {
  const name = "注文メモ.txt";
  await withViewer(
    { browser, prepare: ({ root }) => writeFile(path.join(root, "existing.txt"), "keep me\n") },
    async ({ page, root }) => {
      const tree = page.getByRole("navigation", { name: "ファイルツリー" });
      const row = tree.getByRole("button", { name, exact: true });
      const entry = path.join(root, name);
      const menuItem = (label) => page.getByRole("menuitem", { name: label, exact: true });

      await expect(tree.getByRole("button", { name: "existing.txt", exact: true })).toBeVisible();
      async function add(name, label) {
        await page.locator("#folder-name").press("Shift+F10");
        await Promise.all([
          page.waitForEvent("dialog").then((dialog) => dialog.accept(name)),
          menuItem(label).press("Enter"),
        ]);
        await expect(tree.getByRole("button", { name, exact: true })).toBeVisible();
      }

      const folder = "資料";
      await add(folder, "フォルダを追加");
      assert.equal(
        (await stat(path.join(root, folder))).isDirectory(),
        true,
        "Folder action creates a directory",
      );
      await add(name, "ファイルを追加");
      assert.equal(await readFile(entry, "utf8"), "");

      for (const confirm of [false, true]) {
        await row.press("Shift+F10");
        const [message] = await Promise.all([
          page.waitForEvent("dialog").then(async (dialog) => {
            const prompt = dialog.message();
            if (confirm) await dialog.accept();
            else await dialog.dismiss();
            return prompt;
          }),
          menuItem("ファイルを削除").press("Enter"),
        ]);
        assert.ok(message.includes(name), "the confirmation identifies the selected file");
        if (!confirm) {
          await expect(row).toBeVisible();
          assert.equal(await readFile(entry, "utf8"), "");
        }
      }
      await expect(row).toHaveCount(0);
      assert.ok(!(await readdir(root)).includes(name));
      assert.equal(await readFile(path.join(root, "existing.txt"), "utf8"), "keep me\n");
    },
  );
});
