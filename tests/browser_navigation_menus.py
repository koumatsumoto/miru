"""The Explorer and line-gutter menus retain their focused command on window resize."""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_foreground import foreground


def check_navigation_menus(browser, build, home, env):
    with TemporaryDirectory(prefix="navigation-menu-", dir=home) as directory:
        root = Path(directory)
        name = "resize.txt"
        (root / name).write_text("one row\n" * 100, encoding="utf-8")
        with foreground(build, env, root, name) as url:
            page = browser.new_page(viewport={"width": 1050, "height": 720})
            try:
                page.goto(url)
                tree_file = page.locator("#tree").get_by_role("button", name=name, exact=True)
                tree_file.press("Shift+F10")
                file_menu = page.get_by_role("menu", name="ファイルの操作")
                _resize_with_focus(page, file_menu, tree_file, "ファイルを削除")

                gutter = page.get_by_role("group", name="コードの行番号")
                box = gutter.bounding_box()
                pane = page.locator("#content").bounding_box()
                page.mouse.click(box["x"] + box["width"] / 2, pane["y"] + pane["height"] - 50, button="right")
                line_menu = page.get_by_role("menu", name="行の操作")
                status = gutter.locator(".code-range-status")
                selected = status.text_content()
                assert selected.endswith("行を選択")
                _resize_with_focus(page, line_menu, gutter, "行の内容をコピー")
                expect(status).to_have_text(selected)
            finally:
                page.close()


def _resize_with_focus(page, menu, trigger, last_label):
    before = menu.bounding_box()
    viewport = page.viewport_size
    # The original menu would be clipped, but the new viewport can still fit it whole.
    height = int(before["y"] + before["height"] - 30)
    assert before["height"] + 8 <= height < viewport["height"]
    page.keyboard.press("End")
    last = menu.get_by_role("menuitem", name=last_label, exact=True)
    expect(last).to_be_focused()
    page.set_viewport_size({**viewport, "height": height})
    expect(menu).to_be_in_viewport(ratio=1)
    expect(last).to_be_focused()
    page.set_viewport_size(viewport)
    page.wait_for_function(
        "([menu, y]) => Math.abs(menu.getBoundingClientRect().top - y) < 1",
        arg=[menu.element_handle(), before["y"]],
    )
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(trigger).to_be_focused()
