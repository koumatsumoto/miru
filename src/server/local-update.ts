import {
  builtHtmlAssetReferences,
  builtViewerHtmlByteLimit,
  assertPortableBuildAssets,
  hasBuiltJavaScriptEntry,
  isReadingWorkerAsset,
  isWebAssetPath,
} from "./web-asset-path.js";
import { isRecord } from "../shared/viewer-api.js";
import { readFilePrefix } from "./bounded-read.js";
import { nodeErrorCode } from "./node-errors.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { checkoutEnvironment } from "./git-environment.js";
import { UpstreamToolError, type UpstreamUpdate, withUpstreamUpdate } from "./upstream-update.js";

const BUILD_ID = /^build-[A-Za-z0-9]{6,32}$/u;
const PACKAGE_NAME = "@koumatsumoto/miru";
const CLI_NAME = "cli.mjs";
const POINTER = "active.json";
const CACHE = ".cache";
const BUILDS = "miru-builds";
const uid = process.getuid?.();

async function ordinaryFile(filename: string, limit = Number.MAX_SAFE_INTEGER) {
  const info = await lstat(filename);
  if (
    !info.isFile() ||
    info.size === 0 ||
    info.size > limit ||
    (await realpath(filename)) !== filename
  )
    throw new Error("A required Miru build file is invalid.");
  return info;
}

async function readSmallFile(
  filename: string,
  limit: number,
  privateFile = false,
): Promise<string> {
  await ordinaryFile(filename, limit);
  const flags =
    constants.O_RDONLY | (uid !== undefined ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0);
  const file = await open(filename, flags);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > limit)
      throw new Error("A Miru build file is invalid.");
    if (privateFile && uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))
      throw new Error("The active Miru build marker is not private.");
    // A bounded read, including if another build replaces/grows the file after lstat.
    const data = await readFilePrefix(file, limit + 1, info.size);
    if (data.length > limit) throw new Error("A Miru build file exceeds its size limit.");
    return data.toString("utf8");
  } finally {
    await file.close();
  }
}

async function requiredDirectory(directory: string) {
  const info = await lstat(directory);
  if (!info.isDirectory() || (await realpath(directory)) !== directory)
    throw new Error("A required Miru directory is invalid.");
  return info;
}

async function sourceRoot(originalEntry: string): Promise<string | undefined> {
  try {
    const entry = await realpath(originalEntry);
    if (path.basename(entry) !== CLI_NAME) return;
    const output = path.dirname(entry);
    const parent = path.dirname(output);
    const cache = path.dirname(parent);
    const root =
      path.basename(output) === "dist"
        ? parent
        : BUILD_ID.test(path.basename(output)) &&
            path.basename(parent) === BUILDS &&
            path.basename(cache) === CACHE
          ? path.dirname(cache)
          : undefined;
    if (!root) return;
    const info = await requiredDirectory(root);
    if (uid !== undefined && (info.uid !== uid || (info.mode & 0o022) !== 0)) return;
    const manifest: unknown = JSON.parse(
      await readSmallFile(path.join(root, "package.json"), 64 * 1024),
    );
    if (!isRecord(manifest)) return;
    const { name, bin } = manifest;
    if (name !== PACKAGE_NAME || !isRecord(bin) || bin["miru"] !== "dist/cli.mjs") return;
    await Promise.all([
      ordinaryFile(path.join(root, "vite.config.ts")),
      ordinaryFile(path.join(root, "src", "cli.ts")),
      ordinaryFile(path.join(root, "scripts", "build.mjs")),
    ]);
    return root;
  } catch {
    // A packed distribution has no source checkout. Never look at the caller's cwd.
    return;
  }
}

async function stateDirectory(root: string, create: boolean): Promise<string> {
  const cache = path.join(root, CACHE);
  const builds = path.join(cache, BUILDS);
  for (const [directory, mask] of [
    [cache, 0o022],
    [builds, 0o077],
  ] as const) {
    if (create) {
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (nodeErrorCode(error) !== "EEXIST") throw error;
      }
    }
    const info = await requiredDirectory(directory);
    if (uid !== undefined && (info.uid !== uid || (info.mode & mask) !== 0))
      throw new Error("The Miru build cache is not private. Use a user-owned local checkout.");
  }
  return builds;
}

