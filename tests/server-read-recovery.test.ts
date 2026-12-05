import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { isNavigationState } from "../src/shared/viewer-api";
import { startServer } from "../src/server/server";

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "keeps a selected file when read permission is lost and retries it when permission returns",
  async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "miru-read-recovery-"));
    try {
      const name = "権限チェック.md";
      const original = "# 表示を再開\n";
      const target = path.join(home, name);
      await writeFile(target, original, { mode: 0o600 });

      const viewer = await startServer({
        target,
        home,
        loadedAssets: { index: "__EV_SESSION__", assets: new Map() },
      });
      try {
        const access = await (await fetch(viewer.url)).text();
        const send = (body: Record<string, unknown>) =>
          fetch(`${viewer.url}/api`, {
            method: "POST",
            headers: {
              Origin: viewer.url,
              "X-EV-Session": access,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          });
        const opened: unknown = await (await send({ op: "state" })).json();
        if (!isNavigationState(opened) || !opened.root || !opened.selected)
          throw new Error("The fixture did not open its selected file");
        expect(opened.selected.name).toBe(name);
        const id = opened.selected.id;
        const context = { root: opened.root.displayPath, selected: id, diffMode: false };
        const read = () => send({ op: "read", id, context });
        expect(await (await read()).json()).toMatchObject({ text: original });

        await chmod(target, 0);
        try {
          const denied = await read();
          expect(denied.status).toBe(422);
          expect(denied.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
          expect(await denied.json()).toEqual({
            error: "この項目を読み込めません。アクセス権を確認し、ページを再読み込みしてください。",
          });
          expect(await (await send({ op: "refresh", context })).json()).toEqual(opened);
        } finally {
          await chmod(target, 0o600);
        }

        const recovered = await read();
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toMatchObject({ relativePath: name, text: original });
      } finally {
        await viewer.close();
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
