import { isUtf8 } from "node:buffer";
import { opendir } from "node:fs/promises";

// POSIX names are bytes. Request them before Node can replace an invalid sequence
// with the same U+FFFD used by a real UTF-8 name. Node's types omit this encoding.
export function openDirectory(target: string) {
  return process.platform === "win32"
    ? opendir(target)
    : opendir(target, { encoding: "buffer" as BufferEncoding });
}

export function directoryName(raw: string | Buffer): string | null {
  if (typeof raw === "string") return raw;
  return isUtf8(raw) ? raw.toString("utf8") : null;
}
