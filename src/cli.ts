#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { literalLinePathHint, parsePublicCommand } from "./cli/arguments.js";
import { startServer } from "./server/server.js";
import { missingPath } from "./server/node-errors.js";
import { explicitTargetError } from "./server/workspace.js";
import { openBrowser } from "./server/browser.js";
import { serveDaemon } from "./server/daemon.js";
import { residentHost, residentPort } from "./server/daemon-protocol.js";
import {
  ensureResident,
  openResident,
  replaceResident,
  residentStatus,
  stopResident,
} from "./server/daemon-client.js";
import { preferredEntry, updateLocalBuild } from "./server/local-update.js";

const raw = process.argv.slice(2);
const entry = fileURLToPath(import.meta.url);
const supportsResident = process.platform === "linux" || process.platform === "darwin";
const foregroundStopSignals = ["SIGINT", "SIGTERM"] as const;

function printStatus(
  state: { pid: number; views: number; port?: number; listening?: boolean } | null | undefined,
) {
  const detail = state?.port
    ? `port=${state.port}${state.listening ? "" : " (paused)"}`
    : `views=${state?.views ?? 0} (legacy)`;
  console.log(state ? `Miru server: pid=${state.pid} ${detail}` : "Miru server: stopped");
}

async function show(url: string) {
  const manual = () => {
    console.log(`Miru: ${url}`);
    if (new URL(url).hash)
      console.error("起動リンクは2分間・1回限りです。開けなければ miru を実行し直してください。");
  };
  if (process.env["MIRU_NO_OPEN"] === "1" || process.env["EV_NO_OPEN"] === "1") {
    manual();
    return;
  }
  try {
    const handoff = await openBrowser(url);
    const { hostname, port, hash } = new URL(url);
    if (!hash) console.log(`Miru: http://${hostname}:${port}/`);
    else if (handoff === "pending")
      console.log(
        `Miru: ブラウザー起動を依頼しました (${residentHost}:${port})。開かない場合は MIRU_NO_OPEN=1 で同じコマンドを実行してください。`,
      );
    else console.log(`Miru: ブラウザーで開きました (${residentHost}:${port})。`);
  } catch {
    manual();
    console.error("ブラウザーを起動できませんでした。上のローカル URL を開いてください。");
  }
}

async function inspectLaunchPath(requested: string) {
  // On POSIX a trailing slash or dot requires a directory. Parent components
  // follow the preceding directory (or symlink) before stepping back.
  const needsNativeResolution =
    process.platform !== "win32" &&
    (requested.endsWith("/") ||
      requested.endsWith("/.") ||
      /(?:^|\/)\.\.(?:\/|$)/u.test(requested));
  const absoluteTarget = needsNativeResolution
    ? await realpath(requested)
    : path.resolve(requested);
  return { absoluteTarget, info: await stat(absoluteTarget) };
}

