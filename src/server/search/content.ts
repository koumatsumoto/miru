import { EventEmitter, once } from "node:events";
import { directoryName, openDirectory } from "../directory-names.js";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToIo } from "node:timers/promises";
import { dependencyFolderKind } from "../../shared/dependency-folders.js";
import { sourceLineBreaks } from "../../shared/source-line-breaks.js";
import { hasTwoSearchCharacters, type ContentSearch } from "../../shared/viewer-api.js";
import { excludedContentDirectory, excludedContentName } from "./content-scope.js";
import {
  FileReadLimitExceeded,
  isBinaryMediaPath,
  isTextContent,
  readRegular,
} from "../file/read.js";
import { GitDiscoveryUnavailable } from "../git/read-command.js";
import { missingPathComponent } from "../node-errors.js";
import { searchWorktreePaths } from "./git-inventory.js";
import { foldSearchText } from "../../shared/search-case.js";
import { inside, UserError, type Workspace } from "../workspace.js";

const contentSearchTimeoutMs = 2_000;
const fileLimit = 512 * 1024;
const totalLimit = 64 * 1024 * 1024;
const resultLimit = 150;
const entryLimit = 10_000;
const workers = 4;
const snippetLimit = 160;
const linesPerTurn = 4096;
const gitEntriesPerTurn = 1024;

async function* regularCandidates(
  root: string,
  signal: AbortSignal,
  visit: () => boolean,
  incomplete: (rootInventoryError?: unknown) => void,
) {
  const pending = [root];
  for (const [i, dir] of pending.entries()) {
    // Read candidates from the preceding folder before any I/O under the next
    // one can spend the deadline, whether that next folder uses Git or not.
    if (i !== 0 && !signal.aborted) yield null;
    if (signal.aborted) return;
    try {
      if (path.relative(dir, await realpath(dir)) !== "") continue;
      let repository: Awaited<ReturnType<typeof searchWorktreePaths>> = null;
      try {
        // A failed Git inventory skips this subtree; it never permits a plain scan.
        const metadata =
          i === 0 ||
          (await lstat(path.join(dir, ".git")).catch((error: unknown) => {
            if (!missingPathComponent(error)) throw error;
            return null;
          }));
        if (metadata) repository = await searchWorktreePaths(dir, signal);
      } catch (error) {
        incomplete(i === 0 ? error : undefined);
        continue;
      }
      if (repository) {
        if (repository.incomplete) incomplete();
        // Git lists sibling files together. Only reuse the last parent's exclusion, not a file's.
        let lastParent = dir;
        let skipParent = false;
        let entries = 0;
        for (const name of repository.paths) {
          if (++entries % gitEntriesPerTurn === 0) {
            // Thousands of tracked exclusions may pass without a single file read.
            // Drain eligible siblings before giving cancellation and deadlines a turn.
            yield null;
            await yieldToIo();
          }
          if (!visit()) return;
          const target = path.resolve(dir, name);
          if (target === dir || !inside(dir, target) || excludedContentName(path.basename(target)))
            continue;
          const parent = path.dirname(target);
          if (parent !== lastParent) {
            lastParent = parent;
            skipParent = excludedContentDirectory(dir, parent);
          }
          if (!skipParent) yield target;
        }
        continue;
      }
      for await (const entry of await openDirectory(dir)) {
        if (!visit()) return;
        const folder = entry.isDirectory();
        if (!folder && !entry.isFile()) continue;
        const name = directoryName(entry.name);
        if (excludedContentName(name ?? String(entry.name))) continue;
        if (name === null) {
          // An undecodable name can affect completeness but must not be opened as U+FFFD.
          incomplete();
          continue;
        }
        const target = path.join(dir, name);
        if (folder) {
          if (!dependencyFolderKind(target)) pending.push(target);
        } else yield target;
      }
    } catch (error) {
      if (i === 0 || !missingPathComponent(error)) incomplete();
    }
  }
}

function originalMatchRange(line: string, start: number, end: number): [number, number] {
  let from = 0;
  let original = 0;
  let lowered = 0;
  for (const char of line) {
    lowered += char.toLowerCase().length;
    original += char.length;
    // Include the whole source character if either edge is inside its expanded form.
    if (lowered <= start) from = original;
    if (lowered >= end) break;
  }
  return [from, original];
}

let graphemeSegmenter: Intl.Segmenter | undefined;

