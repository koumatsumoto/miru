"""Round-trip a copied source range through the actual packaged CLI."""
from contextlib import contextmanager
from pathlib import Path
import re
from subprocess import PIPE, Popen
from tempfile import TemporaryDirectory

from playwright.sync_api import expect


@contextmanager
def foreground(build, env, root, target):
    proc = Popen(
        ["node", str(build / "cli.mjs"), "--foreground", target],
        cwd=root, env=env, stdout=PIPE, stderr=PIPE, text=True,
    )
    try:
        line = proc.stdout.readline()
        origin = re.search(r"http://localhost:\d+", line)
        if not origin:
            raise AssertionError("MIRU did not open the requested file: " + proc.stderr.read())
        yield origin.group()
    finally:
        proc.terminate()
        proc.communicate(timeout=10)


def check_code_location(browser, build, home, env):
    with TemporaryDirectory(prefix="code-location-", dir=home) as folder:
        root = Path(folder)
        source_dir = root / "src"
        source_dir.mkdir()
        filename = "日本 語.ts"
        source = "".join(f"const value{i} = '{i} 🐈';\r\n" for i in range(1, 91))
        (source_dir / filename).write_bytes(source.encode())
        context = browser.new_context(viewport={"width": 1050, "height": 760})
        page = context.new_page()
        try:
            with foreground(build, env, root, ".") as origin:
                context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
                page.goto(origin)
                tree = page.locator("#tree")
                tree.get_by_text("src", exact=True).click()
                tree.get_by_text(filename, exact=True).click()
                gutter = page.locator(".code-range-gutter")
                expect(gutter).to_be_visible()
                code = page.locator("#content .code")
                assert code.text_content() == source
                code.evaluate(
                    "(pre) => pre.closest('#content').scrollTop = parseFloat(getComputedStyle(pre).lineHeight)*35"
                )
                layout = code.evaluate(
                    """pre => ({y:pre.getBoundingClientRect().top,
                    pitch:parseFloat(getComputedStyle(pre).lineHeight),
                    pad:parseFloat(getComputedStyle(pre).paddingTop)})"""
                )
                box = gutter.bounding_box()
                x = box["x"] + box["width"] / 2
                def y(line):
                    return layout["y"] + layout["pad"] + layout["pitch"] * (line - 0.5)

                # Reverse drag, then click inside it; the order is always inclusive.
                page.mouse.move(x, y(43))
                page.mouse.down()
                page.mouse.move(x, y(39), steps=4)
                page.mouse.up()
                expect(gutter.locator(".code-range-status")).to_have_text("39〜43行を選択")
                assert page.locator(".code-range-view").evaluate(
                    "el => parseFloat(el.style.getPropertyValue('--code-range-size')) > 0"
                )
                page.mouse.click(x, y(40), button="right")
                page.get_by_role("menuitem", name="行の範囲をコピー", exact=True).click()
                reference = page.evaluate("navigator.clipboard.readText()")
                assert reference == f"src/{filename}:39-43"

                page.mouse.click(x, y(45), button="right")
                page.get_by_role("menuitem", name="行をコピー", exact=True).click()
                assert page.evaluate("navigator.clipboard.readText()") == f"src/{filename}:45"

            with foreground(build, env, root, reference) as origin:
                page.goto(origin)
                expect(page.locator("#file-name")).to_have_text(filename)
                expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(page.locator(".code-range-status")).to_have_text("39〜43行を選択")
                assert page.locator("#content").evaluate("el => el.scrollTop > 0")
                assert page.locator("#content .code").text_content() == source
                page.reload()
                expect(page.locator(".code-range-gutter")).to_be_visible()
                expect(page.locator(".code-range-status")).to_have_text("")
        finally:
            context.close()
