import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { preferredEntry, updateLocalBuild } from "../src/server/local-update";
import { fixturePackage, linkedLauncher, writeUpdateSources } from "./fixtures/update-source";

const preload = '<link rel="modulepreload" href="/assets/view.js">';
const script = '<script type="module" src="/assets/view.js"></script>';

it.each([
  [1, "preload", preload],
  [2, "preload", preload],
  [3, "preload", preload],
  [3, "JSON", '<script type="application/json" src="/assets/view.js"></script>'],
  [3, "comment", `<!-- ${script} -->`],
  [3, "attribute", '<script data-src="/assets/view.js"></script>'],
  [3, "nested template", `<template><template></template>${script}</template>`],
  [3, "unfinished script", '<script type="module" src="/assets/view.js">'],
  [
    3,
    "duplicate type",
    '<script type="application/json" type="module" src="/assets/view.js"></script>',
  ],
  [3, "legacy only", '<script nomodule src="/assets/view.js"></script>'],
] as const)(
  "preserves the active viewer when a format %i build has only %s instead of an entry script",
  async (format, _kind, markup) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-preload-update-")));
    try {
      await writeUpdateSources(root, format);
      const entry = await linkedLauncher(root, format);
      await updateLocalBuild(entry, "local", async (_, publish) => {
        await publish(async () => {});
        return {};
      });
      const active = await preferredEntry(entry);
      expect(active).not.toBe(entry);
      const marker = path.join(root, ".cache/miru-builds/active.json");
      const previous = await readFile(marker, "utf8");
      const builder = path.join(root, "scripts/build.mjs");
      const html = "__EV_SESSION__" + markup;
      await writeFile(
        builder,
        (await readFile(builder, "utf8")) +
          `\nawait writeFile(path.join(root, "web/index.html"), ${JSON.stringify(html)});`,
      );
      const files = (await readdir(path.dirname(marker))).sort();
      let activated = false;
      await expect(
        updateLocalBuild(entry, "local", async () => {
          activated = true;
          return {};
        }),
      ).rejects.toMatchObject({
        cause: { message: "The staged viewer has no JavaScript entry script." },
      });
      expect(activated).toBe(false);
      expect(await readFile(marker, "utf8")).toBe(previous);
      expect(await preferredEntry(entry)).toBe(active);
      expect((await readdir(path.dirname(marker))).sort()).toEqual(files);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("uses the linked launcher when the saved build cannot start the viewer, then repairs it with a local update", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-cached-viewer-")));
  try {
    await writeUpdateSources(root, 3);
    const launcher = await linkedLauncher(root, 3);
    const rebuild = () =>
      updateLocalBuild(launcher, "local", async (_, publish) => {
        await publish(async () => {});
        return {};
      });
    await rebuild();
    const broken = await preferredEntry(launcher);
    expect(broken).not.toBe(launcher);
    await writeFile(path.join(path.dirname(broken), "web/index.html"), "__EV_SESSION__" + preload);
    expect(await preferredEntry(launcher)).toBe(launcher);
    expect(await preferredEntry(launcher, true)).toBe(launcher);
    await rebuild();
    const repaired = await preferredEntry(launcher);
    expect(repaired).not.toBe(launcher);
    expect(repaired).not.toBe(broken);
    expect(await readFile(path.join(path.dirname(repaired), "web/index.html"), "utf8")).toContain(
      '<script src="/assets/view.js"></script>',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses the stable launcher without rewriting a missing, empty or interrupted active-build marker", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-launch-marker-")));
  try {
    await writeUpdateSources(root, 3);
    const launcher = await linkedLauncher(root, 3);
    await updateLocalBuild(launcher, "local", async (_, publish) => {
      await publish(async () => {});
      return {};
    });
    const active = await preferredEntry(launcher);
    expect(active).not.toBe(launcher);

    const builds = path.join(root, ".cache/miru-builds");
    const marker = path.join(builds, "active.json");
    const valid = await readFile(marker);
    await rm(marker);
    expect(await preferredEntry(launcher)).toBe(launcher);
    await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });

    for (const contents of ["", "  \n", '{"build":', '{"build":"build-Unavailable123"}']) {
      await writeFile(marker, contents, { mode: 0o600 });
      expect(await preferredEntry(launcher)).toBe(launcher);
      expect(await readFile(marker, "utf8")).toBe(contents);
    }

    await writeFile(marker, valid);
    if (process.getuid) await chmod(builds, 0o500);
    try {
      expect(await preferredEntry(launcher)).toBe(active);
      expect(await readFile(marker)).toEqual(valid);
    } finally {
      if (process.getuid) await chmod(builds, 0o700);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("points a packed install to the new tarball without starting an update", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-packed-update-test-")));
  try {
    await writeFile(path.join(root, "package.json"), JSON.stringify(fixturePackage));
    const entry = await linkedLauncher(root, 3);
    const activate = async () => {
      throw new Error("A packed install must not activate a build.");
    };
    for (const mode of ["upstream", "local"] as const)
      await expect(updateLocalBuild(entry, mode, activate)).rejects.toThrow(
        "For a packed install, run miru stop, install the new tarball, then open a fresh view.",
      );
    await expect(access(path.join(root, ".cache"))).rejects.toHaveProperty("code", "ENOENT");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("identifies the linked checkout's existing update lock without removing it or touching the active build", async () => {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-update-lock-")));
  const root = path.join(parent, "linked checkout 日本語");
  try {
    await writeUpdateSources(root, 3);
    const entry = await linkedLauncher(root, 3);
    await updateLocalBuild(entry, "local", async (_, publish) => {
      await publish(async () => {});
      return {};
    });
    const builds = path.join(root, ".cache/miru-builds");
    const marker = path.join(builds, "active.json");
    const lock = path.join(builds, "update.lock");
    const active = await preferredEntry(entry);
    expect(active).not.toBe(entry);
    const oldMarker = await readFile(marker);
    await writeFile(lock, "existing update", { mode: 0o600 });
    const oldFiles = (await readdir(builds)).sort();
    for (const mode of ["upstream", "local"] as const) {
      const forbidden = async () => {
        throw new Error("Must not activate a build when another update holds the lock.");
      };
      const update = updateLocalBuild(entry, mode, forbidden);
      await expect(update).rejects.toThrow(lock);
      await expect(update).rejects.toThrow(
        "Confirm that no Miru update is running before removing this lock.",
      );
      expect(await readFile(lock, "utf8")).toBe("existing update");
      expect(await readFile(marker)).toEqual(oldMarker);
      expect(await preferredEntry(entry)).toBe(active);
      expect((await readdir(builds)).sort()).toEqual(oldFiles);
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it("rolls back a failed server publication; preserves backup and both builds if rollback itself fails", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-publish-test-")));
  try {
    await writeUpdateSources(root);
    const entry = await linkedLauncher(root);
    const builds = path.join(root, ".cache/miru-builds");
    const marker = path.join(builds, "active.json");
    const empty = async () => {};
    await updateLocalBuild(entry, "local", async (_, commit) => {
      await commit(empty);
      return {};
    });
    const previous = await readFile(marker, "utf8");
    const previousEntry = await preferredEntry(entry);
    const before = await readdir(builds);
    await expect(
      updateLocalBuild(entry, "local", async (_, commit) => {
        await commit(async () => {
          throw new Error("injected runtime publish failure");
        });
        return {};
      }),
    ).rejects.toThrow(
      /previous server and its tabs were not stopped.+retry miru update --local\.$/u,
    );
    expect(await readFile(marker, "utf8")).toEqual(previous);
    expect(await preferredEntry(entry)).toBe(previousEntry);
    expect((await readdir(builds)).sort()).toEqual(before.sort());

    let candidate: string | undefined;
    await expect(
      updateLocalBuild(entry, "local", async (fresh, commit) => {
        candidate = fresh;
        await commit(async () => {
          // Move the newly-published marker aside and make restoration impossible.
          await rename(marker, marker + ".blocked");
          await mkdir(marker);
          throw new Error("injected runtime publish failure");
        });
        return {};
      }),
    ).rejects.toThrow(/previous launcher marker was retained.+retry miru update --local\.$/u);
    const backup = (await readdir(builds)).find((name) => name.startsWith(".previous-"));
    expect(backup).toBeDefined();
    expect(await readFile(path.join(builds, backup!), "utf8")).toBe(previous);
    await access(previousEntry);
    await access(candidate!);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  [1, 2],
  [1, 3],
  [2, 3],
] as const)("migrates a linked checkout from active format %i to format %i", async (from, to) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-layout-test-")));
  try {
    await writeUpdateSources(root, from);
    const entry = await linkedLauncher(root, from);
    const activate: Parameters<typeof updateLocalBuild>[2] = async (_, publish) => {
      await publish(async () => {});
      return {};
    };
    await updateLocalBuild(entry, "local", activate);
    const legacy = await preferredEntry(entry);
    expect(legacy).not.toBe(entry);
    const marker = path.join(root, ".cache/miru-builds/active.json");
    const previous = await readFile(marker, "utf8");

    await writeUpdateSources(root, to);
    await expect(updateLocalBuild(entry, "local", activate)).rejects.toThrow(
      /^Rebuild the linked launcher before activating this version\. In your current checkout, run npm run build, then node \.\/dist\/cli\.mjs update --local\.$/u,
    );
    expect(await readFile(marker, "utf8")).toBe(previous);
    expect(await preferredEntry(entry, true)).toBe(legacy);

    await rm(path.join(root, "dist"), { recursive: true });
    await linkedLauncher(root, to);
    expect(await preferredEntry(entry)).toBe(legacy);
    expect(await preferredEntry(entry, true)).toBe(entry);
    if (process.platform !== "win32") {
      // With --preserve-symlinks-main Node reports the global npm command path.
      const alias = path.join(root, "miru");
      await symlink(entry, alias);
      expect(await preferredEntry(alias)).toBe(legacy);
      expect(await preferredEntry(alias, true)).toBe(alias);
      expect(await preferredEntry(legacy, true)).toBe(legacy);
    }
    await expect(
      updateLocalBuild(entry, "local", async (_, publish) => {
        await publish(async () => {
          throw new Error("injected publish failure during migration");
        });
        return {};
      }),
    ).rejects.toThrow(
      /previous server and its tabs were not stopped.+retry miru update --local\.$/u,
    );
    expect(await readFile(marker, "utf8")).toBe(previous);
    expect(await preferredEntry(entry)).toBe(legacy);

    await updateLocalBuild(entry, "local", activate);
    const active = await preferredEntry(entry);
    expect(active).not.toBe(legacy);
    expect(active).not.toBe(entry);
    expect(await preferredEntry(entry, true)).toBe(active);

    await rm(path.join(path.dirname(active), "web/assets/reading-worker-fixture.js"));
    expect(await preferredEntry(entry)).toBe(entry);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects the old Mermaid Tiny asset and manifest role in format 3", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-layout-obsolete-")));
  try {
    await writeUpdateSources(root, 3);
    const entry = await linkedLauncher(root, 3);
    await updateLocalBuild(entry, "local", async (_, publish) => {
      await publish(async () => {});
      return {};
    });
    const active = await preferredEntry(entry);
    expect(active).not.toBe(entry);

    const build = path.dirname(active);
    const manifest = path.join(build, "build-manifest.json");
    const layout = JSON.parse(await readFile(manifest, "utf8"));
    const mermaid = "web/assets/mermaid.tiny.js";
    await writeFile(path.join(build, mermaid), "obsolete fixture");
    await writeFile(
      manifest,
      JSON.stringify({ ...layout, webAssets: [...layout.webAssets, mermaid].sort() }),
    );
    expect(await preferredEntry(entry)).toBe(entry);

    await rm(path.join(build, mermaid));
    await writeFile(
      manifest,
      JSON.stringify({ ...layout, entries: { ...layout.entries, mermaid } }),
    );
    expect(await preferredEntry(entry)).toBe(entry);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps the previous build when a candidate contains two reading workers, but accepts unrelated chunks", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-reading-worker-")));
  try {
    await writeUpdateSources(root, 3);
    const entry = await linkedLauncher(root, 3);
    const activate: Parameters<typeof updateLocalBuild>[2] = async (_, publish) => {
      await publish(async () => {});
      return {};
    };
    await updateLocalBuild(entry, "local", activate);
    const previous = await preferredEntry(entry);
    expect(previous).not.toBe(entry);
    const marker = path.join(root, ".cache/miru-builds/active.json");
    const pointer = await readFile(marker, "utf8");

    await writeUpdateSources(root, 3, "reading-worker-previous.js");
    await expect(updateLocalBuild(entry, "local", activate)).rejects.toMatchObject({
      cause: { message: "The staged viewer contains multiple reading workers." },
    });
    expect(await readFile(marker, "utf8")).toBe(pointer);
    expect(await preferredEntry(entry)).toBe(previous);

    await writeUpdateSources(root, 3, "other-worker-chunk.js");
    await updateLocalBuild(entry, "local", activate);
    const current = await preferredEntry(entry);
    expect(current).not.toBe(previous);
    await access(path.join(path.dirname(current), "web/assets/other-worker-chunk.js"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects inconsistent folder spelling in a current build without replacing the last usable generation", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-casing-update-")));
  try {
    const entry = await linkedLauncher(root, 3);
    const activate: Parameters<typeof updateLocalBuild>[2] = async (_, publish) => {
      await publish(async () => {});
      return {};
    };
    const stage = async (second: string) => {
      await writeUpdateSources(root, 3, "Charts/day.js", second);
      return updateLocalBuild(entry, "local", activate);
    };
    await stage("Charts/week.js");
    const previous = await preferredEntry(entry);
    expect(previous).not.toBe(entry);
    await expect(stage("charts/week.js")).rejects.toMatchObject({
      cause: { message: expect.stringContaining("collide on case-insensitive filesystems") },
    });
    expect(await preferredEntry(entry)).toBe(previous);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("requires a strictly ordered, duplicate-free asset list before activating the staged viewer", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-assets-order-")));
  try {
    await writeUpdateSources(root, 3);
    const entry = await linkedLauncher(root, 3);
    await updateLocalBuild(entry, "local", async (_, publish) => {
      await publish(async () => {});
      return {};
    });
    const active = await preferredEntry(entry);
    expect(active).not.toBe(entry);
    const manifest = path.join(path.dirname(active), "build-manifest.json");
    const original = await readFile(manifest, "utf8");
    const layout: { webAssets: string[] } = JSON.parse(original);
    for (const webAssets of [
      layout.webAssets.toReversed(),
      [...layout.webAssets, ...layout.webAssets].sort(),
    ]) {
      await writeFile(manifest, JSON.stringify({ ...layout, webAssets }));
      expect(await preferredEntry(entry)).toBe(entry);
    }
    await writeFile(manifest, original);
    expect(await preferredEntry(entry)).toBe(active);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses malformed build records without replacing a valid active launcher", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "miru-update-record-")));
  try {
    await writeUpdateSources(root, 3);
    const entry = await linkedLauncher(root, 3);
    await updateLocalBuild(entry, "local", async (_, publish) => {
      await publish(async () => {});
      return {};
    });
    const active = await preferredEntry(entry);
    expect(active).not.toBe(entry);
    const builds = path.join(root, ".cache/miru-builds");
    const files = (await readdir(builds)).sort();
    const marker = path.join(builds, "active.json");
    const previous = await readFile(marker, "utf8");
    const builder = path.join(root, "scripts/build.mjs");
    const script = await readFile(builder, "utf8");
    for (const invalid of [null, [], { format: 3, entries: null, webAssets: [] }]) {
      await writeFile(
        builder,
        script +
          '\nawait writeFile(path.join(root,"build-manifest.json"),' +
          JSON.stringify(JSON.stringify(invalid)) +
          ");",
      );
      await expect(
        updateLocalBuild(entry, "local", async () => {
          throw new Error("An invalid candidate reached activation");
        }),
      ).rejects.toMatchObject({
        message:
          "The local Miru build failed or is incomplete; the existing background server was not changed.",
        cause: { message: "The staged viewer has an invalid build manifest." },
      });
      expect(await readFile(marker, "utf8")).toBe(previous);
      expect(await preferredEntry(entry)).toBe(active);
      expect((await readdir(builds)).sort()).toEqual(files);
    }
    await writeFile(marker, "null");
    expect(await preferredEntry(entry)).toBe(entry);
    await writeFile(marker, previous);
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ ...fixturePackage, bin: [] }),
    );
    expect(await preferredEntry(entry)).toBe(entry);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
