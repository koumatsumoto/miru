import { execFile, spawn } from "node:child_process";
import { release } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
function run(command: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      { timeout: 6000, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) =>
        error
          ? reject(
              new Error(
                "外部ブラウザを起動できません。表示されたlocalhost URLを開くか、OSの起動設定を確認してください。",
              ),
            )
          : resolve(stdout),
    );
    if (input !== undefined) {
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    }
  });
}

type DesktopHandoff = "accepted" | "pending";

export function launchDetached(command: string, args: string[]): Promise<DesktopHandoff> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    // Some xdg-open handlers stay attached until the app closes. Observe
    // immediate failures, then allow the launcher and app to continue.
    let timer: ReturnType<typeof setTimeout> | undefined;
    child.once("spawn", () => {
      timer = setTimeout(() => {
        child.unref();
        resolve("pending");
      }, 750);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve("accepted");
      else reject(new Error("The desktop opener exited unsuccessfully."));
    });
  });
}
// Injectable only for deterministic command-construction tests. No launcher is run
// by those tests, and the HTTP API cannot supply or change this environment.
interface BrowserEnvironment {
  platform: NodeJS.Platform;
  release: string;
  distro?: string;
  run: (command: string, args: string[], input?: string) => Promise<string>;
  launch?: typeof launchDetached;
}
const systemEnvironment = (): BrowserEnvironment => ({
  platform: process.platform,
  release: release(),
  ...(process.env["WSL_DISTRO_NAME"] && { distro: process.env["WSL_DISTRO_NAME"] }),
  run,
});
const isWsl = (env: BrowserEnvironment) =>
  env.platform === "linux" && (/microsoft/iu.test(env.release) || Boolean(env.distro));
async function windowsPathForWsl(target: string, env: BrowserEnvironment): Promise<string> {
  // Remove the command's final line ending, not whitespace belonging to a name.
  const result = (await env.run("wslpath", ["-w", target])).replace(/\r?\n$/u, "");
  if (!path.win32.isAbsolute(result) || result.includes("\0"))
    throw new Error("WSLのファイルパスをWindows形式に変換できませんでした。");
  return result;
}
async function launchDefault(target: string, environment: BrowserEnvironment) {
  if (environment.platform === "win32" || isWsl(environment)) {
    const program =
      "$ErrorActionPreference = 'Stop'\n" +
      "$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))\n" +
      "Start-Process -FilePath $name";
    await environment.run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(program, "utf16le").toString("base64"),
      ],
      Buffer.from(target, "utf8").toString("base64"),
    );
  } else if (environment.platform === "darwin") await environment.run("open", [target]);
  else await (environment.launch ?? launchDetached)("xdg-open", [target]);
}

export async function openBrowser(
  url: string,
  environment: BrowserEnvironment = systemEnvironment(),
): Promise<DesktopHandoff> {
  if (environment.platform === "win32" || isWsl(environment)) {
    const program = "Start-Process -FilePath '" + url.replaceAll("'", "''") + "'";
    await environment.run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(program, "utf16le").toString("base64"),
    ]);
  } else if (environment.platform === "linux") {
    return (environment.launch ?? launchDetached)("xdg-open", [url]);
  } else await environment.run(environment.platform === "darwin" ? "open" : "xdg-open", [url]);
  return "accepted";
}

export async function openDefaultFile(
  target: string,
  environment: BrowserEnvironment = systemEnvironment(),
) {
  const filename = isWsl(environment) ? await windowsPathForWsl(target, environment) : target;
  return launchDefault(filename, environment);
}

