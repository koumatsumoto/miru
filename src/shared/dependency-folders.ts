// Manager, directory name, and parent where that name is not sufficient.
export const dependencyFolderNames = [
  ["node", "node_modules"],
  ["python", ".venv"],
  ["nuget", "packages", ".nuget"],
] as const;

export type DependencyFolderKind = (typeof dependencyFolderNames)[number][0];

/** Recognize the conventional directory itself, not its arbitrary descendants. */
export function dependencyFolderKind(target: string): DependencyFolderKind | undefined {
  // Saved entry paths are native absolute paths. A backslash in a POSIX
  // basename is not a separator.
  const windows = /^(?:[a-z]:[\\/]|\\\\)/iu.test(target);
  const parts = (windows ? target.toLowerCase() : target)
    .split(windows ? /[\\/]/u : "/")
    .filter(Boolean);
  const name = parts.at(-1);
  return dependencyFolderNames.find(
    ([, leaf, parent]) => name === leaf && (parent === undefined || parts.at(-2) === parent),
  )?.[0];
}
