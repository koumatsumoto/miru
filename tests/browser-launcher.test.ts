import { expect, it, vi } from "vite-plus/test";
import {
  editFile,
  launchDetached,
  openBrowser,
  openDefaultFile,
  openDirectory,
  revealFile,
} from "../src/server/browser";
const decode = (args: string[]) => Buffer.from(args.at(-1)!, "base64").toString("utf16le");
it("uses the detached Linux desktop launcher for the exact local file", async () => {
  const run = vi.fn(async () => "");
  const launch = vi.fn(async () => "accepted" as const);
  const filename = "/tmp/日本語 report's #%.pdf";
  await openDefaultFile(filename, { platform: "linux", release: "generic", run, launch });
  expect(launch).toHaveBeenCalledExactlyOnceWith("xdg-open", [filename]);
  expect(run).not.toHaveBeenCalled();
});

it("leaves long-running desktop handlers alive and reports immediate failures", async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "miru-opener-"));
  const ready = join(dir, "handler-started");
  const release = join(dir, "finish-handler");
  const marker = join(dir, "handler-finished");
  try {
    await expect(launchDetached(process.execPath, ["-e", "process.exit(4)"])).rejects.toThrow(
      "unsuccessfully",
    );
    const handler = `
      const fs = require("node:fs");
      const [ready, release, marker] = process.argv.slice(1);
      fs.writeFileSync(ready, "ready");
      // Exit even if the test aborts before releasing the handler.
      setTimeout(() => process.exit(1), 8_000).unref();
      const timer = setInterval(() => {
        if (!fs.existsSync(release)) return;
        clearInterval(timer);
        fs.writeFileSync(marker, "done");
      }, 20);
    `;
    const [handoff] = await Promise.all([
      launchDetached(process.execPath, ["-e", handler, ready, release, marker]),
      expect.poll(() => readFile(ready, "utf8").catch(() => ""), { timeout: 3_000 }).toBe("ready"),
    ]);
    expect(handoff).toBe("pending");
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(release, "finish");
    await expect
      .poll(() => readFile(marker, "utf8").catch(() => ""), { timeout: 3000 })
      .toBe("done");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
it("passes a native Windows path as data to the default association", async () => {
  const run = vi.fn(async (_command: string, _args: string[], _input?: string) => "");
  const file = "C:\\Users\\共有\\report's #1%.pdf";
  await openDefaultFile(file, { platform: "win32", release: "", run });
  expect(run).toHaveBeenCalledOnce();
  const [command, args, input] = run.mock.calls[0];
  expect(command).toBe("powershell.exe");
  expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  expect(decode(args)).toContain("Start-Process -FilePath $name");
  expect(decode(args)).not.toContain(file);
  expect(Buffer.from(input!, "base64").toString("utf8")).toBe(file);
});
for (const [kind, win] of [
  ["drive", "C:\\reports\\name .pdf "],
  ["network share", "\\\\wsl.localhost\\Ubuntu\\home\\user\\日本語 #%.html"],
] as const) {
  it(`passes a WSL file as one native ${kind} path, preserving whitespace and punctuation`, async () => {
    const run = vi.fn(async (command: string, _args: string[], _input?: string) =>
      command === "wslpath" ? win + "\r\n" : "",
    );
    const file = "/home/user/日本語 #%.pdf";
    await openDefaultFile(file, { platform: "linux", release: "generic", distro: "Ubuntu", run });
    expect(run.mock.calls[0]).toEqual(["wslpath", ["-w", file]]);
    expect(Buffer.from(run.mock.calls[1][2]!, "base64").toString("utf8")).toBe(win);
  });
}
for (const [condition, output] of [
  ["empty output", ""],
  ["a relative path", "relative.html\n"],
  ["a path containing NUL", "C:\\bad\0name.html\n"],
] as const)
  it(`never launches a browser when WSL path conversion returns ${condition}`, async () => {
    const run = vi.fn(async (_command: string, _args: string[]) => output);
    await expect(
      openDefaultFile("/tmp/page.html", { platform: "linux", release: "microsoft", run }),
    ).rejects.toThrow("変換できません");
    expect(run).toHaveBeenCalledOnce();
  });
it("does not fall back to another launcher when wslpath fails", async () => {
  const run = vi.fn(async (_command: string, _args: string[]) => {
    throw new Error("conversion failed");
  });
  await expect(
    openDefaultFile("/tmp/page.html", { platform: "linux", release: "microsoft", run }),
  ).rejects.toThrow("conversion failed");
  expect(run).toHaveBeenCalledOnce();
});
it.each(["win32", "wsl"] as const)(
  "keeps the %s browser launch grant out of PowerShell arguments",
  async (platform) => {
    const run = vi.fn(async (_command: string, _args: string[], _input?: string) => "");
    const grant = "synthetic-one-use-grant";
    const url = "http://127.0.0.1:41783/#grant=" + grant;
    const environment =
      platform === "wsl"
        ? { platform: "linux" as const, release: "generic", distro: "Ubuntu", run }
        : { platform: "win32" as const, release: "", run };
    expect(await openBrowser(url, environment)).toBe("accepted");
    expect(run).toHaveBeenCalledOnce();
    const [command, args, input] = run.mock.calls[0];
    expect(command).toBe("powershell.exe");
    expect(args.slice(0, -1)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    expect(decode(args)).not.toContain(grant);
    expect(args.join(" ")).not.toContain(grant);
    expect(Buffer.from(input ?? "", "base64").toString("utf8")).toBe(url);
  },
);
it("preserves the Linux opener's handoff result for the exact local URL", async () => {
  const url = "http://localhost:12345";
  for (const handoff of ["accepted", "pending"] as const) {
    const run = vi.fn(async () => "");
    const launch = vi.fn(async () => handoff);
    await expect(
      openBrowser(url, { platform: "linux", release: "generic", run, launch }),
    ).resolves.toBe(handoff);
    expect(launch).toHaveBeenCalledExactlyOnceWith("xdg-open", [url]);
    expect(run).not.toHaveBeenCalled();
  }
});

it("reports an unavailable Linux browser opener without trying a second command", async () => {
  const run = vi.fn(async () => "");
  const unavailable = new Error("desktop opener unavailable");
  const launch = vi.fn(async () => {
    throw unavailable;
  });
  await expect(
    openBrowser("http://localhost:12345", { platform: "linux", release: "generic", run, launch }),
  ).rejects.toBe(unavailable);
  expect(run).not.toHaveBeenCalled();
});

it("uses macOS open for both the local viewing URL and the selected file", async () => {
  const run = vi.fn(async (_command: string, _args: string[]) => "");
  const environment = { platform: "darwin" as const, release: "generic", run };
  const url = "http://localhost:12345";
  const file = "/Users/reader/資料 report.pdf";
  await expect(openBrowser(url, environment)).resolves.toBe("accepted");
  await openDefaultFile(file, environment);
  expect(run.mock.calls).toEqual([
    ["open", [url]],
    ["open", [file]],
  ]);
});

it("reveals a WSL file by sending its converted UNC path as data to the fixed Windows selection API", async () => {
  const file = "/home/user/日本語, a's #%; $.cmd";
  const win = "\\\\wsl.localhost\\Ubuntu\\home\\user\\日本語, a's #%; $.cmd";
  const run = vi.fn(async (cmd: string, _args: string[], _input?: string) =>
    cmd === "wslpath" ? win + "\r\n" : "",
  );
  await revealFile(file, { platform: "linux", release: "microsoft-standard-WSL2", run });
  expect(run.mock.calls[0]).toEqual(["wslpath", ["-w", file]]);
  const [exe, args, input] = run.mock.calls[1];
  expect(exe).toBe("powershell.exe");
  expect(args.slice(0, -1)).toEqual(["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand"]);
  expect(Buffer.from(input!, "base64").toString("utf8")).toBe(win);
  const script = decode(args);
  expect(script).not.toContain(win);
  expect(script).toContain("SHOpenFolderAndSelectItems(item, 0, IntPtr.Zero, 0)");
  expect(script).toContain("CoInitializeEx(IntPtr.Zero, 2)");
  expect(script).toContain("finally { CoUninitialize(); }");
  expect(script).not.toMatch(/Invoke-Item|Start-Process|Invoke-Expression/i);
  expect(run).toHaveBeenCalledTimes(2);
});
it("passes native Windows file names through stdin, and never launches after a failed WSL conversion", async () => {
  const run = vi.fn(async (_cmd: string, _args: string[], _in?: string) => "relative\n");
  const filename = "C:\\資料\\file ' & (1).ps1";
  await revealFile(filename, { platform: "win32", release: "", run });
  expect(Buffer.from(run.mock.calls[0][2]!, "base64").toString("utf8")).toBe(filename);
  await expect(
    revealFile("/mnt/c/test", { platform: "linux", release: "generic", distro: "Ubuntu", run }),
  ).rejects.toThrow("変換");
  expect(run.mock.calls.slice(1)).toEqual([["wslpath", ["-w", "/mnt/c/test"]]]);
});
it("reveals via Finder or the Linux file-manager selection API, never a file association", async () => {
  const run = vi.fn(async (_cmd: string, _args: string[]) => "");
  const name = "/tmp/A, B/#question?.txt";
  await revealFile(name, { platform: "darwin", release: "", run });
  expect(run.mock.calls[0]).toEqual(["open", ["-R", name]]);
  await revealFile(name, { platform: "linux", release: "generic", run });
  expect(run.mock.calls[1][0]).toBe("gdbus");
  expect(run.mock.calls[1][1]).toContain("org.freedesktop.FileManager1.ShowItems");
  expect(JSON.parse(run.mock.calls[1][1].at(-2)!)).toEqual([
    "file:///tmp/A,%20B/%23question%3F.txt",
  ]);
});

it("passes a WSL filename to system Notepad as stdin data, not source, arguments or an association", async () => {
  const file = "/home/user/日本語, a's #%; & $(touch no).cmd";
  const win = "\\\\wsl.localhost\\Ubuntu\\home\\user\\日本語, a's #%; & $(touch no).cmd";
  const run = vi.fn(async (command: string, _args: string[], _input?: string) =>
    command === "wslpath" ? win + "\r\n" : "",
  );
  await editFile(file, { platform: "linux", release: "microsoft-standard-WSL2", run });
  expect(run.mock.calls[0]).toEqual(["wslpath", ["-w", file]]);
  const [command, args, input] = run.mock.calls[1];
  expect(command).toBe("powershell.exe");
  expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  expect(Buffer.from(input!, "base64").toString("utf8")).toBe(win);
  const source = decode(args);
  expect(source).toContain("[Environment]::SystemDirectory");
  expect(source).toContain("[IO.Path]::Combine($system, 'notepad.exe')");
  expect(source).toContain("$start.UseShellExecute = $false");
  expect(source).toContain(`$start.Arguments = '"' + $name + '"'`);
  expect(source).not.toContain(win);
  expect(source).not.toMatch(/Invoke-Item|Invoke-Expression|cmd\.exe/iu);
  expect(run).toHaveBeenCalledTimes(2);
});

it("chooses the same explicit editor for Windows drive paths", async () => {
  const file = "D:\\データ\\a's file #%.txt";
  const run = vi.fn(async (_command: string, _args: string[], _input?: string) => "");
  await editFile(file, { platform: "win32", release: "generic", run });
  expect(run).toHaveBeenCalledOnce();
  const [command, args, input] = run.mock.calls[0];
  expect(command).toBe("powershell.exe");
  expect(decode(args)).toContain("'notepad.exe'");
  expect(Buffer.from(input!, "base64").toString("utf8")).toBe(file);
});

it("opens regular names containing a device-like word and ordinary spaces on Windows and WSL", async () => {
  const name = "COM1 measurements.txt";
  const file = "/mnt/d/AUX notes/" + name;
  const win = "D:\\AUX notes\\" + name;
  for (const platform of ["wsl", "windows"] as const) {
    const run = vi.fn(async (cmd: string, _args: string[], _input?: string) =>
      cmd === "wslpath" ? win + "\n" : "",
    );
    if (platform === "wsl") await editFile(file, { platform: "linux", release: "microsoft", run });
    else await editFile(win, { platform: "win32", release: "", run });
    const handoff = run.mock.calls.at(-1)!;
    expect(handoff[0]).toBe("powershell.exe");
    expect(Buffer.from(handoff[2]!, "base64").toString("utf8")).toBe(win);
  }
});

it("does not reinterpret non-representable WSL names as Windows paths, switches or devices", async () => {
  const run = vi.fn(async (_command: string, _args: string[], _input?: string) => "");
  const env = { platform: "linux", release: "microsoft", run } as const;
  for (const file of [
    "/home/me/look\\like.txt",
    '/home/me/a"b.txt',
    "/home/me/file.txt:stream",
    "/home/me/file. ",
    "/home/me/NUL.txt",
    "/home/me/f\nile",
    "relative/filename.txt",
  ]) {
    await expect(editFile(file, env)).rejects.toThrow("Windowsで扱えない");
  }
  expect(run).not.toHaveBeenCalled();
  for (const invalid of [
    "C:\\work\\a.txt:stream",
    "\\\\server\\share\\file.txt",
    "\\\\?\\C:\\work\\file.txt",
    "C:\\work\\..\\secret.txt",
  ]) {
    run.mockResolvedValueOnce(invalid + "\n");
    await expect(editFile("/mnt/c/work/file.txt", env)).rejects.toThrow("Windowsで扱えない");
  }
  expect(run.mock.calls.every(([cmd]) => cmd === "wslpath")).toBe(true);
});

it("uses the system TextEdit app for macOS text, and offers no native Linux file association fallback", async () => {
  const run = vi.fn(async (_command: string, _args: string[], _input?: string) => "");
  const file = "/tmp/A, B/#question?.txt";
  await editFile(file, { platform: "darwin", release: "", run });
  expect(run).toHaveBeenCalledExactlyOnceWith("/usr/bin/open", [
    "-a",
    "/System/Applications/TextEdit.app",
    file,
  ]);
  await expect(
    editFile("/tmp/page.html", { platform: "darwin", release: "", run }),
  ).rejects.toThrow("HTML");
  await expect(editFile(file, { platform: "linux", release: "", run })).rejects.toThrow(
    "このOSではMiruからエディターを起動できません。「パスをコピー」してエディターで開いてください。",
  );
  expect(run).toHaveBeenCalledOnce();
});

it("opens a WSL folder in Explorer with its UNC path passed only as data", async () => {
  const target = "/home/user/資料, a's & (1)";
  const win = "\\\\wsl.localhost\\Ubuntu\\home\\user\\資料, a's & (1)";
  const run = vi.fn(async (cmd: string, _args: string[], _input?: string) =>
    cmd === "wslpath" ? win + "\r\n" : "",
  );
  await openDirectory(target, { platform: "linux", release: "microsoft-standard-WSL2", run });
  expect(run.mock.calls[0]).toEqual(["wslpath", ["-w", target]]);
  const [exe, args, input] = run.mock.calls[1];
  expect(exe).toBe("powershell.exe");
  expect(Buffer.from(input!, "base64").toString("utf8")).toBe(win);
  expect(decode(args)).toContain("$shell.Explore($name)");
  expect(decode(args)).not.toContain(win);
});

it("opens directories through the Linux file manager and safely reveals Finder bundles", async () => {
  const run = vi.fn(async (_cmd: string, _args: string[]) => "");
  const target = "/tmp/Folder #.app";
  await openDirectory(target, { platform: "linux", release: "generic", run });
  expect(run.mock.calls[0][1]).toContain("org.freedesktop.FileManager1.ShowFolders");
  expect(JSON.parse(run.mock.calls[0][1].at(-2)!)).toEqual(["file:///tmp/Folder%20%23.app"]);
  await openDirectory(target, { platform: "darwin", release: "", run });
  expect(run.mock.calls[1]).toEqual(["open", ["-R", target]]);
});
