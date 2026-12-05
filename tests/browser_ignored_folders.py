"""Explorer uses Git ignore rules when decorating ordinary folder rows."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_ignored_folders(browser, url, home, git_env):
    with TemporaryDirectory(prefix="ignored-folders-", dir=home) as directory:
        root = Path(directory).resolve()
        for name in ["output", "retained", "source/cache", "node_modules"]:
            (root / name).mkdir(parents=True)
            (root / name / "note.txt").touch()
        (root / ".gitignore").write_text("/output/\n/retained/\n/source/cache/\n", encoding="utf-8")
        for args in [
            ["init", "-q"],
            ["add", "-f", ".gitignore", "retained/note.txt", "node_modules/note.txt"],
            ["-c", "user.name=Miru test", "-c", "user.email=miru@example.test", "commit", "-qm", "fixture"],
        ]:
            subprocess.run(["git", "-C", str(root), *args], env=git_env, check=True)

        context = browser.new_context()
        page = context.new_page()

        def row(name):
            return page.locator("#tree button.tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^" + re.escape(name) + "$"))
            )

        try:
            page.goto(url)
            row(root.name).hover()
            folder_top_button(row(root.name)).click()
            ignored = row("output")
            retained = row("retained")
            expect(ignored).to_have_accessible_name(re.compile("Gitで無視"))
            assert ignored.get_attribute("title") is None
            expect(ignored.locator("[title], svg title")).to_have_count(0)
            expect(retained).not_to_have_accessible_name(re.compile("Gitで無視"))
            expect(ignored.locator(".tree-package-badge")).to_have_count(0)
            dependency = row("node_modules")
            color = dependency.locator(".tree-label").evaluate("(label) => getComputedStyle(label).color")
            expect(ignored.locator(".tree-label")).to_have_css("color", color)
            expect(retained.locator(".tree-label")).not_to_have_css("color", color)

            row("source").click()
            expect(row("cache")).to_have_accessible_name(re.compile("Gitで無視"))
            page.get_by_role("button", name="絞り込み", exact=True).click()
            page.locator("#exclude-ignored").check()
            expect(retained).to_be_visible()
            expect(ignored).to_have_count(0)
            expect(row("cache")).to_have_count(0)
        finally:
            context.close()