function copySnippet(text: string) {
  // An excerpt outlives this file's scan. Detach its code units so a tiny result
  // cannot retain the entire decoded file through a substring.
  return Buffer.from(text, "utf16le").toString("utf16le");
}

function excerpt(line: string, lowered: string, foldedStart: number, foldedEnd: number) {
  if (line.length <= snippetLimit) return copySnippet(line);
  const [from, to]: [number, number] =
    lowered.length === line.length
      ? [foldedStart, foldedEnd]
      : originalMatchRange(line, foldedStart, foldedEnd);
  let segments: Intl.Segments | undefined;
  function boundary(index: number, direction: "before" | "after"): number {
    if (index <= 0 || index >= line.length) return Math.min(line.length, Math.max(0, index));
    // Lines do not contain CR or LF. Adjacent ASCII units cannot combine.
    if (line.charCodeAt(index - 1) <= 0x7f && line.charCodeAt(index) <= 0x7f) return index;
    // Look up only the boundaries we need in this bounded-size file, without
    // collecting the line's graphemes into an array.
    graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    segments ??= graphemeSegmenter.segment(line);
    const cluster = segments.containing(index);
    if (!cluster || cluster.index === index) return index;
    return direction === "after" ? cluster.index + cluster.segment.length : cluster.index;
  }

  const matchStart = boundary(from, "before");
  const matchEnd = boundary(to, "after");
  let start = Math.max(0, matchStart - 36);
  if (matchEnd - matchStart <= snippetLimit) start = Math.max(start, matchEnd - snippetLimit);
  start = boundary(start, "after");
  const end = boundary(start + snippetLimit, "before");
  // A single cluster can exceed the entire allowance. Do not display a piece of it.
  if (start === end) return "…";
  return (start ? "…" : "") + copySnippet(line.slice(start, end)) + (end < line.length ? "…" : "");
}

async function* matchingLines(source: string, needle: string, signal: AbortSignal) {
  const breaks = sourceLineBreaks();
  const firstBreak = breaks.exec(source);
  // A search term cannot contain a line break. Skip line-by-line work for a
  // bounded file with no match. A single line needs no preliminary fold.
  if (firstBreak && breaks.lastIndex < source.length && !foldSearchText(source).includes(needle))
    return;
  for (let offset = 0, n = 1; offset < source.length; n++) {
    if (n % linesPerTurn === 0) {
      // A small file can still contain hundreds of thousands of nonmatching lines.
      // Give the HTTP disconnect and the search deadline a turn even without any hits.
      await yieldToIo();
      if (signal.aborted) return;
    }
    const ending = n === 1 ? firstBreak : breaks.exec(source);
    const line = source.slice(offset, ending?.index ?? source.length);
    const lowered = foldSearchText(line);
    const match = lowered.indexOf(needle);
    if (match >= 0)
      yield { line: n, snippet: excerpt(line, lowered, match, match + needle.length) };
    if (!ending) return;
    offset = breaks.lastIndex;
  }
}

