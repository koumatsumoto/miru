"""Right-pane scrollbars stay slim and scrollable in their own scroll containers."""

from base64 import b64decode
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_foreground import foreground


def check_viewer_scrollbars(browser, build, home, env):
    with TemporaryDirectory(prefix="viewer-scrollbars-", dir=home) as directory:
        root = Path(directory)
        portrait = root / "portrait.png"
        portrait.write_bytes(b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAASwAAASwAQAAAABpmkpHAAAARElEQVR4nO3BMQEAAADCoPVPbQsvoA"
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHgYttAAAdHeXWsAAAAA"
            "SUVORK5CYII="
        ))
        markdown = root / "scrollbars.md"
        source = "# Scrollbar example\n\n```\n" + "long source " * 100 + "\n```\n\n"
        source += "".join(f"Paragraph {index}\n\n" for index in range(100))
        markdown.write_text(source, encoding="utf-8")

        def git(*args):
            subprocess.run(
                ["git", "-C", directory, *args], env=env, check=True, capture_output=True,
            )

        git("init", "-q")
        git("add", markdown.name)
        git("-c", "user.name=Miru", "-c", "user.email=miru@example.test", "commit", "-qm", "before")
        markdown.write_text(source.replace("Paragraph 10\n", "Changed paragraph\n"), encoding="utf-8")

        theme_home = root / ".test-home"
        theme_home.mkdir()
        thumb_colors = set()
        with foreground(build, {**env, "HOME": str(theme_home), "USERPROFILE": str(theme_home)}, root, str(root)) as url:
            for theme in ("light", "dark"):
                page = browser.new_page(viewport={"width": 1000, "height": 720}, color_scheme=theme)
                try:
                    page.goto(url)
                    explorer = page.locator("#tree")
                    explorer.get_by_text(portrait.name, exact=True).click()
                    image = page.locator(".image-preview img")
                    expect(image).to_be_visible()
                    for height in (400, 1100):
                        page.set_viewport_size({"width": 1000, "height": height})
                        box = image.evaluate("""async image => {
                            await image.decode();
                            const pane = image.closest("#content");
                            const rect = image.getBoundingClientRect();
                            const bounds = pane.getBoundingClientRect();
                            const style = getComputedStyle(image.parentElement);
                            const room = pane.clientHeight -
                                parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
                            return {
                                expected: Math.min(innerHeight * 0.75, room),
                                fits: pane.scrollHeight === pane.clientHeight &&
                                    pane.scrollWidth === pane.clientWidth &&
                                    rect.top >= bounds.top && rect.bottom <= bounds.bottom,
                                width: rect.width, height: rect.height,
                            };
                        }""")
                        assert box["fits"], (height, box)
                        assert abs(box["height"] - box["expected"]) < 1
                        assert abs(box["width"] - box["height"] / 4) < 1
                    page.set_viewport_size({"width": 1000, "height": 720})
                    explorer.get_by_text(markdown.name, exact=True).click()
                    preview = page.frame_locator("iframe.document-preview")
                    expect(preview.locator("html")).to_have_attribute("data-theme", theme)
                    preview_root = preview.locator("html")
                    fence = preview.locator("pre")
                    thumb = _check_scrollbar(preview_root)
                    assert _check_scrollbar(fence) == thumb
                    thumb_colors.add(thumb)
                    _check_scroll(fence, "Left", "Width")
                    _check_scroll(preview_root, "Top", "Height")

                    # End should reveal the end of the document, not the bottom of a
                    # taller, clipped iframe that requires a second scrollbar.
                    page.set_viewport_size({"width": 1000, "height": 400})
                    preview.get_by_text("Paragraph 0", exact=True).click()
                    page.keyboard.press("Control+End")
                    expect(preview.get_by_text("Paragraph 99", exact=True)).to_be_in_viewport(ratio=1)
                    page.set_viewport_size({"width": 1000, "height": 720})
                    expect(page.locator("#explorer")).to_have_css("scrollbar-width", "none")

                    page.locator("[data-mode=code]").click()
                    pane = page.locator("#content")
                    expect(pane.locator("pre.code")).to_contain_text("Changed paragraph")
                    assert _check_scrollbar(pane) == thumb
                    _check_scroll(pane, "Left", "Width")
                    _check_scroll(pane, "Top", "Height")

                    page.locator("[data-mode=diff]").click()
                    sides = pane.locator(".diff-side")
                    expect(sides.last).to_contain_text("Changed paragraph")
                    for side in (sides.first, sides.last):
                        assert _check_scrollbar(side) == thumb
                        _check_scroll(side, "Left", "Width")
                        _check_scroll(side, "Top", "Height")

                    page.emulate_media(forced_colors="active")
                    assert sides.last.evaluate(
                        "element => getComputedStyle(element, '::-webkit-scrollbar').width"
                    ) == "auto"
                    expect(sides.last).to_have_css("scrollbar-color", "auto")
                    page.emulate_media(forced_colors="none")
                    page.get_by_role("button", name="設定", exact=True).click()
                    settings = page.locator(".settings-content")
                    expect(settings).to_be_visible()
                    assert _check_scrollbar(settings) == thumb
                finally:
                    page.close()
        assert len(thumb_colors) == 2


def _check_scrollbar(locator):
    style = locator.evaluate("""element => {
        const bar = getComputedStyle(element, '::-webkit-scrollbar');
        return {
            width: bar.width, height: bar.height,
            buttons: getComputedStyle(element, '::-webkit-scrollbar-button').display,
            thumb: getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor,
        };
    }""")
    assert style["width"] == style["height"] == "10px", style
    assert style["buttons"] == "none", style
    assert style["thumb"] != "rgba(0, 0, 0, 0)", style
    return style["thumb"]


def _check_scroll(locator, offset, extent):
    assert locator.evaluate("""(element, [offset, extent]) => {
        if (element['scroll' + extent] <= element['client' + extent]) return false;
        element['scroll' + offset] = 30;
        return element['scroll' + offset] > 0;
    }""", [offset, extent]), f"{locator} must scroll along {extent}"
