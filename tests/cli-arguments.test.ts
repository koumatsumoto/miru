import { expect, it } from "vite-plus/test";
import { parsePublicCommand } from "../src/cli/arguments";
import { locationReference } from "../src/web/reading/source-locations";

it("recognizes commands only as complete invocations", () => {
  for (const kind of ["server", "status", "stop"]) {
    expect(parsePublicCommand([kind])).toEqual({ kind });
  }
  for (const alias of ["-h", "--help"]) {
    expect(parsePublicCommand([alias])).toEqual({ kind: "help" });
  }
  expect(parsePublicCommand(["update"])).toEqual({ kind: "update", mode: "upstream" });
  expect(parsePublicCommand(["update", "--local"])).toEqual({ kind: "update", mode: "local" });
});

it("keeps HOME, relative paths and diff distinct in both view modes", () => {
  for (const foreground of [false, true]) {
    const prefix = foreground ? ["--foreground"] : [];
    for (const [args, target, diff] of [
      [[], undefined, false],
      [[""], undefined, false],
      [["資料/report #1.md"], "資料/report #1.md", false],
      [["--local"], "--local", false],
      [["diff"], ".", true],
    ] as const) {
      expect(parsePublicCommand([...prefix, ...args])).toStrictEqual({
        kind: "view",
        ...(target !== undefined && { target }),
        diff,
        foreground,
      });
    }
  }
});

it.each(["linux", "win32"] as const)("opens a literal command or flag name on %s", (platform) => {
  for (const target of [
    "diff",
    "update",
    "server",
    "status",
    "stop",
    "--help",
    "--foreground",
    "--",
  ]) {
    for (const foreground of [false, true]) {
      const prefix = foreground ? ["--foreground", "--"] : ["--"];
      expect(parsePublicCommand([...prefix, target], platform)).toEqual({
        kind: "view",
        target,
        diff: false,
        foreground,
      });
    }
  }
  expect(parsePublicCommand(["--foreground", "update"], platform)).toEqual({
    kind: "view",
    target: "update",
    diff: false,
    foreground: true,
  });
});

it("rejects missing literal paths and extra arguments instead of running a partial command", () => {
  for (const args of [
    ["--"],
    ["--foreground", "--"],
    ["a", "b"],
    ["stop", "file"],
    ["--help", "file"],
    ["update", "--other"],
    ["update", "--local", "file"],
    ["--", "update", "--local"],
    ["--foreground", "update", "--local"],
  ]) {
    expect(() => parsePublicCommand(args)).toThrow("使い方: miru");
  }
});

it.each([false, true])(
  "requires a nonempty literal path after -- (foreground: %s)",
  (foreground) => {
    const prefix = foreground ? ["--foreground"] : [];
    expect(() => parsePublicCommand([...prefix, "--", ""])).toThrow("使い方: miru");
    expect(parsePublicCommand([...prefix, "--", " "], "linux")).toMatchObject({ target: " " });
  },
);

it("opens an inclusive line or range at the end of a path in either startup mode", () => {
  for (const foreground of [false, true]) {
    const prefix = foreground ? ["--foreground"] : [];
    for (const target of ["資料/report #1.ts", "diff", "--draft"]) {
      const view = { kind: "view", target, diff: false, foreground };
      expect(parsePublicCommand([...prefix, target + ":42"])).toEqual({
        ...view,
        location: { from: 42, to: 42 },
      });
      expect(parsePublicCommand([...prefix, target + ":42-48"])).toEqual({
        ...view,
        location: { from: 42, to: 48 },
      });
    }
  }
  expect(parsePublicCommand(["--", "report:42-48"], "linux")).toEqual({
    kind: "view",
    foreground: false,
    diff: false,
    target: "report:42-48",
  });
  expect(parsePublicCommand(["folder:42/report"], "linux")).toMatchObject({
    target: "folder:42/report",
  });
  expect(parsePublicCommand(["report:2026 draft.txt"], "linux")).toEqual({
    kind: "view",
    foreground: false,
    diff: false,
    target: "report:2026 draft.txt",
  });
  expect(parsePublicCommand(["report:42:9"], "linux")).toMatchObject({
    target: "report:42",
    location: { from: 9, to: 9 },
  });
  expect(parsePublicCommand(["a:" + Number.MAX_SAFE_INTEGER], "linux")).toMatchObject({
    location: { from: Number.MAX_SAFE_INTEGER, to: Number.MAX_SAFE_INTEGER },
  });
});

