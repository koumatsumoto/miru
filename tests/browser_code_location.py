"""Round-trip a copied source range through the actual packaged CLI."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_foreground import foreground


def check_code_location(browser, build, home, env):
    with TemporaryDirectory(prefix="code-location-", dir=home) as folder:
        root = Path(folder)
        source_dir = root / "src"
        source_dir.mkdir()
        filename = "日本 語.ts"
        source = "".join(f"const value{i} = '{i} 🐈';\r\n" for i in range(1, 501))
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
                page.get_by_role("menuitem", name="行のパスをコピー", exact=True).click()
                reference = page.evaluate("navigator.clipboard.readText()")
                assert reference == f"src/{filename}:39-43"

                page.mouse.click(x, y(45), button="right")
                page.get_by_role("menuitem", name="行のパスをコピー", exact=True).click()
                assert page.evaluate("navigator.clipboard.readText()") == f"src/{filename}:45"

            # A same-named sibling makes a wrong reference observable, not just missing.
            (root / filename).write_text("other file\n" * 500)
            alternate = "another.ts"
            alternate_source = "// another file\n" * 60
            (source_dir / alternate).write_text(alternate_source, encoding="utf-8")
            with foreground(build, env, root, reference) as origin:
                context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
                page.goto(origin)
                expect(page.locator("#file-name")).to_have_text(filename)
                expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(page.locator(".code-range-status")).to_have_text("39〜43行を選択")
                assert page.locator("#content").evaluate("el => el.scrollTop > 0")
                assert page.locator("#content .code").text_content() == source
                # Direct-file launch makes its parent the top, not the caller's cwd.
                gutter = page.locator(".code-range-gutter")
                gutter.press("Shift+F10")
                page.get_by_role("menuitem", name="行のパスをコピー", exact=True).click()
                direct_reference = page.evaluate("navigator.clipboard.readText()")
                assert direct_reference == f"{filename}:39-43"

                # The new selection belongs to this tab, not to the initial CLI
                # launch. The launch's one-shot range must not follow it on Back.
                page.locator("#tree").get_by_text(alternate, exact=True).click()
                expect(page.locator("#content .code")).to_have_text(alternate_source)
                expect(page.locator(".code-range-status")).to_have_text("")
                page.goto("about:blank")
                other = context.new_page()
                try:
                    other.goto(origin)
                    expect(other.locator("#file-name")).to_have_text(filename)
                    other_range = other.locator(".code-range-status")
                    # Opening the same foreground URL again cannot replay the CLI range.
                    expect(other_range).to_have_text("")
                    other_gutter = other.locator(".code-range-gutter")
                    other_gutter.press("Home")
                    other_gutter.press("Shift+ArrowDown")
                    expect(other_range).to_have_text("1〜2行を選択")
                    page.go_back()
                    expect(page.locator("#file-name")).to_have_text(alternate)
                    expect(page.locator("#content .code")).to_have_text(alternate_source)
                    expect(page.locator(".code-range-status")).to_have_text("")
                    expect(other_range).to_have_text("1〜2行を選択")
                    other.reload()
                    expect(other.locator("#file-name")).to_have_text(filename)
                    expect(other_range).to_have_text("")
                finally:
                    other.close()

            with foreground(build, env, source_dir, direct_reference) as origin:
                page.goto(origin)
                expect(page.locator(".code-range-status")).to_have_text("39〜43行を選択")
                assert page.locator("#content .code").text_content() == source

            with foreground(build, env, root, "src") as origin:
                context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
                page.goto(origin)
                page.locator("#tree").get_by_text(filename, exact=True).click()
                gutter = page.locator(".code-range-gutter")
                gutter.press("Home")
                gutter.press("Shift+ArrowDown")
                gutter.press("Shift+F10")
                page.get_by_role("menuitem", name="行のパスをコピー", exact=True).click()
                assert page.evaluate("navigator.clipboard.readText()") == f"{filename}:1-2"

            # A terminal CRLF opens a real empty last line, not the line after it.
            for requested, inside in ((501, True), (502, False)):
                with foreground(build, env, root, f"src/{filename}:{requested}") as origin:
                    page.goto(origin)
                    gutter = page.get_by_role("group", name="コードの行番号")
                    expect(gutter).to_be_visible()
                    expect(gutter.locator(".code-range-status")).to_have_text(
                        "501行を選択" if inside else ""
                    )
                    expect(page.locator("#status")).to_have_text(
                        "" if inside else "指定された行はファイルの範囲外です。"
                    )

            # A launch can finish reading while Settings is covering the code.
            # Apply its deep location when the code has a viewport, not while hidden.
            with foreground(build, env, root, f"src/{filename}:420-423") as origin:
                endpoint = origin + "/api"
                pending = []

                def is_read(request):
                    return request.url == endpoint and (request.post_data_json or {}).get("op") == "read"

                def hold_read(route):
                    if is_read(route.request):
                        pending.append(route)
                    else:
                        route.continue_()

                pane = page.locator("#content")
                selection = pane.locator(".code-range-status")
                code = pane.locator(".code.syntax-highlighted")
                settings = page.locator("#settings-toggle")
                close = page.get_by_role("button", name="設定を閉じる", exact=True)
                line_visible = (
                    "line => document.querySelector('.code-range-numbers')?.textContent"
                    ".split(String.fromCharCode(10)).includes(String(line))"
                )
                page.route(endpoint, hold_read)
                try:
                    with page.expect_request(is_read):
                        page.goto(origin)
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    settings.click()
                    expect(page.locator("#file-pane")).to_be_hidden()
                    assert len(pending) == 1
                    pending.pop().continue_()
                    expect(selection).to_have_text("420〜423行を選択")
                    expect(pane).not_to_have_attribute("aria-busy", "true")
                finally:
                    for route in pending:
                        route.continue_()
                    page.unroute(endpoint, hold_read)
                close.click()
                page.wait_for_function(line_visible, arg=420)
                assert pane.evaluate("el => el.scrollTop > 0")
                assert code.text_content() == source

                pane.evaluate("el => { el.scrollTop = 0; }")
                page.wait_for_function(line_visible, arg=1)
                terminal_label = pane.locator(".code-range-numbers").text_content().splitlines()[-1]
                settings.click()
                expect(page.locator("#file-pane")).to_be_hidden()
                # Require fresh gutter labels after reopening, not the ones already at the top.
                page.set_viewport_size({"width": 1050, "height": 640})
                close.click()
                page.wait_for_function(
                    """previous => {
                        const labels = document.querySelector(".code-range-numbers")
                            ?.textContent.split(String.fromCharCode(10));
                        return labels?.[0] === "1" && labels.at(-1) !== previous;
                    }""",
                    arg=terminal_label,
                )
                assert pane.evaluate("el => el.scrollTop") == 0
                expect(selection).to_have_text("420〜423行を選択")

                page.reload()
                expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(selection).to_have_text("")
                assert code.text_content() == source

            # A CLI reference must be visible before optional coloring, and choosing
            # the already-active Code mode must not restart it at line one.
            with foreground(build, env, root, f"src/{filename}:420-423") as origin:
                context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
                workers = "**/assets/reading-worker-*.js"
                requests = []
                held_workers = []

                def hold_first_worker(route):
                    requests.append(route.request)
                    if len(requests) == 1:
                        held_workers.append(route)
                    else:
                        route.continue_()

                context.route(workers, hold_first_worker)
                try:
                    with page.expect_request(workers):
                        page.goto(origin, wait_until="domcontentloaded")
                    code_mode = page.get_by_role("button", name="コード", exact=True)
                    expect(code_mode).to_have_attribute("aria-pressed", "true")
                    expect(selection).to_have_text("420〜423行を選択")
                    expect(pane).not_to_have_attribute("aria-busy", "true")
                    page.wait_for_function(line_visible, arg=420)
                    assert pane.locator("pre.code").text_content() == source
                    expect(code).to_have_count(0)
                    code_mode.press("Enter")
                    assert len(held_workers) == 1
                    held_workers.pop().continue_()
                    expect(code).to_be_visible()
                    expect(selection).to_have_text("420〜423行を選択")
                    page.wait_for_function(line_visible, arg=420)
                    assert len(requests) == 1
                    assert code.text_content() == source

                    gutter = page.get_by_role("group", name="コードの行番号")
                    gutter.press("Shift+ArrowDown")
                    expect(selection).to_have_text("421〜423行を選択")
                    gutter.press("Shift+F10")
                    copy = page.get_by_role("menuitem", name="行の内容をコピー", exact=True)
                    page.keyboard.press("End")
                    expect(copy).to_be_focused()
                    page.keyboard.press("Enter")
                    expect(page.locator("#status")).to_have_text("行の内容をコピーしました。")
                    raw = "\n".join(source.splitlines()[420:423])
                    assert page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n") == raw
                    expect(gutter).to_be_focused()
                finally:
                    context.unroute(workers, hold_first_worker)
        finally:
            context.close()

        with foreground(build, env, source_dir, ".") as origin:
            check_code_menu_across_tabs(browser, origin, filename, alternate)
        _check_markdown_source_position(browser, build, root, env)
        if os.name == "posix":
            check_posix_location_with_colons(browser, build, root, env)


def _check_markdown_source_position(browser, build, root, env):
    note = root / "ノート.md"
    alternate = root / "本文.txt"
    alternate.write_text("別のファイル", encoding="utf-8")
    note.write_text(
        "# 調査ノート\n" + "".join(f"{i} 行 " + "本文 " * 120 + "\n" for i in range(2, 90)),
        encoding="utf-8",
    )
    with foreground(build, env, root, f"{note.name}:47-49") as origin:
        context = browser.new_context(viewport={"width": 1050, "height": 760})
        page = context.new_page()
        try:
            page.goto(origin)
            region = page.locator("#content")
            selection = region.locator(".code-range-status")
            code, preview = (page.locator(f"[data-mode={mode}]") for mode in ("code", "preview"))
            expect(selection).to_have_text("47〜49行を選択")
            position = region.evaluate("el => { el.scrollLeft = 110; return [el.scrollLeft, el.scrollTop]; }")
            assert min(position) > 0
            preview.press("Enter")
            expect(page.frame_locator("iframe.document-preview").locator("h1")).to_have_text("調査ノート")
            code.press("Enter")
            expect(selection).to_have_text("47〜49行を選択")
            assert region.evaluate("el => [el.scrollLeft, el.scrollTop]") == position
            # The restored active end continues a reverse selection correctly.
            region.locator(".code-range-gutter").press("Shift+ArrowDown")
            expect(selection).to_have_text("48〜49行を選択")

            # A different file read while the source is parked starts at its own beginning.
            preview.press("Enter")
            expect(page.frame_locator("iframe.document-preview").locator("h1")).to_have_text("調査ノート")
            page.locator("#tree").get_by_role("button", name=alternate.name, exact=True).press("Enter")
            expect(region.locator("pre.code")).to_have_text("別のファイル")
            expect(selection).to_be_empty()
            assert region.evaluate("el => [el.scrollLeft, el.scrollTop]") == [0, 0]
        finally:
            context.close()


def check_posix_location_with_colons(browser, build, root, env):
    folder = root / "年度:2026"
    folder.mkdir()
    filename = "報告:42"
    source = "発行\n売上\n利益\n"
    (folder / filename).write_text(source, encoding="utf-8")
    (folder / "報告").write_text("同じ接頭名の別の本文\n" * 42, encoding="utf-8")
    (root / filename).write_text("別のトップにある同名ファイル\n", encoding="utf-8")
    context = browser.new_context(viewport={"width": 1050, "height": 760})
    page = context.new_page()
    try:
        with foreground(build, env, root, f"./{folder.name}/.") as origin:
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
            page.goto(origin)
            expect(page.locator("#folder-name")).to_have_attribute("title", str(folder))
            page.locator("#tree").get_by_text(filename, exact=True).click()
            gutter = page.get_by_role("group", name="コードの行番号")
            for key in ("Home", "ArrowDown", "Shift+ArrowDown", "Shift+F10"):
                gutter.press(key)
            page.get_by_role("menuitem", name="行のパスをコピー", exact=True).click()
            reference = page.evaluate("navigator.clipboard.readText()")
            assert reference == f"{filename}:2-3"

        with foreground(build, env, root, f"./{folder.name}/{reference}") as origin:
            page.goto(origin)
            expect(page.locator("#folder-name")).to_have_attribute("title", str(folder))
            expect(page.locator("#file-name")).to_have_text(filename)
            expect(page.locator(".code-range-status")).to_have_text("2〜3行を選択")
            assert page.locator("#content .code").text_content() == source
    finally:
        context.close()


def check_code_menu_across_tabs(browser, origin, filename, alternate):
    context = browser.new_context(viewport={"width": 1050, "height": 760})
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
    first, second = context.new_page(), context.new_page()
    try:
        for page, name, keys, expected in (
            (first, filename, ("Home", "ArrowDown", "Shift+ArrowDown"), "2〜3行を選択"),
            (second, alternate, ("End", "Shift+ArrowUp"), "60〜61行を選択"),
        ):
            page.goto(origin)
            tree = page.get_by_role("navigation", name="ファイルツリー")
            tree.get_by_role("button", name=name, exact=True).click()
            gutter = page.get_by_role("group", name="コードの行番号")
            for key in keys:
                gutter.press(key)
            expect(gutter.locator(".code-range-status")).to_have_text(expected)

        first_gutter = first.get_by_role("group", name="コードの行番号")
        first_menu = first.get_by_role("menu", name="行の操作")
        first_path = first_menu.get_by_role("menuitem", name="行のパスをコピー")
        # Tab in either direction continues from the originating gutter,
        # just as it does with no menu open.
        for direction, target in (
            ("Tab", first.get_by_role("button", name="設定", exact=True)),
            ("Shift+Tab", first.get_by_role("region", name="ファイルの内容")),
        ):
            first_gutter.press(direction)
            expect(target).to_be_focused()
            first_gutter.press("Shift+F10")
            expect(first_path).to_be_focused()
            first.keyboard.press(direction)
            expect(target).to_be_focused()
            expect(first_menu).to_have_count(0)
            expect(first_gutter.locator(".code-range-status")).to_have_text("2〜3行を選択")

        # Use a delayed Clipboard failure in one page, then perform a real
        # successful copy in another page and replace the first page's gutter.
        first.evaluate("""() => {
          navigator.clipboard.writeText = value => new Promise((_resolve, reject) => {
            window.pendingSourceCopy = { value, fail: () => reject(new Error("copy failed")) };
          });
        }""")
        first_gutter.press("Shift+F10")
        first.keyboard.press("Enter")
        assert first.evaluate("pendingSourceCopy.value") == f"{filename}:2-3"
        expect(first_gutter).to_be_focused()

        second_gutter = second.get_by_role("group", name="コードの行番号")
        second_gutter.press("Shift+F10")
        second.keyboard.press("Enter")
        expected = f"{alternate}:60-61"
        assert second.evaluate("navigator.clipboard.readText()") == expected
        copied = "閲覧トップからの相対パスと行番号をコピーしました。"
        expect(second.locator("#status")).to_have_text(copied)
        expect(second_gutter).to_be_focused()

        first.get_by_role("navigation", name="ファイルツリー").get_by_role(
            "button", name=alternate, exact=True
        ).press("Enter")
        expect(first.locator("#file-name")).to_have_text(alternate)
        expect(first_gutter.locator(".code-range-status")).to_have_text("")
        first_gutter.press("Home")
        first.evaluate("""async () => {
          pendingSourceCopy.fail();
          await new Promise(requestAnimationFrame);
        }""")
        expect(first.locator("#status")).to_have_text("")
        expect(first_gutter).to_be_focused()
        expect(first_gutter.locator(".code-range-status")).to_have_text("1行を選択")
        expect(second.locator("#status")).to_have_text(copied)
        expect(second_gutter.locator(".code-range-status")).to_have_text("60〜61行を選択")
        assert second.evaluate("navigator.clipboard.readText()") == expected
    finally:
        context.close()
