import assert from "node:assert/strict";
import { unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("the tree reads before Git status and follows a saved file through deletion and restoration", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        await git("init", "-q");
        const file = path.join(root, "overview.txt");
        await writeFile(file, "original text");
        await writeFile(path.join(root, "next.txt"), "next file");
        await git("add", "--", "overview.txt", "next.txt");
        await git("commit", "-qm", "base");
        await writeFile(file, "changed text");
      },
    },
    async ({ page, root, git }) => {
      const gitStatus = Promise.withResolvers();
      let pending = false;
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON().op === "tree-git") {
          pending = true;
          await gitStatus.promise;
        }
        await route.fallback();
      });
      const row = page.locator("#tree .tree-entry").filter({ hasText: "overview.txt" });
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect.poll(() => pending).toBe(true);
        await row.click();
        await page.locator("#content pre.code").filter({ hasText: "changed text" }).waitFor();
        assert.equal(await row.locator(".change-dot").count(), 0);
      } finally {
        gitStatus.resolve();
      }
      await row.locator(".change-dot").waitFor();
      assert.equal(await row.getAttribute("aria-current"), "true");

      await unlink(path.join(root, "overview.txt"));
      await page.reload();
      await expect(row).toHaveAccessibleName(/削除済み/);
      await expect(row).toHaveAttribute("aria-current", "true");
      await expect(page.locator("#content .diff-side").first()).toContainText("original text");

      // Undoing the deletion outside Miru makes that same row readable again.
      const index = await git("ls-files", "--stage");
      await git("restore", "--", "overview.txt");
      await row.press("Enter");
      await expect(page.locator("#content pre.code")).toHaveText("original text");
      await expect(row).toHaveAccessibleName("overview.txt");
      await expect(row).toBeFocused();
      assert.equal(await git("ls-files", "--stage"), index);

      await page.locator("#tree").getByRole("button", { name: "next.txt", exact: true }).click();
      await expect(page.locator("#content pre.code")).toHaveText("next file");
      await page.reload();
      await expect(page.locator("#file-name")).toHaveText("next.txt");
      await expect(page.locator("#content pre.code")).toHaveText("next file");
    },
  );
});

for (const [name, change, firstOpen] of [
  ["all changes staged: reopening Diff selects the staged comparison", "all", false],
  ["all changes staged: the first Diff selects the staged comparison", "all", true],
  ["partial staging: reopening Diff offers both comparisons", "partial", false],
  ["partial staging: the first Diff offers both comparisons", "partial", true],
  ["last edit discarded: reopening Diff shows the restored source", "discard", false],
  ["last edit discarded: the first Diff shows the restored source", "discard", true],
]) {
  test(name, async ({ browser }) => {
    await withViewer(
      {
        browser,
        async prepare({ root, git }) {
          await git("init", "-q");
          await writeFile(path.join(root, "notes.txt"), "before\n");
          await git("add", "--", "notes.txt");
          await git("commit", "-qm", "before");
          await writeFile(path.join(root, "notes.txt"), "working copy\n");
        },
      },
      async ({ root, page, git }) => {
        await page
          .locator("#tree")
          .getByRole("button", { name: /^notes\.txt/ })
          .click();
        const diff = page.getByRole("button", { name: "差分", exact: true });
        const code = page.getByRole("button", { name: "コード", exact: true });
        const stage = page.getByRole("combobox", { name: "比較対象" });
        const sides = page.locator("#content .diff-side");
        await expect(diff).toBeEnabled();
        const reads = [];
        page.on("request", (request) => {
          if (!request.url().endsWith("/api")) return;
          const { op, stage } = request.postDataJSON();
          if (op === "diff" || op === "diff-stages") reads.push(stage ?? op);
        });
        if (!firstOpen) {
          await diff.click();
          await expect(stage).toHaveValue("unstaged");
          await expect(sides.nth(0)).toContainText("before");
          await expect(sides.nth(1)).toContainText("working copy");
          assert.deepEqual(reads, ["unstaged"]);

          await code.click();
          await expect(page.locator("#content pre.code")).toHaveJSProperty(
            "textContent",
            "working copy\n",
          );
        }
        if (change === "discard") {
          await writeFile(path.join(root, "notes.txt"), "before\n");
          await diff.click();
          await expect(code).toHaveAttribute("aria-pressed", "true");
          await expect(page.locator("#content pre.code")).toHaveJSProperty(
            "textContent",
            "before\n",
          );
          assert.deepEqual(reads, ["unstaged", "diff-stages"]);
          assert.equal(await git("status", "--porcelain"), "");
          return;
        }
        const editsRemain = change === "partial";
        await writeFile(path.join(root, "notes.txt"), "now staged\n");
        await git("add", "--", "notes.txt");
        if (editsRemain) await writeFile(path.join(root, "notes.txt"), "later edit\n");
        const index = await git("ls-files", "--stage");

        await diff.click();
        if (editsRemain) {
          await expect(stage).toHaveValue("unstaged");
          await expect(sides.nth(0)).toContainText("now staged");
          await expect(sides.nth(1)).toContainText("later edit");
          await expect(stage.locator('option[value="staged"]')).toHaveJSProperty("disabled", false);
          await stage.selectOption("staged");
        }
        await expect(stage).toHaveValue("staged");
        await expect(sides.nth(0)).toContainText("before");
        await expect(sides.nth(1)).toContainText("now staged");
        assert.deepEqual(reads, [
          "unstaged",
          "diff-stages",
          ...(editsRemain && !firstOpen ? ["unstaged"] : []),
          "staged",
        ]);
        assert.equal(await git("ls-files", "--stage"), index);
      },
    );
  });
}

