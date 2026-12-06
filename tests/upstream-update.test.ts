import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { checkoutEnvironment } from "../src/server/git-environment";
import { preferredEntry, updateLocalBuild } from "../src/server/local-update";
import { fixturePackage, linkedLauncher, writeUpdateSources } from "./fixtures/update-source";
import { withUpstreamUpdate } from "../src/server/upstream-update";

it.skipIf(process.platform === "win32")(
  "recognizes a checkout ending in a carriage return without relaxing the root or origin guard",
  async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-upstream-path-")));
    try {
      const root = path.join(base, "local checkout\r");
      const nested = path.join(root, "nested");
      await mkdir(nested, { recursive: true });
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], {
          env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
        });
      git("init", "-q", "-b", "main");
      git(
        "-c",
        "user.name=Miru fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--allow-empty",
        "-qm",
        "Initial revision",
      );
      git("remote", "add", "origin", path.join(base, "not-an-upstream"));
      const update = vi.fn();
      await expect(withUpstreamUpdate(nested, update)).rejects.toThrow("must be the root");
      await expect(withUpstreamUpdate(root, update)).rejects.toThrow("origin must point directly");
      expect(update).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "pins official main, installs new locked dependencies off-tree, and refuses a changed checkout",
  async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-upstream-test-")));
    const registryRequests: string[] = [];
    const registry = createServer((request, response) => {
      registryRequests.push(request.url ?? "");
      response.writeHead(404).end();
    });
    try {
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
      vi.stubEnv("NPM_CONFIG_CACHE", path.join(base, "cache"));
      vi.stubEnv("NPM_CONFIG_OFFLINE", "true");
      vi.stubEnv("NPM_CONFIG_OMIT", "optional");
      const root = path.join(base, "linked");
      const author = path.join(base, "author");
      const remote = path.join(base, "remote.git");
      const shim = path.join(base, "ssh fixture");
      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=MIRU test",
            "-c",
            "user.email=test@example.invalid",
            "-C",
            cwd,
            ...args,
          ],
          {
            env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          },
        ).trim();
      const commit = (cwd: string, message: string) => {
        git(cwd, "add", ".");
        git(cwd, "commit", "-qm", message);
      };
      // No external network or test-only origin override in production.
      await writeFile(shim, '#!/bin/sh\nexec git-upload-pack "$MIRU_TEST_REMOTE"\n', {
        mode: 0o700,
      });
      vi.stubEnv("GIT_SSH_VARIANT", "ssh");
      // Use an executable path rather than a shell command for the space-containing fixture.
      vi.stubEnv("GIT_SSH_COMMAND", undefined);
      vi.stubEnv("GIT_SSH", shim);
      vi.stubEnv("MIRU_TEST_REMOTE", remote);
      git(base, "init", "-q", "--bare", "-b", "main", remote);
      git(base, "init", "-q", "-b", "main", author);
      await writeUpdateSources(author);
      await writeFile(
        path.join(author, ".gitignore"),
        ".cache/\ndist/\nnode_modules/\nignored.fixture\n",
      );
      commit(author, "base");
      git(author, "push", remote, "main");
      git(base, "clone", "-q", remote, root);
      const previous = git(root, "rev-parse", "HEAD");
      await expect(withUpstreamUpdate(root, async () => {})).rejects.toThrow(
        "origin must point directly",
      );
      git(root, "remote", "set-url", "origin", "git@github.com:koumatsumoto/miru.git");
      // The new release also changes the staged build format.
      await writeUpdateSources(author, 2);
      // Build tools often load a platform-specific optional dependency.
      await mkdir(path.join(author, "platform-binding"));
      await writeFile(
        path.join(author, "platform-binding/package.json"),
        '{"name":"platform-binding","version":"1.0.0"}',
      );
      await mkdir(path.join(author, "feature"));
      await writeFile(
        path.join(author, "feature/package.json"),
        JSON.stringify({
          name: "feature",
          version: "1.0.0",
          optionalDependencies: { "platform-binding": "file:../platform-binding" },
        }),
      );
      await writeFile(path.join(author, "feature/revision"), "new dependency");
      await writeFile(
        path.join(author, "package.json"),
        JSON.stringify({ ...fixturePackage, devDependencies: { feature: "file:./feature" } }),
      );
      execFileSync(
        "npm",
        [
          "install",
          "--offline",
          "--package-lock-only",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
        ],
        { cwd: author, stdio: "pipe" },
      );
      await writeFile(path.join(author, "ignored.fixture"), "upstream");
      git(author, "add", "-f", "ignored.fixture");
      commit(author, "new release");
      git(author, "push", remote, "main");
      const target = git(author, "rev-parse", "HEAD");
      // All locked dependencies in the new release are local. A clean npm
      // profile with notices enabled must not reach even this local registry.
      registry.listen(0, "127.0.0.1");
      await once(registry, "listening");
      const address = registry.address();
      if (!address || typeof address === "string") throw new Error("No fixture registry port.");
      vi.stubEnv("CI", "false");
      vi.stubEnv("NPM_CONFIG_CACHE", path.join(base, "update-cache"));
      vi.stubEnv("NPM_CONFIG_OFFLINE", "false");
      vi.stubEnv("NPM_CONFIG_REGISTRY", `http://127.0.0.1:${address.port}`);
      vi.stubEnv("NPM_CONFIG_NOPROXY", "127.0.0.1");
      vi.stubEnv("NPM_CONFIG_UPDATE_NOTIFIER", "true");
      // The linked command may inherit a user-wide npm default; build tools stay project-local.
      vi.stubEnv("NPM_CONFIG_GLOBAL", "true");
      vi.stubEnv("NPM_CONFIG_LOCATION", "global");
      await mkdir(path.join(root, "node_modules"));
      const local = path.join(root, "node_modules", "sentinel");
      await writeFile(local, "leave me alone");
      const edit = path.join(root, "new-note");
      await expect(
        withUpstreamUpdate(root, async ({ revision, buildFrom, advance }) => {
          expect(revision).toBe(target);
          await buildFrom(async (source) => {
            expect(source).not.toBe(root);
            expect(git(source, "rev-parse", "HEAD")).toBe(target);
            expect(await readFile(path.join(source, "node_modules/feature/revision"), "utf8")).toBe(
              "new dependency",
            );
            expect(
              await readFile(
                path.join(source, "node_modules/platform-binding/package.json"),
                "utf8",
              ),
            ).toContain('"name":"platform-binding"');
            expect(git(root, "rev-parse", "HEAD")).toBe(previous);
            await writeFile(edit, "new local edit");
          });
          await advance();
        }),
      ).rejects.toThrow("uncommitted or untracked");
      expect(await readFile(edit, "utf8")).toBe("new local edit");
      await rm(edit);
      const ignored = path.join(root, "ignored.fixture");
      await writeFile(ignored, "keep my ignored data");
      await expect(withUpstreamUpdate(root, (candidate) => candidate.advance())).rejects.toThrow(
        "Cannot fast-forward safely",
      );
      expect(await readFile(ignored, "utf8")).toBe("keep my ignored data");
      expect(git(root, "rev-parse", "HEAD")).toBe(previous);
      await rm(ignored);
      const launcher = await linkedLauncher(root);
      // A healthy boot is simulated; the real checkout advancement, marker
      // installation/rollback, build and npm operations run in disposable dirs.
      const activateNormally: Parameters<typeof updateLocalBuild>[2] = async (_, publish) => {
        await publish(async () => {});
        return {};
      };
      await updateLocalBuild(launcher, "local", activateNormally);
      const oldBuild = await preferredEntry(launcher);
      const buildCache = path.join(root, ".cache/miru-builds");
      const baseline = (await readdir(buildCache)).sort();
      const noTools = path.join(base, "no-tools");
      const gitOnly = path.join(base, "git-only");
      await mkdir(noTools);
      await mkdir(gitOnly);
      for (const name of ["git", "git-upload-pack"]) {
        const executable = execFileSync("/bin/sh", ["-c", 'command -v "$1"', "miru-test", name], {
          encoding: "utf8",
        }).trimEnd();
        await symlink(executable, path.join(gitOnly, name));
      }
      const availablePath = process.env["PATH"];
      const activateIfCalled = vi.fn(activateNormally);
      try {
        vi.stubEnv("PATH", gitOnly);
        await expect(updateLocalBuild(launcher, "upstream", activateIfCalled)).rejects.toThrow(
          /Cannot run npm from PATH.+running Miru server was not changed/u,
        );
        vi.stubEnv("PATH", noTools);
        await expect(updateLocalBuild(launcher, "upstream", activateIfCalled)).rejects.toThrow(
          /Cannot run Git from PATH.+miru update --local/u,
        );
      } finally {
        vi.stubEnv("PATH", availablePath);
      }
      expect(activateIfCalled).not.toHaveBeenCalled();
      expect((await readdir(buildCache)).sort()).toEqual(baseline);
      expect(await preferredEntry(launcher)).toBe(oldBuild);
      expect(git(root, "rev-parse", "HEAD")).toBe(previous);
      expect(git(root, "for-each-ref", "refs/miru")).toBe("");
      expect(git(root, "worktree", "list", "--porcelain").split("worktree ")).toHaveLength(2);
      await expect(updateLocalBuild(launcher, "upstream", activateNormally)).rejects.toThrow(
        /In your clean main checkout, run git pull --ff-only origin main, npm ci --include=dev --include=optional --ignore-scripts/u,
      );
      expect(git(root, "rev-parse", "HEAD")).toBe(previous);
      expect(await preferredEntry(launcher)).toBe(oldBuild);
      // Simulate rebuilding the stable launcher into the new format.
      await rm(path.join(root, "dist"), { recursive: true });
      await linkedLauncher(root, 2);
      await expect(
        updateLocalBuild(launcher, "upstream", async (_, publish) => {
          await publish(async () => {
            throw new Error("injected runtime publish failure");
          });
          return {};
        }),
      ).rejects.toThrow(/Local main was already fast-forwarded.+retry miru update\.$/u);
      expect(git(root, "rev-parse", "HEAD")).toBe(target);
      expect(await preferredEntry(launcher)).toBe(oldBuild);
      const retry = await updateLocalBuild(launcher, "upstream", activateNormally);
      expect(retry.revision).toBe(target);
      const fresh = await preferredEntry(launcher);
      expect(fresh).not.toBe(oldBuild);
      await updateLocalBuild(launcher, "upstream", activateNormally);
      expect(await preferredEntry(launcher)).toBe(fresh);
      expect(git(root, "rev-parse", "HEAD")).toBe(target);
      expect(git(root, "rev-parse", "origin/main")).toBe(target);
      expect(await readFile(local, "utf8")).toBe("leave me alone");
      expect(git(root, "status", "--porcelain")).toBe("");
      expect(git(root, "for-each-ref", "refs/miru")).toBe("");
      expect(git(root, "worktree", "list", "--porcelain").split("worktree ")).toHaveLength(2);
      expect(registryRequests).toEqual([]);
    } finally {
      if (registry.listening) await new Promise<void>((resolve) => registry.close(() => resolve()));
      vi.unstubAllEnvs();
      await rm(base, { recursive: true, force: true });
    }
  },
);
