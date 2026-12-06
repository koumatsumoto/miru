// Real CLI and browser, disposable workspace and settings. Never target a personal checkout or HOME.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));

export async function assertEventually(assertion, { timeout = 5000 } = {}) {
  const end = performance.now() + timeout;
  for (;;) {
    try {
      return await assertion();
    } catch (error) {
      if (performance.now() >= end) throw error;
      await delay(40);
    }
  }
}

function fixtureEnvironment(home, runtime) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Miru Test",
    GIT_AUTHOR_EMAIL: "miru@example.invalid",
    GIT_COMMITTER_NAME: "Miru Test",
    GIT_COMMITTER_EMAIL: "miru@example.invalid",
    MIRU_NO_OPEN: "1",
    MIRU_RUNTIME_DIR: runtime,
  };
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) =>
    probe.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((e) => (e ? reject(e) : resolve())));
  return String(port);
}

// A launch is ready only after a complete origin line. Drain both streams without retaining raw
// diagnostics, which can contain paths or capabilities. Never leave a child running after failure.
export async function startForeground(entry, args, options, { timeout = 10000 } = {}) {
  const child = spawn(process.execPath, [entry, "--foreground", ...args], {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise((resolve) => {
    child.once("close", resolve);
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 2000);
    try {
      await closed;
    } finally {
      clearTimeout(force);
    }
  };
  child.stderr.resume();
  let buffer = "";
  try {
    const url = await new Promise((resolve, reject) => {
      const ended = () => fail("exited before readiness");
      const timer = setTimeout(() => fail("startup timed out"), timeout);
      function finish() {
        clearTimeout(timer);
        child.off("error", ended).off("close", ended);
        child.stdout.off("data", line);
      }
      function fail(reason) {
        finish();
        reject(new Error("Miru foreground: " + reason));
      }
      function line(chunk) {
        const eol = chunk.indexOf(10);
        const length = eol < 0 ? chunk.length : eol;
        if (buffer.length + length > 512) return fail("invalid startup announcement");
        buffer += chunk.subarray(0, length).toString("latin1");
        if (eol < 0) return;
        const m = /^Miru: (http:\/\/localhost:([0-9]{1,5}))\/?\r?$/u.exec(buffer);
        if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535)
          return fail("invalid startup announcement");
        finish();
        resolve(m[1]);
      }
      child.once("error", ended).once("close", ended);
      child.stdout.on("data", line);
    });
    child.stdout.resume();
    return { url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// prepare runs before either browser or CLI; startCli lets a test open a copied reference unchanged.
export async function withViewer(
  {
    browser: runnerBrowser,
    prepare,
    target,
    mode = "foreground",
    viewport = { width: 1440, height: 1000 },
  },
  run,
) {
  const directory = await realpath(
    await mkdtemp(path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "miru-ui-")),
  );
  const home = path.join(directory, "home"),
    root = path.join(home, "workspace");
  const env = fixtureEnvironment(home, path.join(directory, "run"));
  const opts = { cwd: root, env, timeout: 10000, maxBuffer: 2 * 1024 * 1024, windowsHide: true };
  const git = (...args) => exec("git", args, opts).then((r) => r.stdout);
  const children = [];
  let ownedBrowser;
  let context;
  let resident = false;
  try {
    await mkdir(root, { recursive: true });
    await prepare?.({ root, home, git });
    if (mode === "resident") env.MIRU_PORT = await freePort();
    else assert.equal(mode, "foreground");
    const startCli = async (...args) => {
      if (mode === "foreground") {
        const child = await startForeground(cli, args, opts);
        children.push(child);
        return child.url;
      }
      resident = true;
      const { stdout } = await exec(process.execPath, [cli, ...args], opts);
      const match = /^Miru: (http:\/\/127\.0\.0\.1:\d+\/#grant=[a-f0-9]{64})\r?$/mu.exec(stdout);
      if (!match) throw new Error("Miru resident did not announce a local view.");
      return match[1];
    };
    const url = await startCli(target ?? root);
    const browser =
      runnerBrowser ??
      (ownedBrowser = await chromium.launch({
        executablePath:
          process.env.GITHUB_ACTIONS === "true" ? undefined : process.env.CHROMIUM_PATH,
      }));
    context = await browser.newContext({ viewport, colorScheme: "light" });
    context.setDefaultTimeout(6000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(url).origin,
    });
    const errors = [],
      external = new Set();
    context.on("page", (p) => p.on("pageerror", (e) => errors.push(e)));
    await context.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (
        ["http:", "https:"].includes(u.protocol) &&
        !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
      ) {
        external.add(u.origin);
        await route.abort();
        return;
      }
      await route.fallback();
    });
    const page = await context.newPage();
    await page.goto(url);
    try {
      const result = await run({ root, home, git, browser, context, page, url, startCli });
      // Deliver already scheduled page errors before declaring a successful scenario.
      await page.waitForTimeout(250);
      assert.deepEqual([...external], [], "Viewer requested an external origin");
      if (errors.length) throw new AggregateError(errors, "Uncaught browser errors");
      return result;
    } catch (error) {
      // Never capture an unrelated workspace, private session link, trace or DOM dump.
      const origin = new URL(url).origin;
      if (!page.isClosed() && page.url() === origin + "/") {
        try {
          const shown = await page.locator("#folder-name").getAttribute("title", { timeout: 500 });
          if (shown && path.isAbsolute(shown)) {
            const relative = path.relative(home, await realpath(shown));
            if (
              !path.isAbsolute(relative) &&
              relative !== ".." &&
              !relative.startsWith(".." + path.sep)
            ) {
              const cache = fileURLToPath(new URL("../../.cache/", import.meta.url));
              await mkdir(cache, { recursive: true });
              await page.screenshot({
                path: path.join(cache, "miru-browser-failure.png"),
                timeout: 2000,
                animations: "disabled",
              });
            }
          }
        } catch {
          /* Diagnostic failure must not replace the test failure. */
        }
      }
      throw error;
    }
  } finally {
    try {
      try {
        await context?.close();
      } finally {
        await ownedBrowser?.close();
      }
    } finally {
      try {
        await Promise.all(children.map((child) => child.stop()));
        if (resident) await exec(process.execPath, [cli, "stop"], opts);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
}
