import { readLineLocation, type LineLocation } from "../shared/viewer-api.js";

type PublicCommand =
  | { kind: "help" | "server" | "status" | "stop" }
  | { kind: "update"; mode: "upstream" | "local" }
  | { kind: "view"; foreground: boolean; diff: boolean; target?: string; location?: LineLocation };

function drivePrefixLength(target: string) {
  const start = target.startsWith("\\\\?\\") ? 4 : 0;
  return /^[A-Za-z]:/u.test(target.slice(start)) ? start + 2 : 0;
}

export function literalLinePathHint(foreground: boolean, platform = process.platform) {
  if (platform === "win32") return "";
  const command = foreground ? "miru --foreground --" : "miru --";
  return ` ファイル名の一部なら ${command} <path> で開けます。`;
}

function pathAndLocation(
  target: string | undefined,
  literal: boolean,
  platform: NodeJS.Platform,
  foreground: boolean,
) {
  const windows = platform === "win32";
  if (!target) return {};
  const driveEnd = windows ? drivePrefixLength(target) : 0;
  const colon = target.lastIndexOf(":");
  const directoryEnd = Math.max(target.lastIndexOf("/"), windows ? target.lastIndexOf("\\") : -1);
  let location: LineLocation | undefined;
  if (!literal && colon > directoryEnd && colon !== driveEnd - 1) {
    const literalHint = literalLinePathHint(foreground, platform);
    const tail = target.slice(colon + 1);
    const suffix = /^([0-9]+)(?:-([0-9]+))?$/u.exec(tail);
    if (suffix?.[0] === tail) {
      const from = Number(suffix[1]);
      location = readLineLocation({ from, to: suffix[2] === undefined ? from : Number(suffix[2]) });
      target = target.slice(0, colon);
      if (!location || !target)
        throw new Error(
          "行指定にはファイルと1以上の整数を昇順で指定してください。例: src/example.ts:42-48" +
            literalHint,
        );
    } else if (/[0-9]/u.test(tail) && /^[0-9.+\-\s]+$/u.test(tail)) {
      throw new Error(
        "行指定はファイル:42 または ファイル:42-48 の形式で指定してください。" + literalHint,
      );
    }
  }
  // A non-drive colon would be a stream name on Windows, even after --.
  if (windows && target.slice(driveEnd).includes(":"))
    throw new Error("Windowsのファイル名にドライブ名・行指定以外の「:」は使えません。");
  return { target, ...(location ? { location } : {}) };
}

export function isLocalUpdateCommand(argv: readonly string[]): boolean {
  return argv.length === 2 && argv[0] === "update" && argv[1] === "--local";
}

// The launcher handles private daemon startup and forwards raw argv to an active
// build before interpreting public commands. Parsing here has no side effects.
export function parsePublicCommand(
  argv: readonly string[],
  platform = process.platform,
): PublicCommand {
  const [first] = argv;
  if (argv.length === 1) {
    switch (first) {
      case "-h":
      case "--help":
        return { kind: "help" };
      case "server":
      case "status":
      case "stop":
        return { kind: first };
      case "update":
        return { kind: "update", mode: "upstream" };
    }
  }
  if (isLocalUpdateCommand(argv)) return { kind: "update", mode: "local" };

  const foreground = first === "--foreground";
  const args = foreground ? argv.slice(1) : argv;
  const literal = args[0] === "--";
  const paths = literal ? args.slice(1) : args;
  if (paths.length > 1 || (literal && (paths.length !== 1 || paths[0] === "")))
    throw new Error("使い方: miru [path | diff | server | status | stop | update]");
  const diff = !literal && paths[0] === "diff";
  return {
    kind: "view",
    foreground,
    diff,
    ...pathAndLocation(diff ? "." : paths[0], literal, platform, foreground),
  };
}
