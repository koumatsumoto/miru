import { diffLines, type DiffPart } from "@koumatsumoto/miru-diff";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { readDiff } from "../src/server/git/compare";
import { getStatus } from "../src/server/git/worktree";
import { checkoutEnvironment } from "../src/server/git-environment";
import { renderDiff } from "../src/web/diff";
import { compareLines } from "../src/web/reading/worker-client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Git diff sources", () => {
  it.each([
    {
      name: "a content change",
      working: "worktree",
      status: "M",
      changed: ["-staged", "+worktree"],
    },
    { name: "no content change", working: "staged", status: " ", changed: [] },
  ])("compares the stored sides when Git reports $name", async ({ working, status, changed }) => {
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
    const root = await mkdtemp(path.join(os.tmpdir(), "miru-contract-eol-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], {
          encoding: "utf8",
          env: { ...checkoutEnvironment(), GIT_CONFIG_COUNT: "0" },
        });
      git("init", "-q");
      const file = path.join(root, "price.txt");
      const lines = (word: string, eol = "\r\n") => ["begin", word, "end", ""].join(eol);
      await writeFile(path.join(root, ".gitattributes"), "*.txt text eol=crlf\n");
      await writeFile(file, lines("head"));
      git("add", ".gitattributes", "price.txt");
      git(
        "-c",
        "user.name=MIRU tester",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "base",
      );
      await writeFile(file, lines("staged"));
      git("add", "price.txt");
      await writeFile(file, lines(working));
      const index = path.join(root, ".git", "index");
      const indexBefore = await readFile(index);
      const changes = await getStatus(root, root);
      expect(changes).toEqual([{ path: file, indexStatus: "M", worktreeStatus: status }]);

      expect(await readDiff(root, file, "staged", changes)).toEqual({
        before: lines("head", "\n"),
        after: lines("staged", "\n"),
        binary: false,
      });
      const raw = await readDiff(root, file, "unstaged", changes);
      expect(raw).toEqual({
        before: lines("staged", "\n"),
        after: lines(working),
        binary: false,
      });
      expect(diffLines(raw.before, raw.after)).toEqual([
        { removed: true, value: raw.before },
        { added: true, value: raw.after },
      ]);
      expect(await readFile(index)).toEqual(indexBefore);
      expect(await readFile(file, "utf8")).toBe(lines(working));
      const unified = git(
        "--no-optional-locks",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "-U0",
        "--",
        "price.txt",
      );
      expect(unified.split("\n").filter((row) => /^[+-](?![+-])/u.test(row))).toEqual(changed);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("diff worker requests", () => {
  function installWorkers() {
    const workers: FixtureWorker[] = [];
    class FixtureWorker {
      id = 0;
      onmessage:
        | ((event: { data: { id: number; op: string; parts?: DiffPart[] } }) => void)
        | null = null;
      onerror: ((event: { preventDefault: () => void }) => void) | null = null;
      onmessageerror = null;
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
      postMessage(input: { id: number }) {
        this.id = input.id;
      }
    }
    vi.stubGlobal("Worker", FixtureWorker);
    return workers;
  }

  it("separates cancellation, a computation limit, and worker failure", async () => {
    const workers = installWorkers();
    const old = compareLines("old", "selection");
    const next = compareLines("new", "selection");
    expect(await old).toEqual({ status: "unavailable" });
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[0].onmessage).toBeNull();
    workers[1].onmessage!({ data: { id: workers[1].id, op: "diff" } });
    expect(await next).toEqual({ status: "limit" });

    const failed = compareLines("worker", "error");
    const preventDefault = vi.fn();
    workers[1].onerror!({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(await failed).toEqual({ status: "unavailable" });
    expect(workers[1].terminate).toHaveBeenCalledOnce();
  });
  it("rejects mismatched replies and replaces a silent worker without losing the next request", async () => {
    vi.useFakeTimers();
    try {
      const workers = installWorkers();
      for (const mismatch of ["id", "operation"]) {
        const result = compareLines("left", "right");
        const worker = workers.at(-1)!;
        worker.onmessage!({
          data: {
            id: worker.id + Number(mismatch === "id"),
            op: mismatch === "operation" ? "parse" : "diff",
            parts: [],
          },
        });
        expect(await result).toEqual({ status: "unavailable" });
        expect(worker.terminate).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
      }

      const unanswered = compareLines("silent", "worker");
      const silent = workers.at(-1)!;
      vi.advanceTimersByTime(3_999);
      expect(silent.terminate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(await unanswered).toEqual({ status: "unavailable" });
      expect(silent.onmessage).toBeNull();
      expect(silent.terminate).toHaveBeenCalledOnce();

      const recovered = compareLines("new", "selection");
      const fresh = workers.at(-1)!;
      expect(fresh).not.toBe(silent);
      fresh.onmessage!({ data: { id: fresh.id, op: "diff", parts: [{ value: "current" }] } });
      expect(await recovered).toEqual({ status: "ok", parts: [{ value: "current" }] });
      expect(vi.getTimerCount()).toBe(0);

      const reused = compareLines("reuse", "after success");
      expect(workers.at(-1)).toBe(fresh);
      fresh.onerror!({ preventDefault() {} });
      expect(await reused).toEqual({ status: "unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("two-pane line diff", () => {
  class ElementFixture {
    className = "";
    textContent = "";
    children: ElementFixture[] = [];
    append(...nodes: ElementFixture[]) {
      this.children.push(...nodes);
    }
    setAttribute() {}
  }

  async function view(before: string, after: string) {
    vi.stubGlobal("document", { createElement: () => new ElementFixture() });
    const render = await renderDiff(before, after, async (left, right) => {
      const parts = diffLines(left, right);
      return parts ? { status: "ok", parts } : { status: "limit" };
    });
    const { children } = render as unknown as ElementFixture;
    return children.map(({ children: [heading, ...rows] }) => ({
      heading: heading.textContent,
      rows: rows.map(({ className, children: [gutter, text] }) => [
        className.slice("diff-line ".length),
        gutter.textContent,
        text.textContent,
      ]),
    }));
  }
  it("numbers unequal replacement runs per side, not their visual gaps", async () => {
    const [left, right] = await view("a\nrow A\nrow B\nlast\n", "a\nrow X\nlast\n");
    expect(left.rows).toEqual([
      ["", "1", "a"],
      ["removed", "2\n3", "row A\nrow B"],
      ["gap", "", " "],
      ["", "4", "last"],
    ]);
    expect(right.rows).toEqual([
      ["", "1", "a"],
      ["gap", "", " \n "],
      ["added", "2", "row X"],
      ["", "3", "last"],
    ]);
  });
  it("leaves interior CRLF changes visible without confusing them with EOF", async () => {
    const [left, right] = await view("start\nvalue\r\nend\n", "start\nvalue\nend\n");
    expect([left.heading, right.heading]).toEqual(["変更前", "変更後"]);
    expect(left.rows[1]).toEqual(["removed", "2", "value"]);
    expect(right.rows[2]).toEqual(["added", "2", "value"]);
  });

  it("names both final line endings above the panes when they differ", async () => {
    const [lf, crlf] = await view("終\n", "終\r\n");
    expect([lf.heading, crlf.heading]).toEqual([
      "変更前（末尾改行: LF）",
      "変更後（末尾改行: CRLF）",
    ]);
  });
  it("reports a missing final newline only on the existing side of a one-sided diff", async () => {
    const source = "資料🐈";
    for (const [before, after, headings] of [
      ["", source, ["変更前", "変更後（末尾改行: なし）"]],
      [source, "", ["変更前（末尾改行: なし）", "変更後"]],
      ["", source + "\n", ["変更前", "変更後"]],
      [source + "\r\n", "", ["変更前", "変更後"]],
      ["", "", ["変更前", "変更後"]],
    ] as const)
      expect((await view(before, after)).map(({ heading }) => heading)).toEqual(headings);
  });
});
