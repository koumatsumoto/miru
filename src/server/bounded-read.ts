import type { FileHandle } from "node:fs/promises";

// The caller owns the handle and its file identity checks. Include any overflow
// sentinel in capacity: a short positive read is not EOF.
export async function readFilePrefix(file: FileHandle, capacity: number): Promise<Buffer> {
  const buffer = Buffer.alloc(capacity);
  let offset = 0;
  while (offset < capacity) {
    const { bytesRead } = await file.read(buffer, offset, capacity - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}