// Explorer's /select,<path> has its own comma/quote parser and unreliable
// success exit codes, especially through WSL interop. Call Windows' native
// selection API instead. No target reaches PowerShell source or its arguments.
const windowsSelection = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Miru -Name Selection -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("ole32.dll", ExactSpelling=true)]
private static extern int CoInitializeEx(IntPtr reserved, uint flags);
[System.Runtime.InteropServices.DllImport("ole32.dll", ExactSpelling=true)]
private static extern void CoUninitialize();
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling=true)]
private static extern int SHParseDisplayName(string path, IntPtr bind, out IntPtr item, uint flags, out uint attrs);
[System.Runtime.InteropServices.DllImport("shell32.dll", ExactSpelling=true)]
private static extern int SHOpenFolderAndSelectItems(IntPtr item, uint count, IntPtr children, uint flags);
public static void WithItem(string filename, Action<IntPtr> use) {
    // COINIT_APARTMENTTHREADED: both S_OK and S_FALSE need a matching uninitialize.
    System.Runtime.InteropServices.Marshal.ThrowExceptionForHR(CoInitializeEx(IntPtr.Zero, 2));
    try {
        IntPtr item; uint attrs;
        System.Runtime.InteropServices.Marshal.ThrowExceptionForHR(SHParseDisplayName(filename, IntPtr.Zero, out item, 0, out attrs));
        try { use(item); } finally { System.Runtime.InteropServices.Marshal.FreeCoTaskMem(item); }
    } finally { CoUninitialize(); }
}
public static void Reveal(string filename) {
    // A single absolute PIDL and zero children select the item in its parent.
    WithItem(filename, item => System.Runtime.InteropServices.Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(item, 0, IntPtr.Zero, 0)));
}
'@
$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
[Miru.Selection]::Reveal($name)`;
// Folder navigation is distinct from selecting an item in its parent. Pass an
// existing directory to Explorer as data, not to its special command-line parser.
const windowsFolder = `
$ErrorActionPreference = 'Stop'
$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
if (-not [IO.Directory]::Exists($name)) { throw 'Directory unavailable' }
$shell = New-Object -ComObject Shell.Application
$shell.Explore($name)`;

async function fileManager(
  target: string,
  directory: boolean,
  env: BrowserEnvironment,
): Promise<void> {
  if (env.platform === "win32" || isWsl(env)) {
    const filename = isWsl(env) ? await windowsPathForWsl(target, env) : target;
    if (!path.win32.isAbsolute(filename) || filename.includes("\0"))
      throw new Error("無効なファイルパスです。");
    const program = directory ? windowsFolder : windowsSelection;
    await env.run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        Buffer.from(program, "utf16le").toString("base64"),
      ],
      Buffer.from(filename, "utf8").toString("base64"),
    );
  } else if (env.platform === "darwin") {
    // Reveal explicitly in Finder, without opening a macOS app bundle.
    await env.run("open", ["-R", target]);
  } else {
    // Use the file manager API rather than a default file association.
    const uri = pathToFileURL(target, { windows: false }).href;
    await env.run("gdbus", [
      "call",
      "--session",
      "--dest",
      "org.freedesktop.FileManager1",
      "--object-path",
      "/org/freedesktop/FileManager1",
      "--method",
      directory
        ? "org.freedesktop.FileManager1.ShowFolders"
        : "org.freedesktop.FileManager1.ShowItems",
      JSON.stringify([uri]),
      "",
    ]);
  }
}
export function revealFile(
  target: string,
  env: BrowserEnvironment = systemEnvironment(),
): Promise<void> {
  return fileManager(target, false, env);
}
export function openDirectory(
  target: string,
  env: BrowserEnvironment = systemEnvironment(),
): Promise<void> {
  return fileManager(target, true, env);
}

// Pass the selected filename to a fixed program as data, never as PowerShell
// source. Use the system Notepad rather than PATH or a file association.
const windowsEdit = `
$ErrorActionPreference = 'Stop'
$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
if (-not [IO.File]::Exists($name)) { throw 'File unavailable' }
$system = [Environment]::SystemDirectory
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = [IO.Path]::Combine($system, 'notepad.exe')
$start.WorkingDirectory = $system
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
# Child handles must not keep the parent Node process's request pipes open.
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
# The validated path contains no quote, ends in a filename, and is the only argument.
$start.Arguments = '"' + $name + '"'
$editor = [Diagnostics.Process]::Start($start)
$editor.Dispose()`;

export class EditorError extends Error {}

function windowsName(part: string) {
  // Win32 normalizes trailing dots/spaces and gives devices special meanings.
  return (
    !!part &&
    !/[<>:"/\\|?*]/u.test(part) &&
    !Array.from(part).some((character) => character.charCodeAt(0) < 32) &&
    !/[. ]$/u.test(part) &&
    !/^(?:aux|con|nul|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(part)
  );
}

export async function editFile(
  target: string,
  env: BrowserEnvironment = systemEnvironment(),
): Promise<void> {
  const wsl = isWsl(env);
  try {
    if (env.platform === "win32" || wsl) {
      const invalid = () =>
        new EditorError("Windowsで扱えないファイル名のため、メモ帳に渡せません。");
      // A literal backslash (or other Win32-reserved character) in a Linux
      // component must not turn into a different Windows path or data stream.
      if (wsl && (!path.posix.isAbsolute(target) || !target.slice(1).split("/").every(windowsName)))
        throw invalid();
      const filename = wsl ? await windowsPathForWsl(target, env) : target;
      const drive = /^[a-z]:\\/iu.exec(filename);
      const unc = /^\\\\([^\\]+)\\([^\\]+)\\/u.exec(filename);
      const prefix = drive ?? unc;
      const host = unc?.[1],
        share = unc?.[2];
      if (
        !prefix ||
        (unc &&
          (!host ||
            !share ||
            !windowsName(host) ||
            !windowsName(share) ||
            (wsl && !/^(?:wsl\.localhost|wsl\$)$/iu.test(host)))) ||
        !filename.slice(prefix[0].length).split("\\").every(windowsName)
      )
        throw invalid();
      await env.run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(windowsEdit, "utf16le").toString("base64"),
        ],
        Buffer.from(filename, "utf8").toString("base64"),
      );
    } else if (env.platform === "darwin") {
      if (!path.posix.isAbsolute(target)) throw new EditorError("有効なファイルを選んでください。");
      // TextEdit may render rich documents instead of opening their source.
      if (/\.(?:html?|xhtml|shtml|rtf|rtfd|webarchive)$/iu.test(target))
        throw new EditorError("macOSではHTML・リッチテキストをMiruから編集できません。");
      await env.run("/usr/bin/open", ["-a", "/System/Applications/TextEdit.app", target]);
    } else {
      throw new EditorError("このOSでは外部エディターへの引き渡しに対応していません。");
    }
  } catch (error) {
    if (error instanceof EditorError) throw error;
    throw new EditorError("テキストエディターを起動できません。OSの設定を確認してください。");
  }
}
