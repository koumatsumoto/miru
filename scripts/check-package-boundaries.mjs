import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";
import { checkDependencyFields } from "./dependency-fields.mjs";

const root = realpathSync(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)));
const appDependencies = {
  cli: ["cli", "server", "shared"],
  server: ["server", "shared"],
  web: ["web", "shared"],
  shared: ["shared"],
};
const manifestAt = (base) => JSON.parse(readFileSync(path.join(base, "package.json"), "utf8"));
const relative = (file) => path.relative(root, file).split(path.sep).join("/");
const codeFile = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const declarationFile = /\.d\.[cm]?ts$/u;
function isLiteralExportPath(value) {
  // Node resolves exports as URLs. The checker must inspect the file Node will actually import.
  if (typeof value !== "string" || !value.startsWith("./") || /[%?#\\\p{Cc}]/u.test(value))
    return false;
  return value
    .slice(2)
    .split("/")
    .every((part) => part !== "." && part !== ".." && part.toLowerCase() !== "node_modules");
}
function within(parent, file) {
  const child = path.relative(parent, file);
  return child !== ".." && !child.startsWith(".." + path.sep) && !path.isAbsolute(child);
}
function appLayer(file) {
  const [area, layer] = relative(file).split("/");
  if (area !== "src" || !layer) return;
  return layer === "cli" || layer === "cli.ts"
    ? "cli"
    : Object.hasOwn(appDependencies, layer)
      ? layer
      : undefined;
}

const appManifest = manifestAt(root);
checkDependencyFields(appManifest);

const workspaces = new Map();
const packages = path.join(root, "packages");
for (const entry of readdirSync(packages, { withFileTypes: true })) {
  const base = path.join(packages, entry.name);
  if (!entry.isDirectory() || !existsSync(path.join(base, "package.json"))) continue;
  const manifest = manifestAt(base);
  const { name, exports, dependencies = {} } = manifest;
  const source = path.join(base, "src");
  if (typeof name !== "string" || workspaces.has(name))
    throw new Error(relative(base) + " needs a unique workspace package name");
  if (!exports || !Object.hasOwn(exports, "."))
    throw new Error(name + " needs an explicit public entry");
  for (const [key, value] of Object.entries(exports)) {
    const target = isLiteralExportPath(value) ? path.resolve(base, value) : undefined;
    if (
      // Even an exact export key ending in "/" cannot resolve to a module in Node.
      (key !== "." && (!key.startsWith("./") || key.endsWith("/"))) ||
      key.includes("*") ||
      !target ||
      !codeFile.test(target) ||
      declarationFile.test(target) ||
      !statSync(target, { throwIfNoEntry: false })?.isFile() ||
      !within(source, realpathSync(target))
    )
      throw new Error(name + " must export a literal source entry: " + key);
  }
  checkDependencyFields(manifest, { workspace: true });
  workspaces.set(name, { name, version: manifest.version, source, exports, dependencies });
}

function checkLocalVersion(owner, dependency, specifier) {
  const version = workspaces.get(dependency)?.version;
  if (typeof version !== "string" || specifier !== version)
    throw new Error(owner + " must pin " + dependency + " to local version " + version);
}
for (const [name, specifier] of Object.entries(appManifest.devDependencies ?? {})) {
  if (workspaces.has(name)) checkLocalVersion(appManifest.name, name, specifier);
}

const visited = new Set();
function checkWorkspace(name, ancestors = []) {
  if (ancestors.includes(name))
    throw new Error("Circular workspace dependencies: " + [...ancestors, name].join(" -> "));
  if (visited.has(name)) return;
  for (const [dependency, specifier] of Object.entries(workspaces.get(name).dependencies)) {
    if (!workspaces.has(dependency))
      throw new Error(name + " declares a non-workspace dependency: " + dependency);
    checkLocalVersion(name, dependency, specifier);
    checkWorkspace(dependency, [...ancestors, name]);
  }
  visited.add(name);
}
for (const name of workspaces.keys()) checkWorkspace(name);

function* moduleReferences(program, fail) {
  const nodes = [program];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node !== "object") continue;
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ImportExpression" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "TSImportType" ||
      (node.type === "ExportNamedDeclaration" && node.source)
    )
      yield node.source;
    if (node.type === "TSExternalModuleReference") yield node.expression;
    if (node.type === "CallExpression" && node.callee?.name === "require") yield node.arguments[0];
    if (
      node.type === "MemberExpression" &&
      node.object?.type === "MetaProperty" &&
      node.object.meta?.name === "import" &&
      (node.computed ? node.property?.value === "glob" : node.property?.name === "glob")
    )
      fail("declares implicit module entries: import.meta.glob");
    // Vite treats a local worker URL as a separate module entry.
    if (
      node.type === "NewExpression" &&
      ["Worker", "SharedWorker"].includes(node.callee?.name) &&
      node.arguments[0]?.type === "NewExpression" &&
      node.arguments[0].callee?.name === "URL"
    )
      yield node.arguments[0].arguments[0];
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) nodes.push(...value);
      else if (value && typeof value === "object") nodes.push(value);
    }
  }
}

function verify(file, workspace) {
  const layer = appLayer(file);
  const fail = (reason) => {
    throw new Error(relative(file) + ": " + reason);
  };
  if (!workspace && !layer) fail("has no application layer");
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"));
  if (errors.length) fail("could not parse imports");
  for (const target of moduleReferences(program, fail)) {
    const specifier = target?.value;
    if (typeof specifier !== "string") fail("requires a literal module specifier");
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const filename = path.resolve(path.dirname(file), specifier.split(/[?#]/u, 1)[0]);
      const resolved = existsSync(filename) ? realpathSync(filename) : filename;
      if (
        workspace
          ? !within(workspace.source, resolved)
          : !appDependencies[layer].includes(appLayer(resolved))
      )
        fail("crosses layer boundary: " + specifier);
      continue;
    }
    if (isBuiltin(specifier)) {
      if (layer === "cli" || layer === "server") continue;
      fail("imports a Node builtin outside CLI/Server: " + specifier);
    }
    const [scope, name] = specifier.split("/");
    const library = workspaces.get(scope.startsWith("@") ? scope + "/" + name : scope);
    const subpath = "." + specifier.slice(library?.name.length ?? 0);
    if (!library || !Object.hasOwn(library.exports, subpath))
      fail("imports an unavailable module: " + specifier);
    if (
      layer !== "web" &&
      (!workspace ||
        !Object.hasOwn(workspace.dependencies, library.name) ||
        subpath === "./browser")
    )
      fail("imports an unavailable workspace entry: " + specifier);
  }
}

for (const [base, workspace] of [
  [path.join(root, "src"), undefined],
  ...Array.from(workspaces.values(), (definition) => [definition.source, definition]),
])
  for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(relative(file) + ": linked source is not supported");
    if (entry.isFile() && codeFile.test(entry.name)) verify(file, workspace);
  }
