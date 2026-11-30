export type DependencyFolderKind = "node" | "python" | "nuget";

/** Recognize the conventional directory itself, not its arbitrary descendants. */
export function dependencyFolderKind(target: string): DependencyFolderKind | undefined {
  // Saved entry paths are native absolute paths. A backslash in a POSIX
  // basename is not a separator.
  const windows = /^(?:[a-z]:[\\/]|\\\\)/iu.test(target);
  const parts = (windows ? target.toLowerCase() : target)
    .split(windows ? /[\\/]/u : "/")
    .filter(Boolean);
  const name = parts.at(-1);
  if (name === "node_modules") return "node";
  if (name === ".venv") return "python";
  if (name === "packages" && parts.at(-2) === ".nuget") return "nuget";
  return undefined;
}
