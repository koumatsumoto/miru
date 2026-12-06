// The actual startup contract is one complete foreground announcement. Never
// retain subsequent logs or print an unexpected line (it may include a grant).
export function foregroundOrigin(viewer, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const limit = 512;
    const prefix = Buffer.alloc(limit);
    let size = 0;
    const timeout = setTimeout(
      () => finish(new Error("Miru foreground startup timed out.")),
      timeoutMs,
    );
    const invalid = () =>
      finish(new Error("Miru foreground did not announce a valid local origin."));
    const failed = () => finish(new Error("Miru foreground failed to start."));
    const exited = () => finish(new Error("Miru foreground exited before startup."));
    function finish(error, url) {
      clearTimeout(timeout);
      viewer.off("error", failed).off("exit", exited);
      viewer.stdout.off("data", data).off("end", exited);
      viewer.stdout.resume();
      if (error) reject(error);
      else resolve(url);
    }
    function data(chunk) {
      const newline = chunk.indexOf(10);
      const count = newline >= 0 ? newline : chunk.length;
      if (size + count > limit) return invalid();
      chunk.copy(prefix, size, 0, count);
      size += count;
      if (newline < 0) return;
      const match = /^Miru: (http:\/\/localhost:([0-9]{1,5}))\/?\r?$/u.exec(
        prefix.toString("utf8", 0, size),
      );
      if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return invalid();
      finish(undefined, match[1]);
    }
    viewer.once("error", failed).once("exit", exited);
    viewer.stdout.on("data", data).once("end", exited);
  });
}