async function main() {
  if (raw[0] === "--internal-server") {
    const [, socketPath, mode, pidText] = raw;
    const parentPid =
      raw.length === 4 &&
      mode === "--prepare" &&
      pidText !== undefined &&
      /^[1-9][0-9]*$/u.test(pidText)
        ? Number(pidText)
        : undefined;
    if (!supportsResident || !socketPath || (raw.length !== 2 && !Number.isSafeInteger(parentPid)))
      throw new Error("Invalid Miru server startup.");
    await serveDaemon(socketPath, entry, parentPid);
    return;
  }

  // npm link stays on the stable checkout launcher. A successful update also
  // makes new CLI behavior available, without changing the link or live dist.
  const activeEntry = await preferredEntry(
    entry,
    raw.length === 2 && raw[0] === "update" && raw[1] === "--local",
  );
  if (activeEntry !== entry) {
    const activeCli = spawn(process.execPath, [activeEntry, ...raw], { stdio: "inherit" });
    // A caller may signal only the linked launcher, not the foreground
    // HTTP server that it started in the active build.
    const forwardTermination = supportsResident && raw[0] === "--foreground";
    const terminate = () => {
      if (!activeCli.killed) activeCli.kill("SIGTERM");
    };
    if (forwardTermination) {
      for (const signal of foregroundStopSignals) process.on(signal, terminate);
    }
    try {
      const exit: unknown[] = await once(activeCli, "exit");
      const [code] = exit;
      process.exitCode = typeof code === "number" ? code : 1;
    } finally {
      if (forwardTermination) {
        for (const signal of foregroundStopSignals) process.off(signal, terminate);
      }
    }
    return;
  }

  const command = parsePublicCommand(raw);
  if (command.kind === "help") {
    console.log(`Miru (browser viewer)

  miru [path]           Open HOME, a directory, or a file
  miru diff             Open the current folder in diff mode
  miru -- <path>        Open a literal name such as update
  miru src/example.ts:42            Open a text file at its 1-based line
  miru src/example.ts:42-48         Open and select an inclusive line range
  miru server           Start or reuse the local background server
  miru status           Show whether the server is running
  miru stop             Stop the fixed-port background server
  miru update           Fetch official main, build and update the linked checkout/server
  miru update --local   Build current local edits without fetching or installing
  miru --foreground [path | diff]   Run this view until Ctrl+C

Resident server and self-update: WSL/Linux/macOS. Native Windows uses foreground mode.`);
    return;
  }

  if (command.kind !== "view") {
    if (!supportsResident) {
      if (process.platform === "win32" && command.kind === "update")
        throw new Error(
          "Windowsでは miru update を使えません。チェックアウトを更新してから npm run build を実行して再起動するか、新しい配布版をインストールしてください。",
        );
      throw new Error(
        "常駐サーバーはWSL/Linux/macOSで利用できます。Windowsでは前面起動（miru --foreground <path>）を使ってください。",
      );
    }
    switch (command.kind) {
      case "server":
        printStatus(await ensureResident(entry));
        return;
      case "status":
        printStatus(await residentStatus());
        return;
      case "stop":
        await stopResident();
        printStatus(null);
        return;
      case "update": {
        // Reject malformed settings before creating the update cache or running Git/npm.
        // The server compares the configured port again at the actual handoff.
        residentPort();
        const result = await updateLocalBuild(entry, command.mode, replaceResident);
        if (result.warning) console.error(`Miru: ${result.warning}`);
        const revision = result.revision ? ` (main ${result.revision.slice(0, 12)})` : "";
        if (result.unchanged) {
          console.log(`Miru: すでに最新版です${revision}。開いているタブはそのまま使えます。`);
          return;
        }
        const tabs = result.migrated
          ? "旧方式のタブだけ一度 miru <path> で開き直してください。"
          : result.freshStart
            ? "miru <path> で新しいタブを開いてください。"
            : "同じ URL のタブを再読み込みできます。";
        console.log(`Miru: 更新しました${revision}。${tabs}`);
        return;
      }
    }
  }

  const { target, diff, foreground, location } = command;
  const requested = target ?? homedir();
  const launchPath = requested
    ? await inspectLaunchPath(requested).catch((error: unknown) => {
        const pathError = target === undefined ? undefined : explicitTargetError(error);
        if (pathError) {
          const hint = location && missingPath(error) ? literalLinePathHint(foreground) : "";
          throw hint ? new Error(pathError.message + hint) : pathError;
        }
        return undefined;
      })
    : undefined;
  if (target === undefined && !launchPath?.info.isDirectory())
    throw new Error(
      "ホームフォルダを開けません。閲覧するパスを指定するか、ホームフォルダの設定を確認してください。",
    );
  if (!launchPath) throw new Error("指定されたファイル・フォルダを開けません。");
  const { info, absoluteTarget } = launchPath;
  if (location && !info.isFile())
    throw new Error("行を指定する場合はテキストファイルを1つ指定してください。");
  if (!info.isFile() && !info.isDirectory())
    throw new Error("通常のファイル・フォルダだけを開けます。");
  const options = { diff, target: absoluteTarget, ...(location && { location }) };
  if (supportsResident && !foreground) {
    const view = await openResident(entry, options);
    await show(view.url);
    return;
  }

  const server = await startServer(options);
  let stopping = false;
  const shutdown = () => {
    // Terminal Ctrl+C and a linked launcher's forwarded stop can both arrive.
    if (stopping) return;
    stopping = true;
    void server.close({ writeGraceMs: 1500 }).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(
          `Miru: ${error instanceof Error ? error.message : "正常に終了できませんでした。"}`,
        );
        process.exit(1);
      },
    );
  };
  for (const signal of foregroundStopSignals) process.on(signal, shutdown);
  await show(server.url);
  console.log("Ctrl+Cで終了します。");
}

try {
  await main();
} catch (error) {
  console.error(`Miru: ${error instanceof Error ? error.message : "起動できませんでした。"}`);
  process.exitCode = 1;
}
