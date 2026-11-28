import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const allowed = {
  markdown: [],
  highlight: [],
  "highlight-markdown": ["@koumatsumoto/miru-highlight", "@koumatsumoto/miru-markdown"],
};
const modules = new Map();
for (const [dir, dependencies] of Object.entries(allowed)) {
  const base = path.join(root, "packages", dir);
  const manifest = JSON.parse(readFileSync(path.join(base, "package.json"), "utf8"));
  const declared = Object.keys(manifest.dependencies ?? {}).sort();
  if (JSON.stringify(declared) !== JSON.stringify(dependencies))
    throw new Error("Unexpected library dependencies: " + manifest.name);
  modules.set(dir, { base, name: manifest.name, exports: manifest.exports, dependencies });
}
function within(parent, file) {
  const relative = path.relative(parent, file);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}
function verify(file, owner) {
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"));
  const fail = (reason) => {
    throw new Error(path.relative(root, file) + " " + reason);
  };
  if (errors.length) fail("could not check imports");
  const stack = [program];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    const importer = node.type === "ImportExpression" || node.type === "TSImportType";
    const target =
      node.source ?? (node.type === "TSExternalModuleReference" ? node.expression : undefined);
    if (importer && owner && typeof target?.value !== "string") fail("requires a literal import");
    if (target && typeof target.value === "string") {
      const specifier = target.value;
      if (specifier.startsWith(".")) {
        const imported = path.resolve(path.dirname(file), specifier);
        let resolved = imported;
        try {
          resolved = realpathSync(imported);
        } catch {}
        const packages = path.join(root, "packages");
        if (owner ? !within(owner.base, resolved) : within(packages, resolved))
          fail("crosses package boundary: " + specifier);
      } else {
        const library = [...modules.values()].find(
          ({ name }) => specifier === name || specifier.startsWith(name + "/"),
        );
        if (owner && (!library || !owner.dependencies.includes(library.name)))
          fail("imports undeclared dependency: " + specifier);
        if (library) {
          const subpath = "." + specifier.slice(library.name.length);
          if (
            !(subpath in library.exports) ||
            (!owner && !within(path.join(root, "src/web"), file))
          )
            fail("imports unavailable entry: " + specifier);
        }
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) stack.push(...value);
      else if (value && typeof value === "object") stack.push(value);
    }
  }
}
for (const location of ["src", ...[...modules.keys()].map((dir) => "packages/" + dir + "/src")]) {
  const base = path.join(root, location);
  const owner = modules.get(location.split("/")[1]);
  for (const file of readdirSync(base, { recursive: true })) {
    if (/\.(?:ts|tsx|mts|cts)$/u.test(file)) verify(path.join(base, file), owner);
  }
}