test("a stable partial stage does not recheck or enable a comparison with a binary side", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        const file = path.join(root, "converted.txt");
        await git("init", "-q");
        await writeFile(file, Buffer.from([0, 1]));
        await git("add", "--", "converted.txt");
        await git("commit", "-qm", "original format");
        await writeFile(file, "converted\n");
        await git("add", "--", "converted.txt");
        await writeFile(file, "corrected\n");
      },
    },
    async ({ page }) => {
      await page
        .locator("#tree")
        .getByRole("button", { name: /^converted\.txt/ })
        .click();
      const diff = page.getByRole("button", { name: "差分", exact: true });
      await expect(diff).toBeEnabled();
      const operations = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/api")) operations.push(r.postDataJSON().op);
      });
      await diff.click();
      await expect(page.locator("#content .diff-side").nth(0)).toContainText("converted");
      await expect(page.locator("#content .diff-side").nth(1)).toContainText("corrected");
      await expect(page.locator('#stage option[value="staged"]')).toHaveJSProperty(
        "disabled",
        true,
      );
      assert.deepEqual(
        operations.filter((op) => op === "diff" || op === "diff-stages"),
        ["diff"],
      );
    },
  );
});

for (const [change, saved, exceedsLimit] of [
  ["changes the working copy encoding", () => Buffer.from("\uFEFFworking copy\n", "utf16le")],
  [
    "grows the working copy past the comparison byte limit",
    () =>
      Buffer.alloc(
        2 * 1024 * 1024 + 1,
        "2026-12-06 INFO Processed the daily workspace report and wrote the summary to disk.\n",
      ),
    true,
  ],
]) {
  test(`the first diff keeps the readable stage when an external save ${change}`, async ({
    browser,
  }) => {
    const name = "notes.txt";
    await withViewer(
      {
        browser,
        target: name,
        async prepare({ root, git }) {
          const file = path.join(root, name);
          await git("init", "-q");
          await writeFile(file, "before\n");
          await git("add", "--", name);
          await git("commit", "-qm", "initial note");
          await writeFile(file, "staged note\n");
          await git("add", "--", name);
          await writeFile(file, "working copy\n");
        },
      },
      async ({ page, root, git }) => {
        const diff = page.getByRole("button", { name: "差分", exact: true });
        await expect(page.locator("#content pre.code")).toHaveText("working copy");
        await expect(diff).toBeEnabled();
        const index = await git("ls-files", "--stage");
        const status = await git("status", "--short");
        assert.equal(status, `MM ${name}\n`);
        await writeFile(path.join(root, name), saved());
        assert.equal(await git("status", "--short"), status);

        const reads = [];
        page.on("request", (request) => {
          if (!request.url().endsWith("/api")) return;
          const { op, stage } = request.postDataJSON();
          if (op === "diff" || op === "diff-stages") reads.push(stage ?? op);
        });
        await diff.click();
        const stage = page.getByRole("combobox", { name: "比較対象" });
        const sides = page.locator("#content .diff-side");
        await expect(stage).toHaveValue("staged");
        await expect(stage.locator('option[value="unstaged"]')).toHaveJSProperty("disabled", true);
        await expect(sides.nth(0)).toContainText("before");
        await expect(sides.nth(1)).toContainText("staged note");
        if (exceedsLimit) {
          const notice = page.locator("#content .diff-notice");
          await expect(notice).toContainText("未ステージ");
          await expect(notice).toContainText("上限 2 MiB");
        }
        assert.deepEqual(reads, ["unstaged", "diff-stages", "staged"]);
        assert.equal(await git("ls-files", "--stage"), index);
      },
    );
  });
}