export async function searchContents(
  workspace: Workspace,
  query: unknown,
  clientSignal?: AbortSignal,
): Promise<ContentSearch> {
  if (!workspace.root) throw new UserError("先にフォルダを開いてください。");
  const root = workspace.root;
  if (excludedContentDirectory(path.parse(root).root, root))
    return { results: [], truncated: false, skipped: "excluded-root" };
  const value = typeof query === "string" ? query.trim() : "";
  if (!hasTwoSearchCharacters(value)) return { results: [], truncated: false };
  if (value.length > 256 || /[\r\n\0]/u.test(value))
    throw new UserError("本文の検索語は256文字以内の1行にしてください。");
  const needle = foldSearchText(value);
  const clock = AbortSignal.timeout(contentSearchTimeoutMs);
  const signal = clientSignal ? AbortSignal.any([clock, clientSignal]) : clock;
  const results: ContentSearch["results"] = [];
  let truncated = false;
  let gitUnavailableAtRoot: GitDiscoveryUnavailable | undefined;
  let visited = 0;
  let bytes = 0;
  const seen = new Set<string>();
  const shouldStop = () => signal.aborted || bytes >= totalLimit || results.length >= resultLimit;
  const batchLimit = () =>
    Math.min(workers, Math.max(1, Math.floor((totalLimit - bytes) / fileLimit)));
  // Account for physical reads even if an append or cancellation later discards their result.
  const account = (length: number) => {
    bytes += length;
  };
  async function read(target: string, allowance: number): Promise<Buffer | "budget" | null> {
    if (isBinaryMediaPath(target)) return null;
    const remaining = Math.min(fileLimit, allowance);
    try {
      // Check mode before opening, so a regular search never opens a named pipe
      // or symbolic link; readRegular repeats the scope and identity checks.
      const file = await lstat(target);
      if (signal.aborted || !file.isFile() || file.size > fileLimit) return null;
      if (file.size > remaining) return "budget";
      const body = await readRegular(target, root, remaining, true, signal, {
        allowance,
        onRead: account,
      });
      return body;
    } catch (error) {
      // Oversized sources are outside the search even if they grew after lstat.
      // Exceeding a smaller remaining search allowance still makes it partial.
      if (error instanceof FileReadLimitExceeded && remaining === fileLimit) return null;
      // Git's inventory can contain a path whose file or parent no longer exists.
      if (!missingPathComponent(error)) truncated = true;
      return null;
    }
  }
  try {
    let batch: string[] = [];
    async function consume() {
      // Reserve each member's share before concurrent reads start; a size probe also counts.
      const allowance = Math.floor((totalLimit - bytes) / batch.length);
      const originals = await Promise.all(batch.map((target) => read(target, allowance)));
      for (const [i, target] of batch.entries()) {
        const body = originals[i];
        if (signal.aborted) {
          truncated = true;
          return;
        }
        if (!body) continue;
        if (body === "budget") {
          bytes = totalLimit;
          truncated = true;
          return;
        }
        if (!body.length || !isTextContent(body)) continue;
        // Already excluded or empty members of this batch cannot hide another hit.
        if (results.length >= resultLimit) {
          truncated = true;
          return;
        }
        let file: { id: string; displayPath: string } | undefined;
        for await (const match of matchingLines(body.toString("utf8"), needle, signal)) {
          if (signal.aborted || results.length === resultLimit) {
            truncated = true;
            return;
          }
          file ??= {
            id: workspace.searchId(root, target),
            displayPath: path.relative(root, target).split(path.sep).join("/"),
          };
          results.push({ ...file, ...match });
        }
      }
    }
    const visit = () => {
      if (shouldStop() || ++visited > entryLimit) {
        truncated = true;
        return false;
      }
      return true;
    };
    const incomplete = (rootInventoryError?: unknown) => {
      truncated = true;
      if (rootInventoryError instanceof GitDiscoveryUnavailable)
        gitUnavailableAtRoot = rootInventoryError;
    };
    for await (const target of regularCandidates(root, signal, visit, incomplete)) {
      if (target !== null) {
        if (seen.has(target)) continue;
        seen.add(target);
        batch.push(target);
        if (batch.length < batchLimit()) continue;
      }
      if (batch.length) {
        await consume();
        batch = [];
      }
      if (target === null && shouldStop()) {
        truncated = true;
        break;
      }
    }
    if (batch.length && !shouldStop()) await consume();
    else if (batch.length) truncated = true;
  } catch {
    truncated = true; // A failed inventory is not silently reported as no matches.
  }
  if (gitUnavailableAtRoot && !signal.aborted && !results.length) throw gitUnavailableAtRoot;
  return { results, truncated: truncated || signal.aborted };
}

const busySearch = () => new UserError("別の全文検索が処理中です。少し待って再実行してください。");

async function waitForSearchDrain(running: EventEmitter, signal: AbortSignal | undefined) {
  const deadline = AbortSignal.timeout(contentSearchTimeoutMs);
  const until = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    await once(running, "drained", { signal: until });
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) throw busySearch();
    throw error;
  }
}

/** One active reader and at most one successor per server. */
export function createContentSearch() {
  let accepted: { signal: AbortSignal | undefined } | undefined;
  let reading: EventEmitter | undefined;
  return async function request(workspace: Workspace, query: unknown, signal?: AbortSignal) {
    if (accepted && !accepted.signal?.aborted) throw busySearch();
    const current = { signal };
    accepted = current;
    try {
      // The browser can submit a replacement before an abandoned inventory or read releases
      // its resources. Reserve one cancellable successor, without running two searches.
      if (reading) await waitForSearchDrain(reading, signal);
      signal?.throwIfAborted();
      const running = new EventEmitter();
      reading = running;
      try {
        return await searchContents(workspace, query, signal);
      } finally {
        reading = undefined;
        running.emit("drained");
      }
    } finally {
      if (accepted === current) accepted = undefined;
    }
  };
}
