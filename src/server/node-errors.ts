/** Node supplies errno names for system failures and numeric exit codes for child processes. */
export function nodeErrorCode(reason: unknown): string | number | undefined {
  if (typeof reason !== "object" || reason === null || !("code" in reason)) return undefined;
  const { code } = reason;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

export const missingPath = (reason: unknown) => nodeErrorCode(reason) === "ENOENT";

/** The named entry no longer resolves if a parent is missing or is now a file. */
export function missingPathComponent(error: unknown) {
  const code = nodeErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Only a native Error with a named errno permits the daemon's existing recovery paths. */
export function exceptionErrno(reason: unknown): string | undefined {
  if (!(reason instanceof Error)) return undefined;
  const code = nodeErrorCode(reason);
  return typeof code === "string" ? code : undefined;
}