type Build = { entry: string; format: 1 | 2 | 3 };

async function validateBuild(directory: string): Promise<Build> {
  await requiredDirectory(directory);
  const cli = path.join(directory, CLI_NAME);
  const web = path.join(directory, "web");
  const assets = path.join(web, "assets");
  const pdf = path.join(assets, "pdfjs");
  const index = "web/index.html";
  const licenses = "THIRD_PARTY_LICENSES.txt";
  const mermaid = "web/assets/mermaid.tiny.js";
  await Promise.all([requiredDirectory(web), requiredDirectory(assets)]);
  await Promise.all([ordinaryFile(cli), ordinaryFile(path.join(directory, licenses))]);
  const html = await readSmallFile(path.join(directory, index), builtViewerHtmlByteLimit);
  if (html.split("__EV_SESSION__").length !== 2)
    throw new Error("The staged viewer is missing its session marker.");
  if (!hasBuiltJavaScriptEntry(html))
    throw new Error("The staged viewer has no JavaScript entry script.");
  const referenced = [];
  for (const reference of builtHtmlAssetReferences(html)) {
    const file = "web" + reference;
    if (!validAsset(file)) throw new Error("The staged viewer has an invalid asset path.");
    referenced.push(file);
  }
  const metadata = await readSmallFile(
    path.join(directory, "build-manifest.json"),
    1024 * 1024,
  ).catch((error: unknown) => {
    if (nodeErrorCode(error) === "ENOENT") return undefined;
    throw error;
  });
  if (metadata !== undefined) {
    const record: unknown = JSON.parse(metadata);
    const { format, entries, webAssets } = isRecord(record) ? record : {};
    if (
      (format !== 2 && format !== 3) ||
      !isRecord(entries) ||
      entries["cli"] !== CLI_NAME ||
      entries["index"] !== index ||
      entries["licenses"] !== licenses ||
      (format === 2 ? entries["mermaid"] !== mermaid : Object.hasOwn(entries, "mermaid")) ||
      typeof entries["worker"] !== "string" ||
      !isReadingWorkerAsset(entries["worker"]) ||
      !sortedAssets(webAssets)
    ) {
      throw new Error("The staged viewer has an invalid build manifest.");
    }
    if (format === 3) assertPortableBuildAssets(webAssets);
    const listed = new Set<string>(webAssets);
    if (format === 3 && listed.has(mermaid))
      throw new Error("The staged viewer contains the obsolete Mermaid Tiny bundle.");
    const legacy = format === 2 ? [mermaid] : [];
    if (![...legacy, entries["worker"], ...referenced].every((file) => listed.has(file)))
      throw new Error("The staged viewer is missing required manifest entries.");
    if (
      format === 3 &&
      webAssets.some((file) => file !== entries["worker"] && isReadingWorkerAsset(file))
    )
      throw new Error("The staged viewer contains multiple reading workers.");
    // Check lazy chunks as well as entries. Match the actual directory to catch
    // a manifest that accidentally omits a write or was left by another build.
    const actual = await readdir(assets, { recursive: true, withFileTypes: true });
    for (const item of actual) {
      const name = path.join(item.parentPath, item.name);
      if (item.isDirectory()) await requiredDirectory(name);
      else {
        const relative = path.relative(directory, name).split(path.sep).join("/");
        if (!listed.delete(relative)) throw new Error("The staged viewer has an unlisted asset.");
        await ordinaryFile(name);
      }
    }
    if (listed.size) throw new Error("The staged viewer is missing a listed asset.");
    return { entry: cli, format };
  }
  await ordinaryFile(path.join(directory, mermaid));
  await requiredDirectory(pdf);
  await Promise.all(referenced.map((file) => ordinaryFile(path.join(directory, file))));
  const worker = (await readdir(assets, { withFileTypes: true })).find(
    (file) => file.isFile() && /^pdf\.worker[\w.-]*\.mjs$/u.test(file.name),
  );
  if (!worker) throw new Error("The staged viewer is missing its PDF worker.");
  await ordinaryFile(path.join(assets, worker.name));
  await Promise.all(
    ["cmaps", "standard_fonts", "wasm"].map(async (name) => {
      const folder = path.join(pdf, name);
      await requiredDirectory(folder);
      const sample = (await readdir(folder, { withFileTypes: true })).find((file) => file.isFile());
      if (!sample) throw new Error("The staged viewer is missing required PDF assets.");
      await ordinaryFile(path.join(folder, sample.name));
    }),
  );
  return { entry: cli, format: 1 };
}

