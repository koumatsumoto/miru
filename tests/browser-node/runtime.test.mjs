import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("opens a workspace, remembers the selected file on reload, and stops listening on exit", async ({
  browser,
}) => {
  let address;
  await withViewer(
    { browser, prepare: ({ root }) => writeFile(path.join(root, "notes.txt"), "one\ntwo\n") },
    async ({ page, url }) => {
      address = url;
      await page.locator("#tree").getByText("notes.txt", { exact: true }).click();
      const code = page.locator("#content pre.code");
      await expect(code).toHaveJSProperty("textContent", "one\ntwo\n");
      await page.reload();
      await expect(page.locator("#file-name")).toHaveText("notes.txt");
      await expect(code).toHaveJSProperty("textContent", "one\ntwo\n");
    },
  );
  await assert.rejects(
    fetch(address, { signal: AbortSignal.timeout(1500) }),
    (e) => e.cause?.code === "ECONNREFUSED",
  );
});

test("a failed scenario preserves the original error and removes its temporary home", async ({
  browser,
}) => {
  const primary = new Error("fixture assertion");
  let temporaryHome;
  await assert.rejects(
    withViewer({ browser }, async ({ page, home }) => {
      temporaryHome = home;
      await page.close();
      throw primary;
    }),
    (e) => e === primary,
  );
  await assert.rejects(readFile(temporaryHome), { code: "ENOENT" });
});

test("two tabs at the resident origin retain separate workspace selections after reload", async ({
  browser,
}) => {
  test.skip(process.platform === "win32", "Native Windows uses foreground views.");
  await withViewer(
    {
      browser,
      mode: "resident",
      prepare: async ({ root }) => {
        await mkdir(path.join(root, "other"));
        await writeFile(path.join(root, "notes.txt"), "first folder\n");
        await writeFile(path.join(root, "other", "second.txt"), "other folder\n");
      },
    },
    async ({ page, context, url, startCli }) => {
      const second = await context.newPage();
      await second.goto(await startCli("other"));
      await page.locator("#tree").getByText("notes.txt", { exact: true }).click();
      await second.locator("#tree").getByText("second.txt", { exact: true }).click();
      await page.reload();
      const origin = new URL(url).origin + "/";
      await expect(page).toHaveURL(origin);
      await expect(second).toHaveURL(origin);
      await expect(page.locator("#file-name")).toHaveText("notes.txt");
      await expect(page.locator("#content pre.code")).toHaveJSProperty(
        "textContent",
        "first folder\n",
      );
      await expect(second.locator("#file-name")).toHaveText("second.txt");
      await expect(second.locator("#content pre.code")).toHaveJSProperty(
        "textContent",
        "other folder\n",
      );
    },
  );
});
