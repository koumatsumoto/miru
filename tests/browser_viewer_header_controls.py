"""The file modes and real Git comparison stay reachable in a narrow desktop pane."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button
from browser_foreground import foreground


def check_viewer_header_controls(browser, build, home, env):
    with TemporaryDirectory(prefix="header-controls-", dir=home) as directory:
        root = Path(directory)
        file = root / ("長いファイル名" * 8 + " 日本𠮷%.md")
        nested = root / ("プロジェクト資料" * 7 + " 第2版")
        nested.mkdir()
        second = nested / file.name

        def git(*args):
            subprocess.run(
                ["git", "-C", directory, "-c", "user.name=Miru", "-c",
                 "user.email=miru@example.test", *args],
                env=env, check=True, capture_output=True,
            )

        file.write_text("# Original\n", encoding="utf-8")
        html = root / "other.html"
        html.write_text("<p>Raw HTML</p>", encoding="utf-8")
        second.write_text("# Nested original\n", encoding="utf-8")
        git("init", "-q")
        git("add", file.name, html.name, str(second.relative_to(root)))
        git("commit", "-qm", "baseline")
        file.write_text("# Staged\n", encoding="utf-8")
        git("add", file.name)
        file.write_text("# Working\n", encoding="utf-8")
        second.write_text("# Nested working\n", encoding="utf-8")

        with foreground(build, env, root, file.name) as url:
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            try:
                page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
                page.goto(url)
                heading = page.locator("#file-name")
                modes = page.get_by_role("group", name="ファイルの表示方式")
                preview = modes.get_by_role("button", name="プレビュー")
                code = modes.get_by_role("button", name="コード")
                diff = modes.get_by_role("button", name="差分")
                stage = page.get_by_role("combobox", name="比較対象")
                pane = page.locator("#content")
                expect(heading).to_have_text(file.name)
                expect(heading).to_have_attribute("title", str(file.resolve()))
                expect(diff).to_be_enabled()

                # 360 CSS pixels also exercises a desktop viewport zoomed from 720px to 200%.
                for width in (1280, 450, 360, 320):
                    page.set_viewport_size({"width": width, "height": 720})
                    for control in (preview, code, diff):
                        expect(control).to_be_in_viewport(ratio=1)
                    preview.press("Enter")
                    expect(preview).to_be_focused()
                    expect(preview).to_have_attribute("aria-pressed", "true")
                    expect(pane.frame_locator("iframe").get_by_role("heading")).to_have_text("Working")
                    code.press("Space")
                    expect(code).to_be_focused()
                    expect(pane.locator("pre.code")).to_have_text("# Working")
                    diff.press("Enter")
                    expect(diff).to_be_focused()
                    expect(pane.get_by_role("region", name="変更後")).to_contain_text("Working")
                    page.keyboard.press("Tab")
                    expect(stage).to_be_focused()
                    expect(stage).to_be_in_viewport(ratio=1)
                    page.keyboard.press("End")
                    expect(stage).to_have_value("staged")
                    expect(pane.get_by_role("region", name="変更前")).to_contain_text("Original")
                    expect(pane.get_by_role("region", name="変更後")).to_contain_text("Staged")
                    expect(stage).to_be_focused()
                    page.keyboard.press("Home")
                    expect(stage).to_have_value("unstaged")
                    expect(pane.get_by_role("region", name="変更後")).to_contain_text("Working")
                    expect(stage).to_be_focused()

                tree = page.locator("#tree")
                tree.get_by_role("button", name=html.name, exact=True).press("Enter")
                expect(heading).to_have_text(html.name)
                expect(code).to_be_enabled()
                code.press("Space")
                expect(pane.locator("pre.code")).to_have_text("<p>Raw HTML</p>")
                external = page.get_by_role("button", name="既定のアプリで開く")
                expect(external).to_be_in_viewport(ratio=1)
                expect(diff).to_be_disabled()
                page.keyboard.press("Tab")
                expect(external).to_be_focused()

                def row(path):
                    return tree.locator(".tree-entry").filter(
                        has=page.get_by_text(path.name, exact=True)
                    )

                def copy_with_keyboard(control, path):
                    control.press("Shift+F10")
                    copy = page.get_by_role("menuitem", name="パスをコピー", exact=True)
                    expect(copy).to_be_focused()
                    page.keyboard.press("Enter")
                    expect(page.locator("#status")).to_have_text("パスをコピーしました。")
                    assert page.evaluate("navigator.clipboard.readText()") == str(path.resolve())
                    expect(control).to_be_focused()

                # Visual ellipsis must not replace any part of the semantic path.
                row(file).press("Enter")
                expect(diff).to_be_enabled()
                diff.press("Enter")
                expect(pane.get_by_role("region", name="変更後")).to_contain_text("Working")
                expect(heading).to_have_attribute("title", str(file.resolve()))
                copy_with_keyboard(row(file), file)

                row(nested).focus()
                page.keyboard.press("Tab")
                expect(folder_top_button(row(nested))).to_be_focused()
                page.keyboard.press("Enter")
                top = page.locator("#folder-name")
                expect(top).to_have_attribute("title", str(nested.resolve()))
                expect(top).to_have_accessible_description(str(nested.resolve()))
                assert top.evaluate("node => node.scrollWidth > node.clientWidth")
                expect(heading).to_have_attribute("title", "")
                expect(page.locator("#file-bar")).to_be_hidden()
                copy_with_keyboard(top, nested)

                row(second).press("Enter")
                expect(diff).to_be_enabled()
                diff.press("Enter")
                expect(pane.get_by_role("region", name="変更後")).to_contain_text("Nested working")
                expect(heading).to_have_text(file.name)
                expect(heading).to_have_attribute("title", str(second.resolve()))
                assert heading.evaluate("node => node.scrollWidth > node.clientWidth")
                copy_with_keyboard(row(second), second)
            finally:
                page.close()