function sortedAssets(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  let previous: string | undefined;
  for (const file of value) {
    if (!validAsset(file) || (previous !== undefined && file <= previous)) return false;
    previous = file;
  }
  return true;
}

function validAsset(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("web/assets/") &&
    isWebAssetPath(value.slice("web/assets/".length))
  );
}

async function activeBuild(builds: string): Promise<(Build & { revision?: string }) | undefined> {
  try {
    const marker: unknown = JSON.parse(await readSmallFile(path.join(builds, POINTER), 2048, true));
    if (!isRecord(marker)) return;
    const { build: id, revision } = marker;
    if (typeof id !== "string" || !BUILD_ID.test(id)) return;
    const build = await validateBuild(path.join(builds, id));
    return {
      ...build,
      ...(typeof revision === "string" && { revision }),
    };
  } catch {
    // Missing, unsafe, or incomplete generations never redirect the launcher.
    return;
  }
}

export async function preferredEntry(originalEntry: string, localUpdate = false): Promise<string> {
  const root = await sourceRoot(originalEntry);
  if (!root) return originalEntry;
  try {
    const active = await activeBuild(await stateDirectory(root, false));
    const stableDirectory = path.join(root, "dist");
    // On the one-time migration command, an older active CLI cannot validate a
    // newer artifact. Only a rebuilt, valid stable launcher takes priority.
    if (
      localUpdate &&
      active &&
      (await realpath(originalEntry)) === path.join(stableDirectory, CLI_NAME)
    ) {
      const stable = await validateBuild(stableDirectory).catch(() => undefined);
      if (stable && stable.format > active.format) return originalEntry;
    }
    return active?.entry ?? originalEntry;
  } catch {
    return originalEntry;
  }
}

async function buildInCheckout(root: string, directory: string): Promise<void> {
  const child = spawn(process.execPath, [path.join(root, "scripts", "build.mjs")], {
    cwd: root,
    env: { ...checkoutEnvironment(), MIRU_BUILD_DIR: directory },
    stdio: "inherit",
    windowsHide: true,
  });
  const ended: unknown[] = await once(child, "exit");
  const [status] = ended;
  if (status !== 0) throw new Error("Local build command failed.");
}

