"""Settings use their own controls and focus while the Explorer changes top."""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button
from browser_foreground import foreground


def check_settings_during_navigation(browser, build, home, env):
    with TemporaryDirectory(prefix="settings-navigation-", dir=home) as directory:
        root = Path(directory)
        test_home = root / "home"
        test_home.mkdir(mode=0o700)
        workspace = root / "workspace"
        nested = workspace / "subfolder"
        nested.mkdir(parents=True)
        (nested / "new.txt").write_text("a different top", encoding="utf-8")
        settings_env = {**env, "HOME": str(test_home), "USERPROFILE": str(test_home)}
        with foreground(build, settings_env, workspace, ".") as url:
            page = browser.new_page(color_scheme="light")
            held = []

            def route_navigation(route):
                if (route.request.post_data_json or {}).get("op") == "top":
                    held.append(route)
                else:
                    route.continue_()

            try:
                page.route(url + "/api", route_navigation)
                page.goto(url)
                root_heading = page.locator("#folder-name")
                tree = page.locator("#tree")
                expect(root_heading).to_have_text(workspace.name)
                folder_top_button(tree.get_by_role("button", name=nested.name, exact=True)).press("Enter")
                expect(page.locator("body")).to_have_attribute("aria-busy", "true")
                toggle = page.get_by_role("button", name="設定", exact=True)
                toggle.press("Enter")
                expect(page.get_by_role("heading", name="設定", exact=True)).to_be_focused()

                dark = page.get_by_role("radio", name="ダーク", exact=True)
                dark.press("Space")
                expect(page.locator("html")).to_have_attribute("data-theme", "dark")
                expect(dark).to_be_checked()
                expect(dark).to_be_focused()
                expect(root_heading).to_have_text(workspace.name)
                assert len(held) == 1
                held.pop().continue_()

                expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                expect(root_heading).to_have_text(nested.name)
                expect(dark).to_be_focused()
                page.keyboard.press("Escape")
                expect(toggle).to_be_focused()
                expect(toggle).to_have_attribute("aria-expanded", "false")
                tree.get_by_role("button", name="new.txt", exact=True).click()
                expect(page.locator("#content pre.code")).to_have_text("a different top")
                expect(page.locator("html")).to_have_attribute("data-theme", "dark")
            finally:
                page.close()