it("rejects malformed, reversed, outsize or nonpositive lines rather than dispatching a partial command", () => {
  for (const position of [
    "0",
    "48-42",
    "1-0",
    "1.2",
    "-2",
    "+2",
    " 2",
    "2\n",
    "2-",
    "9007199254740992",
  ])
    expect(() => parsePublicCommand(["notes.md:" + position], "linux")).toThrow("行指定");
  expect(() => parsePublicCommand([":42"], "linux")).toThrow("ファイル");
  expect(() => parsePublicCommand(["a:42", "b:4"], "linux")).toThrow("使い方: miru");
});

it("explains how to open literal POSIX filenames that look like invalid line ranges", () => {
  for (const platform of ["linux", "darwin"] as const) {
    for (const target of ["決算:2026-03", "draft:2-"]) {
      expect(() => parsePublicCommand([target], platform)).toThrow("miru -- <path>");
      expect(() => parsePublicCommand(["--foreground", target], platform)).toThrow(
        "miru --foreground -- <path>",
      );
      expect(parsePublicCommand(["--", target], platform)).toMatchObject({ target });
    }
  }
  // The literal marker cannot make a colon legal in a native Windows filename.
  for (const target of ["notes:2026-03", "draft:2-"]) {
    expect(() => parsePublicCommand([target], "win32")).toThrow("行指定");
    expect(() => parsePublicCommand([target], "win32")).not.toThrow("miru -- <path>");
    expect(() => parsePublicCommand(["--foreground", target], "win32")).not.toThrow(
      "miru --foreground -- <path>",
    );
    expect(() => parsePublicCommand(["--", target], "win32")).toThrow("Windowsのファイル名");
  }
});

it("preserves native drive and UNC separators and does not interpret other colons as Windows streams", () => {
  for (const target of [
    "C:\\code\\項目.ts",
    "C:/code/space name.ts",
    "C:item.ts",
    "\\\\machine\\share\\space name.ts",
    "\\\\?\\C:\\code\\項目.ts",
  ]) {
    expect(parsePublicCommand([target + ":2-3"], "win32")).toMatchObject({
      target,
      location: { from: 2, to: 3 },
    });
  }
  expect(parsePublicCommand(["--foreground", ".\\diff"], "win32")).toMatchObject({
    target: ".\\diff",
    foreground: true,
    diff: false,
  });
  expect(parsePublicCommand(["C:42"], "win32")).toEqual({
    kind: "view",
    foreground: false,
    diff: false,
    target: "C:42",
  });
  for (const argv of [["C:\\file.txt:media"], ["C:\\file.txt:media:42"], ["--", "C:\\file.txt:42"]])
    expect(() => parsePublicCommand(argv, "win32")).toThrow("Windowsのファイル名");
});

it.each([
  ["a", "./a"],
  ["Z", "./Z"],
  ["K", "K"],
  ["ſ", "ſ"],
  ["src/a", "src/a"],
  ["folder/資料.ts", "folder/資料.ts"],
] as const)(
  "reopens the copied line or range for %s on all supported platforms",
  (filename, target) => {
    for (const platform of ["win32", "linux", "darwin"] as const) {
      for (const to of [2, 3]) {
        const location = { from: 2, to };
        const reference = locationReference(filename, location);
        expect(reference).toBe(target + (to === 2 ? ":2" : ":2-3"));
        expect(parsePublicCommand([reference], platform)).toEqual({
          kind: "view",
          diff: false,
          foreground: false,
          target,
          location,
        });
      }
    }
  },
);