async function stageActiveBuild(builds: string, build: string, revision?: string): Promise<string> {
  const temp = path.join(builds, `.active-${randomBytes(12).toString("hex")}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify({ build, revision }) + "\n");
      await file.sync();
    } finally {
      await file.close();
    }
    return temp;
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

type UpdateResult = {
  unchanged?: boolean;
  warning?: string;
  revision?: string;
  migrated?: boolean;
  freshStart?: boolean;
};

class MarkerRecoveryError extends Error {}

async function advanceAndPublish(
  upstream: UpstreamUpdate | undefined,
  publish: () => Promise<void>,
) {
  const advanced = upstream && (await upstream.advance());
  try {
    await publish();
  } catch (error) {
    const prefix = advanced ? "Local main was already fast-forwarded. " : "";
    const retry = ` Check cache/runtime permissions and retry ${upstream ? "miru update" : "miru update --local"}.`;
    if (error instanceof MarkerRecoveryError)
      throw new MarkerRecoveryError(prefix + error.message + retry, { cause: error });
    throw new Error(
      prefix +
        "The new build could not be activated; the previous server and its tabs were not stopped." +
        retry,
      { cause: error },
    );
  }
}

// Publish the launcher first, then atomically advertise the new server. Keep a
// rollback link to the old marker until the second publish succeeds. Nobody
// retires the old server (or its views) on either failure.
async function publishBuild(builds: string, marker: string, publishServer: () => Promise<void>) {
  const active = path.join(builds, POINTER);
  const backup = path.join(builds, `.previous-${randomBytes(12).toString("hex")}.tmp`);
  let backedUp = false;
  try {
    try {
      await link(active, backup);
      backedUp = true;
    } catch (error) {
      if (nodeErrorCode(error) !== "ENOENT") throw error;
    }
    await rename(marker, active);
    try {
      await publishServer();
    } catch (error) {
      try {
        if (backedUp) await rename(backup, active);
        else await unlink(active);
      } catch (restoreError) {
        // Keep both generations and the last copy of the previous marker.
        // An uncertain active pointer must never reference a deleted candidate.
        const recovery = backedUp ? ` The previous launcher marker was retained at ${backup}.` : "";
        backedUp = false;
        throw new MarkerRecoveryError(
          "The previous server and tabs were not stopped, but restoring the launcher marker failed." +
            recovery,
          { cause: restoreError },
        );
      }
      throw error;
    }
  } finally {
    if (backedUp) await unlink(backup).catch(() => {});
  }
}

export async function updateLocalBuild(
  originalEntry: string,
  mode: "upstream" | "local",
  activate: (
    entry: string,
    commit: (publishServer: () => Promise<void>) => Promise<void>,
  ) => Promise<UpdateResult>,
): Promise<UpdateResult> {
  const root = await sourceRoot(originalEntry);
  if (!root)
    throw new Error(
      "miru update needs a Miru source checkout owned by the current user and not writable by group or others. " +
        "For a packed install, run miru stop, install the new tarball, then open a fresh view.",
    );
  const builds = await stateDirectory(root, true);
  const lockPath = path.join(builds, "update.lock");
  const lock = await open(lockPath, "wx", 0o600).catch((error: unknown) => {
    if (nodeErrorCode(error) === "EEXIST")
      throw new Error(
        `A Miru update is running or an interrupted update left this lock: ${lockPath}. ` +
          "Confirm that no Miru update is running before removing this lock.",
      );
    throw error;
  });
  async function apply(upstream?: UpstreamUpdate): Promise<UpdateResult> {
    const revision = upstream?.revision;
    if (upstream) {
      const active = await activeBuild(builds);
      if (active?.revision === upstream.revision) {
        const result = await activate(active.entry, (publishServer) =>
          advanceAndPublish(upstream, publishServer),
        );
        return revision === undefined ? result : { ...result, revision };
      }
      console.log(
        `Miru: building official main ${upstream.revision.slice(0, 12)} in an isolated checkout…`,
      );
    }

    const directory = await mkdtemp(path.join(builds, "build-"));
    let activated = false;
    let marker: string | undefined;
    try {
      let build: Build;
      try {
        if (upstream) await upstream.buildFrom((source) => buildInCheckout(source, directory));
        else await buildInCheckout(root!, directory);
        build = await validateBuild(directory);
      } catch (error) {
        if (error instanceof UpstreamToolError) throw error;
        throw new Error(
          upstream
            ? "The upstream dependency installation/build failed or is incomplete; the checkout and running server were not changed."
            : "The local Miru build failed or is incomplete; the existing background server was not changed.",
          { cause: error },
        );
      }
      if (
        build.format > 1 &&
        ((await validateBuild(path.join(root!, "dist")).catch(() => undefined))?.format ?? 1) <
          build.format
      )
        throw new Error(
          "Rebuild the linked launcher before activating this version. " +
            (upstream
              ? "In your clean main checkout, run git pull --ff-only origin main, npm ci --include=dev --include=optional --ignore-scripts, "
              : "In your current checkout, run ") +
            "npm run build, then node ./dist/cli.mjs update --local.",
        );
      const staged = await stageActiveBuild(builds, path.basename(directory), revision);
      marker = staged;
      const result = await activate(build.entry, (publishServer) =>
        advanceAndPublish(upstream, () => publishBuild(builds, staged, publishServer)),
      );
      activated = true;
      return revision === undefined ? result : { ...result, revision };
    } catch (error) {
      // A failed runtime rollback can wrap the original marker rollback failure.
      for (
        let cause = error, depth = 0;
        cause instanceof Error && depth < 8;
        cause = cause.cause, depth++
      ) {
        if (cause instanceof MarkerRecoveryError) activated = true;
      }
      throw error;
    } finally {
      if (marker) await unlink(marker).catch(() => {});
      if (!activated) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  try {
    return mode === "local" ? await apply() : await withUpstreamUpdate(root, apply);
  } finally {
    await lock.close().catch(() => {});
    await unlink(lockPath).catch(() => {});
  }
}
