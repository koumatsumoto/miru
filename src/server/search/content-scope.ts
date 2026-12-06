import path from "node:path";
import { dependencyFolderKind } from "../../shared/dependency-folders.js";

const gitMetadataName = ".git";
const variableNames = [".env", ".dev.vars"];
const suffixSeparators = "._-";

export function excludedContentName(part: string): boolean {
  const name = part.toLowerCase();
  return (
    name === gitMetadataName ||
    variableNames.some((base) => {
      const separator = name.charAt(base.length);
      return name.startsWith(base) && (!separator || suffixSeparators.includes(separator));
    })
  );
}

export function excludedContentDirectory(root: string, target: string) {
  const relative = path.relative(root, target);
  let next = root;
  return relative.split(path.sep).some((part) => {
    next = path.join(next, part);
    return excludedContentName(part) || !!dependencyFolderKind(next);
  });
}

const insensitiveGitPattern = (name: string) =>
  name.replace(/[a-z]/gu, (letter) => `[${letter}${letter.toUpperCase()}]`);

// Prune the same untracked names before Git enters their directories. An inaccessible
// folder outside full-text search should not turn an otherwise complete scan partial.
export const contentSearchGitExcludes = [
  `--exclude=${insensitiveGitPattern(gitMetadataName)}`,
  ...variableNames.flatMap((name) => {
    const pattern = insensitiveGitPattern(name);
    return [`--exclude=${pattern}`, `--exclude=${pattern}[${suffixSeparators}]*`];
  }),
];
