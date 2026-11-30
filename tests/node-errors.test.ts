import { expect, it } from "vite-plus/test";
import { exceptionErrno, missingPath, nodeErrorCode } from "../src/server/node-errors";

it("distinguishes named system errors and numeric process exits without coercing them", () => {
  expect(nodeErrorCode(Object.assign(new Error("missing"), { code: "ENOENT" }))).toBe("ENOENT");
  expect(nodeErrorCode({ code: 128 })).toBe(128);
  expect(nodeErrorCode({ code: "128" })).toBe("128");
  expect(missingPath({ code: "ENOENT" })).toBe(true);
  expect(missingPath({ code: "EACCES" })).toBe(false);
  for (const reason of [null, undefined, "ENOENT", 1, {}, { code: false }]) {
    expect(nodeErrorCode(reason)).toBeUndefined();
    expect(missingPath(reason)).toBe(false);
  }
});

it("does not recover a daemon endpoint or lock on a look-alike or a process exit", () => {
  expect(exceptionErrno(Object.assign(new Error(), { code: "ECONNREFUSED" }))).toBe("ECONNREFUSED");
  expect(exceptionErrno({ code: "ECONNREFUSED" })).toBeUndefined();
  expect(exceptionErrno(Object.assign(new Error(), { code: 1 }))).toBeUndefined();
  expect(exceptionErrno(null)).toBeUndefined();
});
