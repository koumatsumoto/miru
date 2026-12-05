import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";

it("rebuilds a staged checkout after CLI and workspace edits and recovers after a config-only fix", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "miru-dev-"));
  const staged = path.join(root, "src", "開発 output");
  try {
    for (const directory of ["scripts", "src/cli", "packages/reader/src"]) {
      await mkdir(path.join(root, directory), { recursive: true });
    }
    await copyFile(
      new URL("../scripts/dev.mjs", import.meta.url),
      path.join(root, "scripts/dev.mjs"),
    );
    const cli = path.join(root, "src/cli/help.txt");
    const reader = path.join(root, "packages/reader/src/text.txt");
    const config = path.join(root, "packages/reader/tsconfig.json");
    await writeFile(cli, "first");
    await writeFile(reader, "reader");
    await writeFile(config, '{"state":"valid"}');
    await writeFile(
      path.join(root, "scripts/build.mjs"),
      `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const output = process.env.MIRU_BUILD_DIR;
mkdirSync(output, { recursive: true });
const cli = readFileSync("src/cli/help.txt", "utf8");
const config = JSON.parse(readFileSync("packages/reader/tsconfig.json", "utf8"));
if (config.state === "broken") { writeFileSync(path.join(output, "failure"), "config"); process.exit(1); }
writeFileSync(path.join(output, "result"), [cli, readFileSync("packages/reader/src/text.txt", "utf8"), config.state].join("/"));`,
    );
    const child = spawn(process.execPath, ["scripts/dev.mjs"], {
      cwd: root,
      env: { ...process.env, MIRU_BUILD_DIR: staged },
      stdio: "ignore",
    });
    const exited = once(child, "exit");
    const produced = (file: string) =>
      expect.poll(() => readFile(path.join(staged, file), "utf8"), { timeout: 4000 });
    try {
      await produced("result").toBe("first/reader/valid");
      await writeFile(cli, "second");
      await produced("result").toBe("second/reader/valid");
      await writeFile(config, '{"state":"broken"}');
      await produced("failure").toBe("config");
      await writeFile(config, '{"state":"recovered"}');
      await produced("result").toBe("second/reader/recovered");
      await writeFile(reader, "updated");
      await produced("result").toBe("second/updated/recovered");
    } finally {
      child.kill();
      await exited;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
  "stops an in-progress build step and does not run queued work when the watcher receives %s",
  async (signal) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "miru-dev-stop-"));
    const file = (name: string) => path.join(root, name);
    try {
      for (const directory of ["scripts", "src", "packages", "node_modules/vite-plus/bin"]) {
        await mkdir(file(directory), { recursive: true });
      }
      for (const script of ["dev.mjs", "build.mjs"]) {
        await copyFile(new URL("../scripts/" + script, import.meta.url), file("scripts/" + script));
      }
      await writeFile(
        file("node_modules/vite-plus/bin/vp"),
        `const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
appendFileSync("steps", process.argv[2] + "\\n");
if (process.argv[2] === "build") {
  const timer = setInterval(() => {
    if (existsSync("release")) clearInterval(timer);
  }, 25);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      writeFileSync("compiler-stopped", signal);
      clearInterval(timer);
    });
  }
  writeFileSync("compiler-ready", String(process.pid));
}`,
      );
      const child = spawn(process.execPath, ["scripts/dev.mjs"], {
        cwd: root,
        env: { ...process.env, MIRU_BUILD_DIR: file("dist") },
        stdio: "ignore",
      });
      const exited = once(child, "exit");
      const contents = (name: string) => readFile(file(name), "utf8");
      try {
        await expect.poll(() => contents("compiler-ready")).toMatch(/^\d+$/u);
        await writeFile(file("src/change.ts"), "export {};\n");
        child.kill(signal);
        await expect.poll(() => contents("compiler-stopped"), { timeout: 3000 }).toBe(signal);
        await expect.poll(() => child.exitCode, { timeout: 3000 }).toBe(0);
        const compiler = Number(await contents("compiler-ready"));
        expect(() => process.kill(compiler, 0)).toThrow("ESRCH");
        expect(await contents("steps")).toBe("build\n");
      } finally {
        await writeFile(file("release"), "");
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
