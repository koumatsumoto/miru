import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { withViewer } from "./fixtures.mjs";

test("browse a folder, copy a file path, search within the top, and return to the parent", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        await mkdir(path.join(root, "資料"));
        await mkdir(path.join(root, "営業"));
        await writeFile(path.join(root, "資料", "notes.txt"), "読めた\n");
        await writeFile(path.join(root, "outside.txt"), "別のフォルダ\n");
      },
    },
    async ({ page, root }) => {
      assert.equal(await page.title(), "Miru");
      const tabIcon = await page.locator('link[rel~="icon" i]').evaluate((link) => link.href);
      const headerImages = page.getByRole("banner").locator("img:visible");
      await expect
        .poll(() =>
          headerImages.evaluateAll((images) =>
            images.filter((image) => image.naturalWidth > 0).map((image) => image.currentSrc),
          ),
        )
        .toContain(tabIcon);
      const tree = page.getByRole("navigation", { name: "ファイルツリー" });
      const folder = tree.getByRole("button", { name: "資料", exact: true });
      const inside = tree.getByRole("button", { name: "notes.txt", exact: true });
      await folder.press("Enter");
      await inside.waitFor();
      await folder.press("Enter");
      await inside.waitFor({ state: "hidden" });

      await folder.press("Shift+F10");
      const folderMenu = page.getByRole("menu", { name: "フォルダの操作", exact: true });
      await expect(
        folderMenu.getByRole("menuitem", { name: "ファイルマネージャーで開く", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");

      for (const name of ["営業", "資料"]) {
        await tree.getByRole("button", { name, exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(
          tree.getByRole("button", { name: `「${name}」をトップにして表示する`, exact: true }),
        ).toBeFocused();
      }
      await page.keyboard.press("Enter");
      await expect(page.locator("#folder-name")).toHaveText("資料");
      await inside.press("Shift+F10");
      const menu = page.getByRole("menu", { name: "ファイルの操作" });
      await expect(
        menu.getByRole("menuitem", { name: "ファイルの場所を表示", exact: true }),
      ).toBeVisible();
      await expect(
        menu.getByRole("menuitem", { name: "ファイルマネージャーで開く", exact: true }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      assert.ok(await inside.evaluate((el) => el.matches(":focus")));
      await inside.click({ button: "right" });
      await menu.getByRole("menuitem", { name: "パスをコピー", exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(path.join(root, "資料", "notes.txt"));

      const q = page.getByRole("searchbox", { name: "ファイルを検索" });
      await q.fill("notes");
      const hit = page
        .locator("#results")
        .getByRole("button", { name: "· notes.txt", exact: true });
      await hit.waitFor();
      await q.press("ArrowDown");
      assert.ok(await hit.evaluate((el) => el.matches(":focus")));
      await page.keyboard.press("Enter");
      await expect(page.locator("#content .code")).toHaveJSProperty("textContent", "読めた\n");
      await page.getByRole("button", { name: "親を一段表示" }).press("Enter");
      await tree.getByRole("button", { name: "outside.txt", exact: true }).waitFor();
    },
  );
});

test("truncated Explorer labels do not show a tooltip on hover", async ({ browser }) => {
  const prefix = "2026年12月_運用設計レビュー_リリース前の最終確認_";
  const names = [prefix + "営業.txt", prefix + "経理.txt"];
  await withViewer(
    {
      browser,
      async prepare({ root }) {
        for (const [index, name] of names.entries())
          await writeFile(path.join(root, name), `部署${index + 1}\n`);
      },
    },
    async ({ page }) => {
      const tree = page.getByRole("navigation", { name: "ファイルツリー" });
      for (const [index, name] of names.entries()) {
        const row = tree.getByRole("button", { name, exact: true });
        const label = row.locator(".tree-label");
        await label.hover();
        assert.ok(await label.evaluate((node) => node.scrollWidth > node.clientWidth));
        assert.equal(
          await label.evaluate((node) => node.closest("[title]")?.getAttribute("title") ?? null),
          null,
        );
        await row.click();
        await expect(page.locator("#content .code")).toHaveText(`部署${index + 1}`);
      }
    },
  );
});

for (const reload of [false, true]) {
  test(`returns to the existing parent after the current folder is renamed (${reload ? "reloaded" : "open tab"})`, async ({
    browser,
  }) => {
    await withViewer(
      {
        browser,
        target: "資料/notes.txt",
        async prepare({ root }) {
          await mkdir(path.join(root, "資料"));
          await writeFile(path.join(root, "資料", "notes.txt"), "作業中のメモ\n");
          await writeFile(path.join(root, "overview.txt"), "親フォルダの案内\n");
        },
      },
      async ({ page, root }) => {
        const reader = page.locator("#content");
        const heading = page.locator("#folder-name");
        const tree = page.getByRole("navigation", { name: "ファイルツリー" });
        await expect(reader.locator("pre.code")).toContainText("作業中のメモ");
        await rename(path.join(root, "資料"), path.join(root, "過去資料"));
        const parents = [];
        page.on("request", (request) => {
          if (request.url().endsWith("/api") && request.postDataJSON()?.op === "parent")
            parents.push(request);
        });
        if (reload) {
          await page.reload();
          await expect(page.locator("#status")).toContainText("表示中のフォルダが変わりました");
          await expect(reader).not.toContainText("作業中のメモ");
        }
        expect(parents).toHaveLength(0);
        const up = page.getByRole("button", { name: "親を一段表示" });
        await expect(up).toBeEnabled();
        await up.press("Enter");
        await expect(heading).toHaveAttribute("title", root);
        await expect(heading).toBeFocused();
        await expect(tree.getByRole("button", { name: "過去資料", exact: true })).toBeVisible();
        await expect(reader).not.toContainText("作業中のメモ");
        await tree.getByRole("button", { name: "overview.txt", exact: true }).click();
        await expect(reader.locator("pre.code")).toContainText("親フォルダの案内");
        await tree.getByRole("button", { name: "過去資料", exact: true }).press("Enter");
        await tree.getByRole("button", { name: "notes.txt", exact: true }).click();
        await expect(reader.locator("pre.code")).toContainText("作業中のメモ");
        expect(parents).toHaveLength(1);
      },
    );
  });
}

test("save a theme, return keyboard focus, and keep the reader preference on reload", async ({
  browser,
}) => {
  await withViewer(
    {
      browser,
      target: "hello.md",
      prepare: ({ root }) => writeFile(path.join(root, "hello.md"), "# Hello\n"),
    },
    async ({ page, home }) => {
      const heading = page
        .frameLocator(".document-preview")
        .getByRole("heading", { name: "Hello" });
      await heading.waitFor();
      const toggle = page.getByRole("button", { name: "設定", exact: true });
      await toggle.press("Enter");
      const panel = page.getByRole("region", { name: "設定" });
      assert.ok(
        await panel.getByRole("heading", { name: "設定" }).evaluate((el) => el.matches(":focus")),
      );
      await panel.getByRole("radio", { name: "ダーク" }).check();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(async () => {
        const settings = JSON.parse(
          await readFile(path.join(home, ".miru", "settings.json"), "utf8"),
        );
        expect(settings.theme).toBe("dark");
      }).toPass({ timeout: 5000 });
      await page.keyboard.press("Escape");
      assert.ok(await toggle.evaluate((el) => el.matches(":focus")));
      await heading.waitFor();
      await page.reload();
      await heading.waitFor();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    },
  );
});

test("desktop divider and a long filename leave source, preview and actual Git comparison accessible", async ({
  browser,
}) => {
  const name = "長い名前".repeat(14) + " 資料.md";
  const long = Array.from({ length: 100 }, (_, i) => "段落" + i).join("\n\n");
  await withViewer(
    {
      browser,
      target: name,
      viewport: { width: 1200, height: 720 },
      async prepare({ root, git }) {
        await writeFile(path.join(root, name), "# Before\n");
        await git("init", "-q");
        await git("add", "--", name);
        await git(
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "commit",
          "-qm",
          "Before",
        );
        await writeFile(path.join(root, name), "# After\n\n" + long);
      },
    },
    async ({ page, root }) => {
      const handle = page.getByRole("separator", { name: "サイドナビの幅" });
      // The static shell already has a separator; wait until the viewer has bound its controls.
      await page
        .frameLocator(".document-preview")
        .getByRole("heading", { name: "After" })
        .waitFor();
      const width = Number(await handle.getAttribute("aria-valuenow"));
      await handle.press("ArrowRight");
      assert.equal(Number(await handle.getAttribute("aria-valuenow")), width + 12);
      await page.reload();
      await page
        .frameLocator(".document-preview")
        .getByRole("heading", { name: "After" })
        .waitFor();
      assert.equal(Number(await handle.getAttribute("aria-valuenow")), width + 12);
      const title = page.locator("#file-name");
      assert.equal(await title.getAttribute("title"), path.join(root, name));

      await page.setViewportSize({ width: 720, height: 650 });
      const modes = page.getByRole("group", { name: "ファイルの表示方式" });
      await modes.getByRole("button", { name: "コード" }).press("Enter");
      const code = page.locator("#content .code");
      await expect(code).toContainText("段落99");
      const content = page.locator("#content");
      // Check that the actual scroll owner moves; scrollbar decoration alone is not a reading behavior.
      await content.focus();
      await page.keyboard.press("PageDown");
      await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await modes.getByRole("button", { name: "差分" }).press("Enter");
      await expect(content.locator(".diff-side").first()).toContainText("Before");
      await expect(content.locator(".diff-side").last()).toContainText("After");
      await modes.getByRole("button", { name: "プレビュー" }).press("Enter");
      await page
        .frameLocator(".document-preview")
        .getByRole("heading", { name: "After" })
        .waitFor();
    },
  );
});

test("reads the selected original while the Git comparison metadata is still loading", async ({
  browser,
}) => {
  const original = "今編集中の原文\r\n";
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        const file = path.join(root, "notes.txt");
        await git("init", "-q");
        await writeFile(file, "前の原文\r\n");
        await git("add", "--", "notes.txt");
        await git("commit", "-qm", "before editing");
        await writeFile(file, original);
      },
    },
    async ({ page }) => {
      const pending = Promise.withResolvers();
      const ready = Promise.withResolvers();
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON()?.op === "diff-stages") {
          pending.resolve();
          await ready.promise;
        }
        await route.fallback();
      });
      try {
        await page.getByRole("button", { name: /^notes\.txt/ }).click();
        await pending.promise;
        const diff = page.getByRole("button", { name: "差分", exact: true });
        await expect(diff).toBeDisabled();
        await expect(page.locator("#content pre.code")).toHaveJSProperty("textContent", original);
        ready.resolve();
        await expect(diff).toBeEnabled();
      } finally {
        ready.resolve();
      }
    },
  );
});
for (const activation of ["click", "Space"]) {
  test(`explicitly choosing the browser's default theme with ${activation} keeps it after the system theme changes`, async ({
    browser,
  }) => {
    await withViewer({ browser }, async ({ page, home }) => {
      const file = path.join(home, ".miru", "settings.json");
      const ops = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api")
          ops.push(request.postDataJSON().op);
      });
      const toggle = page.getByRole("button", { name: "設定", exact: true });
      await toggle.click();
      const light = page.getByRole("radio", { name: "ライト" });
      await expect(light).toBeChecked();
      await light.focus();
      await assert.rejects(readFile(file), { code: "ENOENT" });
      if (activation === "click") await light.click();
      else await light.press("Space");
      await expect.poll(() => readFile(file, "utf8").catch(() => "")).toBe('{"theme":"light"}\n');
      await expect(light).toBeEnabled();
      await light.click();

      await page.emulateMedia({ colorScheme: "dark" });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      assert.equal(ops.filter((op) => op === "set-theme").length, 1);
    });
  });
}

