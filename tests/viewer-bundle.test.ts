import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { loadWebAssets } from "../src/server/server";

const incompleteBundleNotice =
  "表示用ファイルが不完全です。ソース版は再ビルドし、配布版は再インストールしてください。";

const viewerScript = '<script type="module" src="/assets/view.js"></script>';

it("gives recovery steps for missing installed viewer files without confusing other IO errors", async ({
  onTestFinished,
}) => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-incomplete-install-"));
  onTestFinished(() => rm(web, { recursive: true, force: true }));
  await expect(loadWebAssets(web)).rejects.toMatchObject({ message: incompleteBundleNotice });
  const html = "__EV_SESSION__" + viewerScript;
  await writeFile(path.join(web, "index.html"), html);
  await expect(loadWebAssets(web)).rejects.toMatchObject({ message: incompleteBundleNotice });
  const assets = path.join(web, "assets");
  await writeFile(assets, "not a directory");
  await expect(loadWebAssets(web)).rejects.toMatchObject({ code: "ENOTDIR" });
  await rm(assets);
  await mkdir(assets);
  await writeFile(path.join(assets, "view.js"), "export {};");
  await expect(loadWebAssets(web)).resolves.toMatchObject({ index: html });
});

it("does not open a blank viewer when its installed HTML loses the entry script or session marker", async ({
  onTestFinished,
}) => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-built-viewer-"));
  onTestFinished(() => rm(web, { recursive: true, force: true }));
  await mkdir(path.join(web, "assets"));
  await writeFile(path.join(web, "assets", "view.js"), "export {};");
  const index = path.join(web, "index.html");
  const template = (markers: number) =>
    `<meta name="ev-session" content="${"__EV_SESSION__".repeat(markers)}">`;
  for (const markers of [0, 2]) {
    await writeFile(index, template(markers) + viewerScript);
    await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  }
  await writeFile(index, template(1));
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(index, template(1) + viewerScript);
  expect((await loadWebAssets(web)).index).toBe(template(1) + viewerScript);
});

it("loads the viewer only when all assets declared by the built HTML are present and nonempty", async ({
  onTestFinished,
}) => {
  const web = await mkdtemp(path.join(os.tmpdir(), "miru-declared-assets-"));
  onTestFinished(() => rm(web, { recursive: true, force: true }));
  const assets = path.join(web, "assets");
  await mkdir(path.join(assets, "scripts"), { recursive: true });
  const entry = path.join(assets, "scripts", "app.js");
  const style = path.join(assets, "theme.css");
  await writeFile(
    path.join(web, "index.html"),
    '<meta name="ev-session" content="__EV_SESSION__"><link href="/assets/theme.css" rel="stylesheet"><script type="module" src="/assets/scripts/app.js"></script>',
  );
  await writeFile(style, ".visible {}");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(entry, "");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(entry, "export {};");
  await writeFile(style, "");
  await expect(loadWebAssets(web)).rejects.toThrow(incompleteBundleNotice);
  await writeFile(style, ".visible {}");
  await writeFile(path.join(assets, "unused.txt"), "");
  const loaded = await loadWebAssets(web);
  expect(loaded.assets.get("/assets/scripts/app.js")?.toString()).toBe("export {};");
  expect(loaded.assets.get("/assets/theme.css")?.toString()).toBe(".visible {}");
});
