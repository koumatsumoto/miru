import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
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

test("filename search resumes after clearing Japanese composition with the keyboard", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      prepare: ({ root }) => writeFile(path.join(root, "agenda.txt"), "Meeting notes"),
    },
    async ({ context, page }) => {
      const cdp = await context.newCDPSession(page);
      const query = page.locator("#query");
      await expect(query).toBeEnabled();
      await query.focus();
      await expect(query).toBeFocused();
      const text = "ぎじろく";
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await query.press("Enter");
      await expect(query).toHaveValue(text);
      await expect(page.locator("#search-panel")).toBeHidden();
      await query.press("ControlOrMeta+a");
      await query.press("Backspace");
      await expect(query).toHaveValue("");
      await query.pressSequentially("agenda");
      await expect(
        page.locator("#results").getByRole("button", { name: /agenda\.txt/ }),
      ).toBeVisible();
    },
  );
});

test("a slow Explorer filter shows progress only for the current search and clears it after failure", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await writeFile(path.join(root, "before.txt"), "before");
        await writeFile(path.join(root, "after.txt"), "after");
      },
    },
    async ({ page }) => {
      const tree = page.locator("#tree");
      const query = page.locator("#tree-query");
      const progress = tree.getByRole("status");
      const release = Promise.withResolvers();
      const nextStarted = Promise.withResolvers();
      await page.route("**/api", async (route) => {
        const { op, query: term } = route.request().postDataJSON();
        if (op !== "tree-search") return route.fallback();
        if (term === "error")
          return route.fulfill({ status: 422, json: { error: "一覧を取得できません。" } });
        if (term === "after") nextStarted.resolve();
        await release.promise;
        await route.fallback();
      });
      await page.locator("#tree-filter-toggle").click();
      try {
        await query.fill("before");
        await expect(progress).toHaveText("検索中…");
        await expect(tree.getByRole("button")).toHaveCount(0);
        await query.fill("after");
        await nextStarted.promise;
        await expect(progress).toHaveText("検索中…");
        release.resolve();
        await expect(tree.getByRole("button", { name: "after.txt", exact: true })).toBeVisible();
        await expect(tree.getByRole("button", { name: "before.txt", exact: true })).toHaveCount(0);
        await expect(progress).toHaveCount(0);
        await query.fill("error");
        await expect(page.locator("#status")).toHaveText("一覧を取得できません。");
        await expect(progress).toHaveCount(0);
      } finally {
        release.resolve();
      }
    },
  );
});

test("a completed no-match filter does not replace a later line-copy confirmation", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      target: "notes.txt",
      prepare: ({ root }) => writeFile(path.join(root, "notes.txt"), "会議録\n"),
    },
    async ({ page }) => {
      const release = Promise.withResolvers();
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON()?.op === "tree-search") await release.promise;
        await route.fallback();
      });
      const tree = page.locator("#tree");
      const footer = page.locator("#status");
      const copied = "閲覧トップからの相対パスと行番号をコピーしました。";
      const filter = page.locator("#tree-filter-toggle");
      await filter.click();
      await page.locator("#tree-query").fill("missing");
      try {
        await expect(tree.getByRole("status")).toHaveText("検索中…");
        await page.getByRole("group", { name: "コードの行番号" }).press("Shift+F10");
        await page.getByRole("menuitem", { name: "行のパスをコピー", exact: true }).press("Enter");
        await expect(footer).toHaveText(copied);
      } finally {
        release.resolve();
      }
      const noMatch = "一致する項目はありません";
      await expect(tree).toHaveText(noMatch);
      await expect(footer).toHaveText(copied);
      await filter.click();
      await page.locator("#tree-query").fill("another missing name");
      await expect(footer).toHaveText(noMatch);
    },
  );
});
