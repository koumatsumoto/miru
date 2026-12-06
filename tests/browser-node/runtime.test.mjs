import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { withViewer, assertEventually } from "./fixtures.mjs";

test("opens a real workspace, remembers the selected file on reload, and releases its listener on exit", async () => {
  let address;
  await withViewer(
    { prepare: ({ root }) => writeFile(path.join(root, "notes.txt"), "one\ntwo\n") },
    async ({ page, url }) => {
      address = url;
      await page.locator("#tree").getByText("notes.txt", { exact: true }).click();
      await assertEventually(async () =>
        assert.equal(await page.locator("#content pre.code").textContent(), "one\ntwo\n"),
      );
      await page.reload();
      await assertEventually(async () => {
        assert.equal(await page.locator("#file-name").textContent(), "notes.txt");
        assert.equal(await page.locator("#content pre.code").textContent(), "one\ntwo\n");
      });
    },
  );
  await assert.rejects(
    fetch(address, { signal: AbortSignal.timeout(1500) }),
    (e) => e.cause?.code === "ECONNREFUSED",
  );
});

test("a failed scenario keeps its original assertion and disposes the temporary home", async () => {
  const primary = new Error("fixture assertion");
  let temporaryHome;
  await assert.rejects(
    withViewer({}, async ({ page, home }) => {
      temporaryHome = home;
      await page.close(); // There is no visible workspace to capture.
      throw primary;
    }),
    (e) => e === primary,
  );
  await assert.rejects(readFile(path.join(temporaryHome, "workspace", "unused")), {
    code: "ENOENT",
  });
  await assert.rejects(readFile(temporaryHome), { code: "ENOENT" });
});

test(
  "two tabs at the resident origin keep separate workspace selections when one reloads",
  {
    skip: process.platform === "win32" ? "Native Windows uses foreground views." : false,
  },
  async () => {
    await withViewer(
      {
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
        await assertEventually(async () => {
          assert.equal(page.url(), origin);
          assert.equal(second.url(), origin);
          assert.equal(await page.locator("#file-name").textContent(), "notes.txt");
          assert.equal(await page.locator("#content pre.code").textContent(), "first folder\n");
          assert.equal(await second.locator("#file-name").textContent(), "second.txt");
          assert.equal(await second.locator("#content pre.code").textContent(), "other folder\n");
        });
      },
    );
  },
);
