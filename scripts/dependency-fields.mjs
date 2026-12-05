// Only source workspaces may name dependencies, checked separately against the local graph.
export function checkDependencyFields(manifest, { workspace = false } = {}) {
  for (const field of [
    ...(workspace ? [] : ["dependencies"]),
    "optionalDependencies",
    "peerDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ]) {
    const declaration = manifest[field];
    if (declaration === true || Object.keys(declaration ?? {}).length)
      throw new Error(manifest.name + " cannot declare " + field);
  }
}
