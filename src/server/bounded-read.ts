import type { FileHandle } from "node:fs/promises";

// The caller owns the handle and its file identity checks. Include any overflow
// sentinel in capacity: a short positive read is not EOF.
export async function readFilePrefix(
  file: FileHandle,
  capacity: number,
  observedSize = capacity,
  {
    signal,
    position = "start",
    onRead,
  }: {
    signal?: AbortSignal | undefined;
    position?: "start" | "current";
    onRead?: ((bytes: number) => void) | undefined;
  } = {},
): Promise<Buffer> {
  // The size from fstat is only a hint. The extra byte distinguishes EOF
  // from post-stat growth without reserving the full limit on ordinary reads.
  signal?.throwIfAborted();
  let buffer = Buffer.alloc(Math.min(capacity, observedSize + 1));
  let offset = 0;
  while (offset < capacity) {
    if (offset === buffer.length) {
      // A file that grew slightly should not retain the entire policy limit.
      const grown = Buffer.alloc(Math.min(capacity, Math.max(4096, offset * 2)));
      buffer.copy(grown);
      buffer = grown;
    }
    const { bytesRead } = await file.read(
      buffer,
      offset,
      buffer.length - offset,
      position === "start" ? offset : null,
    );
    onRead?.(bytesRead);
    signal?.throwIfAborted();
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}
