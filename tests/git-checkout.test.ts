import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { checkoutEnvironment } from "../src/server/git-environment";
import { createViewerOperation } from "../src/server/viewer-operations";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
  });
}

it.each([
  { autocrlf: "false", ending: "\n" },
  { autocrlf: "true", ending: "\r\n" },
])(
  "compares original bytes from a Japanese-path checkout with core.autocrlf=$autocrlf",
  async ({ autocrlf, ending }) => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-git-checkout-")));
    try {
      // Use a real empty file: Git for Windows cannot open Node's os.devNull here.
      const config = path.join(base, "gitconfig");
      await writeFile(config, "");
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_GLOBAL", config);
      const source = path.join(base, "元のリポジトリ");
      const checkout = path.join(base, "日本語 checkout");
      const name = "四半期 日報.txt";
      const baseText = "集計: Café\n備考: 確認中\n";
      const stagedText = "集計: Cafe\u0301\n備考: 確認中\n";
      const workingText = "集計: Cafe\u0301\n備考: 確認済み\n";
      const worktreeSpelling = (text: string) => text.replaceAll("\n", ending);
      await mkdir(source);
      git(source, "init", "-q");
      git(source, "config", "user.name", "Miru test");
      git(source, "config", "user.email", "miru@example.test");
      git(source, "config", "core.autocrlf", "false");
      await writeFile(path.join(source, ".gitattributes"), "*.txt text\n");
      await writeFile(path.join(source, name), baseText);
      git(source, "add", ".");
      git(source, "commit", "-qm", "Base text");
      // Pin the otherwise platform-native ending; autocrlf=true still selects CRLF.
      git(
        base,
        "clone",
        "-q",
        "--config",
        "core.eol=lf",
        "--config",
        "core.autocrlf=" + autocrlf,
        source,
        checkout,
      );
      const file = path.join(checkout, name);
      expect(await readFile(file)).toEqual(Buffer.from(worktreeSpelling(baseText)));
      expect(git(checkout, "show", "HEAD:" + name)).toEqual(Buffer.from(baseText));

      const operation = createViewerOperation({ home: base, target: file }, Buffer.alloc(32, 3));
      const state = await operation({ op: "state" });
      if (!("root" in state) || !state.root || !state.selected) throw new Error("Expected file");
      const { id } = state.selected;
      const context = { root: state.root.displayPath, selected: id, diffMode: false };
      const stages = () => operation({ op: "diff-stages", context, id });
      expect(await stages()).toEqual({ stages: [] });

      await writeFile(file, worktreeSpelling(stagedText));
      git(checkout, "add", "--", name);
      expect(git(checkout, "show", ":" + name)).toEqual(Buffer.from(stagedText));
      expect(await stages()).toEqual({ stages: ["staged"] });
      await writeFile(file, worktreeSpelling(workingText));
      const index = path.join(checkout, ".git", "index");
      const beforeRead = await readFile(index);
      expect(await stages()).toEqual({ stages: ["unstaged", "staged"] });
      expect(await operation({ op: "diff", context, id, stage: "staged" })).toEqual({
        before: baseText,
        after: stagedText,
        binary: false,
      });
      expect(await operation({ op: "diff", context, id, stage: "unstaged" })).toEqual({
        before: stagedText,
        after: worktreeSpelling(workingText),
        binary: false,
      });
      expect(await operation({ op: "read", context, id })).toMatchObject({
        text: worktreeSpelling(workingText),
      });
      expect(await readFile(index)).toEqual(beforeRead);
    } finally {
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    }
  },
);
