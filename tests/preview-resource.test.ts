import { afterEach, expect, it } from "vite-plus/test";
import {
  appendFile,
  mkdtemp,
  mkdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readContent } from "../src/server/file/read";
import { localResource } from "../src/server/preview-resources";
import { UserError, Workspace } from "../src/server/workspace";

const dirs: string[] = [];
const onePixelGif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-resource-")));
  dirs.push(root);
  const visible = path.join(root, "visible");
  const outside = path.join(root, "visible-neighbor");
  await mkdir(visible);
  await mkdir(outside);
  await writeFile(path.join(visible, "page.md"), "# Local");
  await writeFile(path.join(outside, "secret.png"), "/* private outside scope */");
  const workspace = new Workspace(root);
  await workspace.open(visible);
  return { visible, outside, workspace, id: workspace.id(path.join(visible, "page.md")) };
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("rejects decoded traversal, remote schemes, controls and malformed references", async () => {
  const { workspace, id } = await fixture();
  for (const reference of [
    "../visible-neighbor/secret.css",
    "%2e%2e/visible-neighbor/secret.css",
    "..%2Fvisible-neighbor%2Fsecret.css",
    "%2e%2e%2fvisible-neighbor/secret.css?version=1#theme",
    "HTTPS://example.invalid/style.css",
    "//example.invalid/style.css",
    "file:///tmp/style.css",
    "javascript:alert(1)",
    "data:text/css,body{}",
    "https%3A%2F%2Fexample.invalid/style.css",
    "%2Ftmp/style.css",
    "C%3A%5Cstyle.css",
    "%5C%5Cserver%5Cshare%5Cstyle.css",
    "style\0.css",
    "style%00.css",
    "style\n.css",
    "style%0a.css",
    "%",
    "%GG.css",
    "%E0%A4%A.css",
    "#fragment",
    "x".repeat(4097),
    null,
    42,
  ])
    await expect(localResource(workspace, id, reference)).rejects.toBeInstanceOf(UserError);
});

it("returns only raster MIME and bytes for literal names, local parent references and in-scope symlinks", async () => {
  const { visible, workspace, id } = await fixture();
  const name = "日本語 #?%.png";
  const bytes = "image bytes";
  const raster = { mime: "image/png", data: Buffer.from(bytes).toString("base64") };
  await writeFile(path.join(visible, name), bytes);
  const reference = encodeURIComponent(name);
  expect(await localResource(workspace, id, `${reference}?version=1#theme`)).toEqual(raster);

  const nested = path.join(visible, "nested");
  const document = path.join(nested, "page.MARKDOWN");
  const alias = path.join(visible, "linked-document.txt");
  await mkdir(nested);
  await writeFile(document, "# Nested");
  await symlink(document, alias);
  for (const target of [document, alias])
    expect(await localResource(workspace, workspace.id(target), `../${reference}`)).toEqual(raster);

  await symlink(path.join(visible, name), path.join(visible, "linked.png"));
  expect(await localResource(workspace, id, "linked.png")).toEqual(raster);
});

it("serves a mixed-case GIF with the same bytes whether selected or newly available in Markdown", async () => {
  const { visible, workspace, id } = await fixture();
  const filename = "figure.GiF";
  const picture = path.join(visible, filename);
  await expect(localResource(workspace, id, filename)).rejects.toThrow();
  await writeFile(picture, "");
  expect(await localResource(workspace, id, filename)).toEqual({ mime: "image/gif", data: "" });
  expect(await readContent(picture, visible)).toEqual({
    mime: "image/gif",
    data: "",
    text: "",
    binary: false,
  });

  await writeFile(picture, Buffer.from(onePixelGif, "base64"));
  expect(await localResource(workspace, id, filename)).toEqual({
    mime: "image/gif",
    data: onePixelGif,
  });
  expect(await readContent(picture, visible)).toEqual({
    mime: "image/gif",
    data: onePixelGif,
    text: "",
    binary: false,
  });
});

it.skipIf(process.platform === "win32")(
  "uses the resolved image's MIME for an alias, not the link's suffix",
  async () => {
    const { visible, workspace, id } = await fixture();
    const gif = path.join(visible, "actual.GiF");
    const alias = path.join(visible, "alias.png");
    await writeFile(gif, Buffer.from(onePixelGif, "base64"));
    await symlink(gif, alias);
    const actual = await workspace.resolve(workspace.id(alias));
    expect(await localResource(workspace, id, "alias.png")).toEqual({
      mime: "image/gif",
      data: onePixelGif,
    });
    expect(await readContent(actual, visible)).toMatchObject({
      mime: "image/gif",
      data: onePixelGif,
    });
  },
);

it("accepts the full 2 MiB for a direct file and a Markdown image, but not one more byte", async () => {
  const { visible, workspace, id } = await fixture();
  const text = path.join(visible, "chapter.txt");
  const picture = path.join(visible, "cover.png");
  const bytes = Buffer.alloc(2 * 1024 * 1024, "x");
  await writeFile(text, bytes);
  await writeFile(picture, bytes);
  expect((await readContent(text, visible)).text).toHaveLength(bytes.length);
  const direct = await readContent(picture, visible);
  const embedded = await localResource(workspace, id, "cover.png");
  expect(direct.mime).toBe("image/png");
  expect(Buffer.byteLength(direct.data, "base64")).toBe(bytes.length);
  expect(embedded).toEqual({ mime: direct.mime, data: direct.data });

  await appendFile(text, "x");
  await appendFile(picture, "x");
  await expect(readContent(text, visible)).rejects.toThrow("上限 2 MiB");
  await expect(readContent(picture, visible)).rejects.toThrow("上限 2 MiB");
  await expect(localResource(workspace, id, "cover.png")).rejects.toThrow("上限 2 MiB");
});

it("does not open a raster relative to an HTML file or a directory named like Markdown", async () => {
  const { visible, workspace } = await fixture();
  const html = path.join(visible, "page.html");
  const directory = path.join(visible, "draft.md");
  await writeFile(html, "<h1>Source only</h1>");
  await mkdir(directory);
  await writeFile(path.join(visible, "cover.png"), "image bytes");
  for (const anchor of [html, directory])
    await expect(
      localResource(workspace, workspace.id(anchor), "cover.png"),
    ).rejects.toBeInstanceOf(UserError);
});

it("decodes only once so double-encoded dot segments remain literal filenames", async () => {
  const { visible, workspace, id } = await fixture();
  await mkdir(path.join(visible, "%2e%2e"));
  await writeFile(path.join(visible, "%2e%2e", "literal.png"), "/* literal directory */");
  expect((await localResource(workspace, id, "%252e%252e/literal.png")).data).toBe(
    Buffer.from("/* literal directory */").toString("base64"),
  );
});

it("revalidates resource and base paths after a directory is replaced by an escaping symlink", async () => {
  const { visible, outside, workspace, id } = await fixture();
  const assets = path.join(visible, "assets");
  await mkdir(assets);
  await writeFile(path.join(assets, "secret.png"), "/* initially public */");
  await writeFile(path.join(assets, "page.md"), "# Initial");
  await writeFile(path.join(outside, "page.md"), "# Private");
  const nestedId = workspace.id(path.join(assets, "page.md"));
  expect((await localResource(workspace, id, "assets/secret.png")).mime).toBe("image/png");
  await rename(assets, path.join(visible, "old-assets"));
  await symlink(outside, assets);
  await expect(localResource(workspace, id, "assets/secret.png")).rejects.toBeInstanceOf(UserError);
  await expect(localResource(workspace, nestedId, "secret.png")).rejects.toBeInstanceOf(UserError);
});
