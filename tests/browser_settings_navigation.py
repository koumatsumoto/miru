"""Settings use their own controls and focus while the Explorer changes top."""
import json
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
        (workspace / "notes.md").write_text("# 現在の文書", encoding="utf-8")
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

            # The previous tab saved a real dark theme. Delay only its response on a fresh launch.
            _read_before_saved_theme_arrives(browser, url)
            _choose_theme_before_saved_read_returns(browser, url, "dark", "light", during_save=True)
            _choose_theme_before_saved_read_returns(browser, url, "light", "dark", during_save=False)
            _dismiss_settings_during_theme_save(browser, url)
            assert json.loads((test_home / ".miru" / "settings.json").read_text()) == {"theme": "light"}


def _dismiss_settings_during_theme_save(browser, url):
    page = browser.new_page(color_scheme="light")
    held = []

    def delay_save(route):
        if (route.request.post_data_json or {}).get("op") == "set-theme":
            held.append(route)
        else:
            route.continue_()

    try:
        page.route(url + "/api", delay_save)
        page.goto(url)
        panel = page.get_by_role("region", name="設定", exact=True)
        title = panel.get_by_role("heading", name="設定", exact=True)
        toggle = page.get_by_role("button", name="設定", exact=True)
        close = panel.get_by_role("button", name="設定を閉じる", exact=True)
        theme = panel.get_by_role("group", name="テーマ", exact=True)
        dark = theme.get_by_role("radio", name="ダーク", exact=True)
        light = theme.get_by_role("radio", name="ライト", exact=True)

        toggle.press("Enter")
        expect(title).to_be_focused()
        expect(dark).to_be_checked()
        page.keyboard.press("Tab")
        expect(close).to_be_focused()
        page.keyboard.press("Tab")
        expect(dark).to_be_focused()
        page.keyboard.press("ArrowLeft")
        expect(light).to_be_disabled()
        assert len(held) == 1

        # The reader can leave Settings without waiting for the pending save.
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        expect(toggle).to_be_focused()
        expect(toggle).to_have_attribute("aria-expanded", "false")

        # A late save must not steal focus when Settings is reopened.
        page.keyboard.press("Enter")
        expect(title).to_be_focused()
        expect(light).to_be_disabled()
        held.pop().continue_()
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        expect(light).to_be_enabled()
        expect(title).to_be_focused()

        # Reopening offers the new radio in the same Tab order as before.
        expect(light).to_be_checked()
        page.keyboard.press("Tab")
        expect(close).to_be_focused()
        page.keyboard.press("Tab")
        expect(light).to_be_focused()
        page.keyboard.press("Shift+Tab")
        expect(close).to_be_focused()
        page.keyboard.press("Enter")
        expect(panel).to_be_hidden()
        expect(toggle).to_be_focused()
    finally:
        page.close()


def _read_before_saved_theme_arrives(browser, url):
    probe = browser.new_page(color_scheme="light")
    held = []

    def delay_preferences(route):
        if (route.request.post_data_json or {}).get("op") == "preferences":
            held.append(route)
        else:
            route.continue_()

    try:
        probe.route(url + "/api", delay_preferences)
        probe.goto(url)
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        notes = probe.locator("#tree").get_by_role("button", name="notes.md", exact=True)
        notes.press("Enter")
        document = probe.frame_locator("iframe.document-preview")
        expect(document.get_by_role("heading", name="現在の文書")).to_be_visible()
        expect(document.locator("html")).to_have_attribute("data-theme", "light")

        assert len(held) == 1
        with probe.expect_response(lambda r: (r.request.post_data_json or {}).get("op") == "preferences") as restored:
            held.pop().continue_()
        assert restored.value.json() == {"theme": "dark"}
        expect(document.locator("html")).to_have_attribute("data-theme", "dark")
        expect(document.get_by_role("heading", name="現在の文書")).to_be_visible()
        expect(notes).to_be_focused()
    finally:
        probe.close()


def _choose_theme_before_saved_read_returns(browser, url, saved, choice, *, during_save):
    probe = browser.new_page(color_scheme="light")
    held, writes, operations = [], [], []

    def intercept(route):
        op = (route.request.post_data_json or {}).get("op")
        operations.append(op)
        if op == "preferences":
            held.append((route, route.fetch()))
            probe.locator("html").evaluate("el => el.dataset.preferenceCaptured = 'true'")
        elif op == "set-theme":
            writes.append(route)
        else:
            route.continue_()

    def send_old_read():
        route, response = held.pop()
        assert response.json() == {"theme": saved}
        with probe.expect_response(lambda r: (r.request.post_data_json or {}).get("op") == "preferences"):
            route.fulfill(response=response)
        probe.evaluate("() => new Promise(requestAnimationFrame)")

    try:
        probe.route(url + "/api", intercept)
        probe.goto(url)
        shell = probe.locator("html")
        expect(shell).to_have_attribute("data-preference-captured", "true")
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        probe.get_by_role("button", name="設定", exact=True).press("Enter")
        light = probe.get_by_role("radio", name="ライト", exact=True)
        target = light if choice == "light" else probe.get_by_role("radio", name="ダーク", exact=True)
        expect(light).to_be_checked()
        expect(light).to_be_enabled()
        with probe.expect_request(lambda req: (req.post_data_json or {}).get("op") == "set-theme"):
            # Clicking confirms the displayed fallback; an arrow changes the native radio.
            if choice == "light":
                light.click()
            else:
                light.press("ArrowRight")
        assert len(writes) == 1 and writes[0].request.post_data_json["theme"] == choice
        if during_save:
            with probe.expect_response(lambda r: r.status == 503):
                writes.pop().fulfill(status=503, json={"error": "保存を再試行してください。"})
            expect(probe.locator("#theme-message")).to_have_text("保存を再試行してください。")
            expect(target).to_be_enabled()
            expect(target).to_be_checked()
            expect(shell).to_have_attribute("data-theme", "light")
            with probe.expect_request(lambda req: (req.post_data_json or {}).get("op") == "set-theme"):
                target.click()
            assert len(writes) == 1
            send_old_read()
            expect(target).to_be_disabled()
            expect(target).to_be_checked()
            expect(shell).to_have_attribute("data-theme", "light")
        with probe.expect_response(lambda r: (r.request.post_data_json or {}).get("op") == "set-theme") as done:
            writes.pop().continue_()
        assert done.value.json() == {"theme": choice}
        expect(target).to_be_enabled()
        expect(shell).to_have_attribute("data-theme", choice)
        if not during_save:
            send_old_read()
        expect(shell).to_have_attribute("data-theme", choice)
        expect(target).to_be_checked()
        expect(target).to_be_focused()
        expect(probe.locator("#theme-message")).to_be_empty()
        assert operations.count("preferences") == 1
        assert operations.count("set-theme") == (2 if during_save else 1)
    finally:
        probe.close()
