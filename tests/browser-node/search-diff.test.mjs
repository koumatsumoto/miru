import assert from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("filename search is live; a full-text result opens the matching original line in its own folder", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await mkdir(path.join(root, "資料"));
        await writeFile(
          path.join(root, "資料", "議事録.md"),
          "# 月報\r\n確定した予算はこの行です。\r\n",
        );
      },
    },
    async ({ page, root }) => {
      const ops = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/api")) ops.push(r.postDataJSON().op);
      });
      const query = page.locator("#query");
      const results = page.locator("#results");
      await query.fill("議事録");
      await expect(
        results.getByRole("button", { name: "· 資料/議事録.md", exact: true }),
      ).toBeVisible();
      assert.equal(ops.includes("content-search"), false);

      // Editing a completed body query restores filename mode, without another body scan.
      await query.fill("予算");
      await page.locator("#search-contents").click();
      await expect(results.getByRole("button", { name: /議事録\.md:2/ })).toBeVisible();
      await query.fill("議事録");
      await expect(page.locator("#search-paths")).toHaveAttribute("aria-pressed", "true");
      await expect(
        results.getByRole("button", { name: "· 資料/議事録.md", exact: true }),
      ).toBeVisible();
      assert.equal(ops.filter((op) => op === "content-search").length, 1);

      await query.fill("予算");
      await page.locator("#search-contents").click();
      const hit = results.getByRole("button", { name: /資料\/議事録\.md:2/ });
      await expect(hit.locator(".content-snippet")).toHaveText("確定した予算はこの行です。");
      await query.press("ArrowDown");
      await expect(hit).toBeFocused();
      await hit.press("Enter");
      const line = page.locator(".code-range-status").filter({ hasText: "2行を選択" });
      await line.waitFor();
      assert.equal(
        await page.locator("#folder-name").getAttribute("title"),
        path.join(root, "資料"),
      );
      assert.equal(await page.locator("#file-name").textContent(), "議事録.md");
      assert.equal(await page.locator("#search-panel").isVisible(), false);
    },
  );
});

test("a working-copy search opens the original, compares each Git stage, and returns to the saved line", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        const file = path.join(root, "release.txt");
        const summary = path.join(root, "summary.txt");
        await git("init", "-q");
        await writeFile(file, "common\nHEAD version\n");
        await writeFile(summary, "Original summary\n");
        await git("add", "--", "release.txt", "summary.txt");
        await git("commit", "-qm", "base");
        await writeFile(file, "common\nINDEX version\n");
        await git("add", "--", "release.txt");
        await writeFile(file, "common\nWORKING version\n");
        await writeFile(summary, "Updated summary\n");
      },
    },
    async ({ page, git, root }) => {
      const before = await git("ls-files", "--stage");
      const query = page.locator("#query");
      await query.fill("WORKING");
      await page.locator("#search-contents").click();
      await page
        .locator("#results")
        .getByRole("button", { name: /release\.txt:2/ })
        .click();
      const content = page.locator("#content");
      await content.locator(".code-range-status").filter({ hasText: "2行を選択" }).waitFor();
      await page.getByRole("button", { name: "差分", exact: true }).click();
      const sides = content.locator(".diff-side");
      async function expectSides(left, right) {
        await expect(sides.nth(0)).toContainText(left);
        await expect(sides.nth(1)).toContainText(right);
      }
      await expectSides(/INDEX version/, /WORKING version/);
      await page.getByRole("combobox", { name: "比較対象" }).selectOption("staged");
      await expectSides(/HEAD version/, /INDEX version/);
      const position = page.getByRole("group", { name: "ファイル内の変更" }).getByRole("status");
      const nextChange = page.getByRole("button", { name: "次の変更", exact: true });
      await nextChange.press("Enter");
      await expect(position).toHaveText("1 / 1");
      await expect(nextChange).toBeFocused();
      await writeFile(path.join(root, "release.txt"), "common\nSAVED while comparing\n");
      await page.getByRole("button", { name: "コード", exact: true }).click();
      await content.locator("pre.code").filter({ hasText: "SAVED while comparing" }).waitFor();
      assert.match(await content.locator(".code-range-status").textContent(), /2行を選択/);
      await page.getByRole("button", { name: "差分", exact: true }).click();
      await expectSides(/HEAD version/, /INDEX version/);
      await expect(position).toHaveText("– / 1");
      await nextChange.press("Enter");
      await content
        .locator(".added[data-current-hunk]")
        .filter({ hasText: "INDEX version" })
        .waitFor();
      await page.getByRole("button", { name: "次の変更ファイル", exact: true }).press("Enter");
      await expectSides(/Original summary/, /Updated summary/);
      assert.equal(await page.locator("#file-name").textContent(), "summary.txt");
      await page.getByRole("button", { name: "前の変更ファイル", exact: true }).press("Enter");
      await expectSides(/HEAD version/, /INDEX version/);
      assert.equal(await git("ls-files", "--stage"), before);
    },
  );
});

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