test("reopening Settings reads the theme saved by another tab before choosing a new one", async ({
  browser,
}) => {
  await withViewer({ browser }, async ({ page, context, url }) => {
    const toggle = (tab) => tab.getByRole("button", { name: "設定", exact: true });
    const theme = (tab, name) => tab.getByRole("radio", { name, exact: true });
    await toggle(page).click();
    await theme(page, "ダーク").check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await toggle(page).click();

    const other = await context.newPage();
    await other.goto(url);
    await expect(other.locator("html")).toHaveAttribute("data-theme", "dark");
    await toggle(other).click();
    await theme(other, "ライト").check();
    await expect(other.locator("html")).toHaveAttribute("data-theme", "light");

    await toggle(page).click();
    await expect(theme(page, "ライト")).toBeChecked();
    await theme(page, "ダーク").check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await other.reload();
    await expect(other.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});

test("a pending deleted-file check does not close Settings opened afterwards", async ({
  browser,
}) => {
  const name = "notes.txt";
  const restored = "restored source\n";
  await withViewer(
    {
      browser,
      async prepare({ root, git }) {
        await git("init", "-q");
        await writeFile(path.join(root, name), restored);
        await git("add", "--", name);
        await git("commit", "-qm", "note");
        await git("rm", "--", name);
      },
    },
    async ({ page, git }) => {
      const row = page.locator("#tree").getByRole("button", { name: /notes\.txt · 削除済み/u });
      await expect(row).toBeVisible();
      await git("restore", "--source=HEAD", "--staged", "--worktree", "--", name);
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      await page.route("**/api", async (route) => {
        if (route.request().postDataJSON()?.op === "refresh") {
          started.resolve();
          await resume.promise;
        }
        await route.fallback();
      });
      const toggle = page.getByRole("button", { name: "設定", exact: true });
      const settings = page.locator("#settings-title");
      try {
        await row.click();
        await started.promise;
        await toggle.click();
        await expect(settings).toBeFocused();
      } finally {
        resume.resolve();
      }
      await expect(page.locator("#content pre.code")).toHaveJSProperty("textContent", restored);
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(settings).toBeFocused();
      await page.locator("#tree").getByRole("button", { name, exact: true }).click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    },
  );
});
