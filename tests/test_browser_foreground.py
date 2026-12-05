"""Exercise the browser harness against a synthetic CLI, without a browser or a server."""
from contextlib import ExitStack
import os
from pathlib import Path
import signal
from subprocess import Popen
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from browser_foreground import chromium_executable, foreground, save_smoke_failure


class SmokeFailureDiagnosticsTests(TestCase):
    def test_only_the_failed_foreground_page_in_the_fixture_home_is_captured(self):
        origin = "http://127.0.0.1:12345"
        with TemporaryDirectory() as folder:
            home = Path(folder) / "home"
            home.mkdir()
            destination = Path(folder) / "failure.png"
            for label, error, closed, url, location, eligible in (
                ("fixture workspace", AssertionError, False, origin + "/", str(home / "project"), True),
                ("successful run", None, False, origin + "/", str(home), False),
                ("closed page", AssertionError, True, origin + "/", str(home), False),
                ("different page", AssertionError, False, origin + "/details", str(home), False),
                ("unknown location", AssertionError, False, origin + "/", None, False),
                ("relative location", AssertionError, False, origin + "/", "project", False),
                ("outside the fixture", AssertionError, False, origin + "/", folder, False),
            ):
                with self.subTest(label=label):
                    page = Mock(url=url)
                    page.is_closed.return_value = closed
                    page.locator.return_value.get_attribute.return_value = location
                    save_smoke_failure(error, page, origin, home, destination)
                    if eligible:
                        page.screenshot.assert_called_once()
                        self.assertEqual(page.screenshot.call_args.kwargs["path"], str(destination))
                    else:
                        page.screenshot.assert_not_called()

    def test_a_diagnostic_error_preserves_the_original_smoke_failure(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            origin = "http://127.0.0.1:12345"
            for where in ("location", "screenshot"):
                with self.subTest(where=where):
                    page = Mock(url=origin + "/")
                    page.is_closed.return_value = False
                    location = page.locator.return_value.get_attribute
                    location.return_value = str(home)
                    attempted = location if where == "location" else page.screenshot
                    attempted.side_effect = RuntimeError("synthetic diagnostic failure")
                    primary = AssertionError("original smoke failure")
                    with self.assertRaises(AssertionError) as caught, ExitStack() as cleanup:
                        cleanup.push(lambda kind, *_: save_smoke_failure(kind, page, origin, home, home / "failure.png"))
                        raise primary
                    self.assertIs(caught.exception, primary)
                    attempted.assert_called_once()


class ChromiumSelectionTests(TestCase):
    def test_github_actions_uses_playwright_even_with_a_system_browser_or_local_override(self):
        with TemporaryDirectory() as folder:
            system = Path(folder) / "chromium"
            system.touch()
            self.assertIsNone(chromium_executable({"GITHUB_ACTIONS": "true"}, system))
            self.assertIsNone(chromium_executable({"GITHUB_ACTIONS": "true", "CHROMIUM_PATH": "other"}, system))

    def test_local_override_wins_over_system_then_playwright_is_the_fallback(self):
        with TemporaryDirectory() as folder:
            system = Path(folder) / "chromium"
            self.assertIsNone(chromium_executable({}, system))
            system.touch()
            self.assertEqual(chromium_executable({}, system), str(system))
            self.assertEqual(chromium_executable({"CHROMIUM_PATH": "other"}, system), "other")


class ForegroundTests(TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.children = []

        def start(*args, **kwargs):
            proc = Popen(*args, **kwargs)
            self.children.append(proc)
            return proc

        mock = patch("browser_foreground.Popen", side_effect=start)
        mock.start()
        self.addCleanup(mock.stop)

    def viewer(self, script, timeout=3):
        # Every fixture also exits by itself if the harness regresses.
        (self.root / "cli.mjs").write_text("setTimeout(() => process.exit(91), 6000);\n" + script,
                                           encoding="utf-8")
        env = {key: os.environ[key] for key in ("PATH", "SystemRoot") if key in os.environ}
        return foreground(self.root, env, self.root, "diff",
                          startup_timeout=timeout, stop_timeout=0.2)

    def test_ready_origin_drains_noisy_stderr_and_preserves_the_body_failure(self):
        class BodyFailure(Exception):
            pass

        with self.assertRaises(BodyFailure):
            with self.viewer("""
                if (process.argv.slice(2).join(" ") !== "--foreground diff") process.exit(7);
                process.stderr.write("x".repeat(200_000), () =>
                    process.stdout.write("Miru: http://localhost:4567/\\r\\n"));
            """) as origin:
                self.assertEqual(origin, "http://localhost:4567")
                raise BodyFailure()
        self.assertIsNotNone(self.children[-1].returncode)

    def test_partial_ready_line_times_out_and_reaps_even_if_terminate_is_ignored(self):
        with self.assertRaisesRegex(AssertionError, "startup timeout"):
            with self.viewer("""
                process.on("SIGTERM", () => {});
                process.stdout.write("Miru: http://localhost:");
            """, timeout=1.5):
                self.fail("partial origin must not enter the browser check")
        self.assertIsNotNone(self.children[-1].returncode)
        if os.name == "posix":
            self.assertEqual(self.children[-1].returncode, -signal.SIGKILL)

    def test_failed_launch_preserves_the_exit_code_and_os_reason_without_raw_output(self):
        with self.assertRaisesRegex(AssertionError, "valid local origin.*exit 17: EADDRINUSE") as failure:
            with self.viewer("""
                process.stderr.write("EADDRINUSE at /private/path?grant=synthetic-token\\n", () =>
                    process.exit(17));
            """):
                self.fail("a failed launch must not enter the browser check")
        self.assertNotIn("private", str(failure.exception))
        self.assertNotIn("synthetic-token", str(failure.exception))

    def test_unterminated_origin_from_exited_cli_is_not_ready(self):
        with self.assertRaisesRegex(AssertionError, "valid local origin"):
            with self.viewer('process.stdout.write("Miru: http://localhost:80", () => process.exit(0));'):
                self.fail("an incomplete announcement from a dead process is not ready")

    def test_malformed_live_announcement_is_not_used_or_echoed(self):
        for line in ("Miru: http://localhost:70000", "x" * 520, "Miru: http://localhost:80/#grant=SYNTH"):
            with self.subTest(line=line[:32]):
                with self.assertRaisesRegex(AssertionError, "valid local origin") as failure:
                    with self.viewer("console.log(" + repr(line) + ");"):
                        self.fail("malformed line must not enter the browser check")
                self.assertNotIn("SYNTH", str(failure.exception))
                self.assertIsNotNone(self.children[-1].returncode)