test("managed folders open on demand; Git-ignored folders filter out without hiding tracked files", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        for (const dir of ["node_modules", "output", "retained"]) {
          await mkdir(path.join(root, dir));
          await writeFile(path.join(root, dir, "note.txt"), `member: ${dir}`);
        }
        await writeFile(path.join(root, ".gitignore"), "/output/\n/retained/\n");
        await git("init", "-q");
        await git("add", "-f", ".gitignore", "retained/note.txt", "node_modules/note.txt");
        await git("commit", "-qm", "base");
      },
    },
    async ({ page }) => {
      const requests = [];
      page.on("request", (r) => {
        if (!r.url().endsWith("/api")) return;
        const body = r.postDataJSON();
        if (body.op === "list") requests.push(body.id);
        if (body.op === "list-batch") requests.push(...body.ids);
      });
      // Observe the full reload from before its first listing.
      const firstListing = page.waitForResponse((response) => {
        const request = response.request();
        return request.url().endsWith("/api") && request.postDataJSON()?.op === "list";
      });
      await page.reload();
      const { entries } = await (await firstListing).json();
      const id = entries.find((entry) => entry.name === "node_modules").id;
      const tree = page.locator("#tree");
      const managed = tree.getByRole("button", { name: /node_modules.*Node\.js の依存フォルダ/ });
      const ignored = tree.getByRole("button", { name: /output.*Gitで無視/ });
      const retained = tree.getByRole("button", { name: /^retained/ });
      await managed.locator(".tree-package-badge").waitFor();
      await ignored.waitFor();
      assert.doesNotMatch((await retained.getAttribute("aria-label")) ?? "", /Gitで無視/);
      const controls = await managed.getAttribute("aria-controls");
      assert.ok(controls);
      const children = tree.locator(`[id=${JSON.stringify(controls)}]`);
      await expect(children).toBeAttached();
      await expect(children).toBeHidden();
      assert.ok(requests.length > 0 && !requests.includes(id));
      await page.locator("#query").fill("note.txt");
      const results = page.locator("#results");
      await results.getByRole("button", { name: /retained\/note\.txt/ }).waitFor();
      assert.equal(await results.getByRole("button", { name: /node_modules/ }).count(), 0);
      await page.locator("#query").press("Escape");
      await managed.press("Enter");
      await expect(children).toBeVisible();
      await children.getByRole("button", { name: /^note\.txt/ }).click();
      await page.locator("#content pre.code").filter({ hasText: "member: node_modules" }).waitFor();
      assert.equal(requests.filter((item) => item === id).length, 1);
      await page.getByRole("button", { name: "絞り込み", exact: true }).click();
      await page.locator("#exclude-ignored").check();
      await tree.getByRole("button", { name: /^retained/ }).waitFor();
      await expect(tree.getByRole("button", { name: /^output/ })).toHaveCount(0);
    },
  );
});

test("changing the top folder limits the next full-text search to that subtree", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        for (const folder of ["仕様", "運用"]) {
          await mkdir(path.join(root, folder));
          await writeFile(path.join(root, folder, "手順.md"), `# ${folder}\n確認項目: ${folder}\n`);
        }
      },
    },
    async ({ page, root }) => {
      const query = page.locator("#query");
      const rows = page.locator("#results").getByRole("button");
      const contents = page.getByRole("button", { name: "全文", exact: true });
      await query.fill("確認項目");
      await contents.click();
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: "仕様/手順.md:2" })).toBeVisible();
      await expect(rows.filter({ hasText: "運用/手順.md:2" })).toBeVisible();
      await query.press("Escape");
      const tree = page.getByRole("navigation", { name: "ファイルツリー" });
      await tree.getByRole("button", { name: "運用", exact: true }).hover();
      await tree
        .getByRole("button", { name: "「運用」をトップにして表示する", exact: true })
        .click();
      await expect(page.locator("#folder-name")).toHaveAttribute("title", path.join(root, "運用"));
      await query.fill("確認項目");
      await contents.click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("確認項目: 運用");
      await rows.click();
      await expect(page.locator("#file-name")).toHaveAttribute(
        "title",
        path.join(root, "運用", "手順.md"),
      );
      await expect(page.locator(".code-range-status")).toHaveText("2行を選択");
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

test("the first diff keeps the readable stage when an external save changes the working copy encoding", async ({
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
      await writeFile(path.join(root, name), Buffer.from("\uFEFFworking copy\n", "utf16le"));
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
      assert.deepEqual(reads, ["unstaged", "diff-stages", "staged"]);
      assert.equal(await git("ls-files", "--stage"), index);
    },
  );
});
