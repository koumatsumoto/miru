import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { checkoutEnvironment } from "../src/server/git-environment";
import { buildRevision } from "../vite.config";

it("uses only the checkout or worktree that is being built for the displayed revision", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "miru-build-version-"));
  const gitConfig = path.join(root, "fixture.gitconfig");
  const hooks = path.join(root, "empty-hooks");
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", ["-C", cwd, "-c", `core.hooksPath=${hooks}`, ...args], {
      env: {
        ...checkoutEnvironment(),
        GIT_CONFIG_GLOBAL: gitConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_COUNT: "0",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  }
  function checkout(name: string) {
    const folder = path.join(root, name);
    mkdirSync(folder);
    git(folder, "init", "--quiet");
    git(
      folder,
      "-c",
      "user.name=Miru fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      name,
    );
    return folder;
  }

  try {
    writeFileSync(gitConfig, "");
    const source = checkout("Miru checkout");
    const unrelated = checkout("another project");
    const revision = git(source, "rev-parse", "--short=8", "HEAD");
    expect(git(unrelated, "rev-parse", "--short=8", "HEAD")).not.toBe(revision);
    const worktree = path.join(root, "detached build");
    git(source, "worktree", "add", "--quiet", "--detach", worktree, "HEAD");

    vi.stubEnv("GIT_DIR", path.join(unrelated, ".git"));
    vi.stubEnv("GIT_WORK_TREE", unrelated);
    expect(buildRevision(source)).toBe(revision);
    expect(buildRevision(worktree)).toBe(revision);

    const archive = path.join(unrelated, "unpacked sources");
    mkdirSync(archive);
    expect(buildRevision(archive)).toBe("");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
