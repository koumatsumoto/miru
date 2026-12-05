import type { FileHandle } from "node:fs/promises";

// The caller owns the handle and its file identity checks. Include any overflow
// sentinel in capacity: a short positive read is not EOF.
export async function readFilePrefix(
  file: FileHandle,
  capacity: number,
  observedSize = capacity,
): Promise<Buffer> {
  // The size from fstat is only a hint. The extra byte distinguishes EOF
  // from post-stat growth without reserving the full limit on ordinary reads.
  let buffer = Buffer.alloc(Math.min(capacity, observedSize + 1));
  let offset = 0;
  while (offset < capacity) {
    if (offset === buffer.length) {
      const grown = Buffer.alloc(capacity);
      buffer.copy(grown);
      buffer = grown;
    }
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}
