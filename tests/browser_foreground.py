"""Setup, launch and failure diagnostics for the foreground browser acceptance fixture."""
from contextlib import contextmanager
import os
from pathlib import Path
from queue import Empty, Queue
import re
from subprocess import PIPE, Popen, TimeoutExpired
from threading import Event, Thread


def save_smoke_failure(exc_type, page, origin, home, destination):
    # Only the known foreground page showing this test's disposable HOME is eligible.
    # No browser traces or DOM dumps: they can contain the local session credential.
    if exc_type is None:
        return
    try:
        if page.is_closed() or page.url != origin + "/":
            return
        root = page.locator("#folder-name").get_attribute("title", timeout=500)
        if not root or not Path(root).is_absolute():
            return
        if not Path(root).resolve().is_relative_to(home.resolve()):
            return
        page.screenshot(path=str(destination), timeout=2000, animations="disabled")
    except Exception:
        # Diagnostics must not replace the exception/traceback explaining the failure.
        pass


def chromium_executable(env, system=Path("/usr/bin/chromium")):
    # CI installs the matching browser with Playwright; a runner image may also have its own.
    if env.get("GITHUB_ACTIONS") == "true":
        return None
    if "CHROMIUM_PATH" in env:
        return env["CHROMIUM_PATH"]
    return str(system) if system.exists() else None


@contextmanager
def foreground(build, env, root=None, target=None, *, startup_timeout=10, stop_timeout=3):
    command = ["node", str(build / "cli.mjs"), "--foreground"]
    if target is not None:
        command.append(target)
    first = Queue(maxsize=1)
    errors = bytearray()
    done = Event()

    with Popen(command, cwd=root, env=env, stdout=PIPE, stderr=PIPE, bufsize=0) as proc:
        def drain():
            # Nonblocking reads let teardown stop the reader even if another process
            # has inherited a pipe. CI and Windows pipe support use Python 3.12+.
            line = bytearray()
            sent = False
            while not done.is_set():
                out = proc.stdout.read(8192)
                err = proc.stderr.read(8192)
                if err:
                    errors.extend(err[-4096:])
                    del errors[:-4096]
                if not sent and out is not None:
                    line.extend(out.partition(b"\n")[0][:512 - len(line)])
                    if b"\n" in out or len(line) == 512 or not out:
                        first.put(bytes(line) if b"\n" in out else b"")
                        sent = True
                if not out and not err:
                    done.wait(0.02)

        reader = Thread(target=drain)
        try:
            os.set_blocking(proc.stdout.fileno(), False)
            os.set_blocking(proc.stderr.fileno(), False)
            reader.start()
            try:
                line = first.get(timeout=startup_timeout)
            except Empty:
                problem = "did not announce its origin before the startup timeout"
            else:
                origin = re.fullmatch(rb"Miru: (http://localhost:[0-9]{1,5})/?\r?", line)
                if origin and 0 < int(origin[1].rsplit(b":", 1)[1]) <= 65535 and proc.poll() is None:
                    yield origin[1].decode("ascii")
                    return
                problem = "did not announce a valid local origin"
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=stop_timeout)
                except TimeoutExpired:
                    proc.kill()
            proc.wait()
            done.set()
            if reader.ident is not None:
                reader.join()
        # Never echo paths or session grants from a failed launch.
        codes = sorted(set(re.findall(rb"\b(?:EADDRINUSE|EACCES|ENOENT|ENOTDIR)\b", errors)))
        detail = ", ".join(code.decode("ascii") for code in codes)
        raise AssertionError(f"Miru foreground {problem} (exit {proc.returncode}{': ' + detail if detail else ''})")
