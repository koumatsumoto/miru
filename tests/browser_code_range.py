"""Source line selection remains bounded and independent of native text selection."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_first_code_line(page, code):
    header = page.locator("#file-bar").bounding_box()
    first_top = code.bounding_box()["y"] + 8
    header_bottom = header["y"] + header["height"]
    assert abs(first_top - header_bottom - 8) < 1
    expect(code).to_have_css("padding-top", "8px")
    return first_top


def check_edge_drag(page, pane, gutter, pitch):
    box = pane.bounding_box()
    gb = gutter.bounding_box()
    x = gb["x"] + gb["width"] / 2
    top, bottom = box["y"], box["y"] + box["height"]
    scroll = lambda: pane.evaluate("el => el.scrollTop")
    page.mouse.move(x, top + pitch * 2.5)
    page.mouse.down()
    try:
        # The actual button remains down without wheel input or further pointer movement.
        page.mouse.move(x, bottom + 4)
        page.wait_for_function("el => el.scrollTop >= 96", arg=pane.element_handle(), timeout=3000)
        anchor, last = gutter.locator(".code-range-status").text_content().removesuffix("行を選択").split("〜")
        page.mouse.move(x, top - 4)
        page.wait_for_function("el => el.scrollTop === 0", arg=pane.element_handle(), timeout=3000)
        expect(gutter.locator(".code-range-status")).to_have_text(f"1〜{anchor}行を選択")
        assert int(last) > box["height"] / pitch
        # Leaving the browser is not an invitation to keep scrolling the file.
        page.mouse.move(x, page.viewport_size["height"] + 10)
        page.wait_for_timeout(150)
        assert scroll() == 0
        page.mouse.move(x, bottom + 4)
        page.wait_for_function("el => el.scrollTop >= 48", arg=pane.element_handle(), timeout=3000)
    finally:
        page.mouse.up()
    after = scroll()
    page.wait_for_timeout(150)
    assert scroll() == after
    gutter.press("Home")
    assert scroll() == 0


def check_code_ranges(browser, url, home):
    with TemporaryDirectory(prefix="code-gutter-", dir=home) as directory:
        root = Path(directory)
        lines = 60_000
        source = "first " + "wide " * 260 + "\r\n" + "".join(
            f"source row {line}\r\n" for line in range(2, lines + 1)
        )
        (root / "wide.txt").write_bytes(source.encode())
        (root / "blank.txt").touch()
        (root / "without-gutter.txt").write_text("No line numbers\n", encoding="utf-8")
        highlighted = 'const n = 1;\r\n\tconst 名 = "青🪐";  \r\n// e\u0301'
        (root / "highlighted.ts").write_bytes(highlighted.encode())
        context = browser.new_context(viewport={"width": 1050, "height": 720})
        context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
        page = context.new_page()
        try:
            page.goto(url)
            tree = page.locator("#tree")
            tree.get_by_text(root.name, exact=True).hover()
            folder_top_button(tree.get_by_role("button", name=root.name, exact=True)).click()
            tree.get_by_text("wide.txt", exact=True).click()
            pane = page.locator("#content")
            code = pane.locator("pre.code")
            gutter = page.get_by_role("group", name="コードの行番号")
            numbers = gutter.locator(".code-range-numbers")
            selection = gutter.locator(".code-range-status")
            menu = page.get_by_role("menu", name="行の操作")
            expect(gutter).to_be_visible()
            assert code.text_content() == source
            primer_mono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'
            expect(code).to_have_css("font-family", primer_mono)
            expect(numbers).to_have_css("font-family", primer_mono)
            first_top = check_first_code_line(page, code)
            expect(code).to_have_css("line-height", "24px")
            assert abs(numbers.bounding_box()["y"] - first_top) < 1

            # Click just inside each line so the hit area must move with the inset.
            gutter_box = gutter.bounding_box()
            x = gutter_box["x"] + gutter_box["width"] / 2
            page.mouse.click(x, first_top + 1)
            expect(selection).to_have_text("1行を選択")
            page.mouse.click(x, first_top + 25)
            expect(selection).to_have_text("2行を選択")

            reads = []
            def record_read(request):
                if request.url == url + "/api" and (request.post_data_json or {}).get("op") == "read":
                    reads.append(request)

            page.on("request", record_read)
            code_mode = page.locator("[data-mode=code]")
            # Plain text already has Code active. Choosing it saves the preference without reading again.
            code_mode.click()
            expect(code_mode).to_have_attribute("aria-pressed", "true")
            expect(gutter).to_be_visible()
            assert not reads

            gutter.focus()
            gutter.press("End")
            expect(selection).to_have_text(f"{lines + 1}行を選択")
            page.wait_for_function(
                r"""last => document.querySelector('.code-range-numbers').textContent
                    .endsWith('\n' + last)""",
                arg=lines + 1,
            )
            scroll = pane.evaluate("el => ({left:el.scrollLeft, top:el.scrollTop, height:el.clientHeight})")
            assert scroll["top"] > 1_000_000
            pitch = code.evaluate("pre => parseFloat(getComputedStyle(pre).lineHeight)")
            assert len(numbers.text_content().splitlines()) <= scroll["height"] / pitch + 5
            assert scroll["top"] + scroll["height"] == 8 + (lines + 1) * pitch
            assert pane.evaluate("el => el.scrollHeight") == 8 + (lines + 1) * pitch + 24

            left = gutter.bounding_box()["x"]
            pane.evaluate("el => {el.scrollLeft=600}")
            assert pane.evaluate("el => el.scrollLeft") > 0
            assert gutter.bounding_box()["x"] == left

            gutter.press("Shift+ArrowUp")
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")
            code_mode.click()
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")
            assert not reads

            page.locator("#tree-filter-toggle").click()
            query = page.locator("#tree-query")
            query.fill("blank")
            expect(tree.get_by_text("wide.txt", exact=True)).to_have_count(0)
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")
            query.fill("")
            expect(tree.get_by_text("wide.txt", exact=True)).to_be_visible()
            assert not reads

            # Creating a sibling keeps the reading position and source selection.
            position = pane.evaluate("el => { el.scrollTo(85, 740); return [el.scrollLeft, el.scrollTop]; }")
            assert 0 < position[0] and 0 < position[1] < 1000
            pending = []
            endpoint = url + "/api"
            def hold_read(route):
                if route.request.post_data_json.get("op") == "read":
                    pending.append(route)
                else:
                    route.continue_()
            page.route(endpoint, hold_read)
            try:
                page.locator("#folder-name").click(button="right")
                with page.expect_request(lambda r: r.url == endpoint and r.post_data_json.get("op") == "read"):
                    page.once("dialog", lambda dialog: dialog.accept("new-sibling.txt"))
                    page.get_by_role("menuitem", name="ファイルを追加", exact=True).click()
                expect(pane).to_have_attribute("aria-busy", "true")
                expect(pane.locator(".code-range-view")).to_have_js_property("inert", True)
                # Deliberately hold past the skeleton's delay; do not replace the old geometry.
                page.wait_for_timeout(250)
                assert pane.evaluate("el => [el.scrollLeft, el.scrollTop]") == position
                assert len(pending) == 1
                pending.pop().continue_()
                expect(pane).not_to_have_attribute("aria-busy", "true")
                expect(pane.locator(".code-range-view")).to_have_js_property("inert", False)
                assert pane.evaluate("el => [el.scrollLeft, el.scrollTop]") == position
            finally:
                page.unroute(endpoint, hold_read)
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(code_mode).to_have_attribute("aria-pressed", "true")
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")
            assert len(reads) == 1
            page.remove_listener("request", record_read)

            # The active (lower-numbered) endpoint still extends in the same direction.
            gutter.press("Shift+ArrowUp")
            expect(selection).to_have_text(f"{lines - 1}〜{lines + 1}行を選択")
            gutter.press("Shift+ArrowDown")
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")
            gutter.press("Shift+F10")
            copy = menu.get_by_role("menuitem", name="行のパスをコピー", exact=True)
            expect(copy).to_be_focused()
            expect(menu.get_by_role("menuitem")).to_have_count(2)
            page.keyboard.press("Escape")
            expect(menu).to_be_hidden()
            expect(gutter).to_be_focused()
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")

            # The two selection layers both use system Highlight in forced colors,
            # regardless of the base light/dark CSS selector.
            code_highlight = pane.locator(".code-range-view > .code-range-highlight")
            gutter_highlight = gutter.locator(".code-range-highlight")
            root_theme = page.locator("html")
            original_theme = root_theme.get_attribute("data-theme")
            assert original_theme in ("light", "dark")
            page.emulate_media(forced_colors="active")
            for theme in ("light", "dark"):
                root_theme.evaluate("(element, theme) => { element.dataset.theme = theme; }", theme)
                system_shadow = gutter_highlight.evaluate("element => getComputedStyle(element).boxShadow")
                assert "inset" in system_shadow
                expect(code_highlight).to_have_css("background-color", "rgba(0, 0, 0, 0)")
                expect(code_highlight).to_have_css("box-shadow", system_shadow)
            root_theme.evaluate("(element, theme) => { element.dataset.theme = theme; }", original_theme)
            page.emulate_media(forced_colors="none")

            page.evaluate(
                """async () => {
                  await navigator.clipboard.writeText('unchanged');
                  window.writeWithoutOverride = navigator.clipboard.writeText.bind(navigator.clipboard);
                  navigator.clipboard.writeText = () => Promise.reject(new Error('test rejection'));
                }"""
            )
            gutter.press("Shift+F10")
            copy.click()
            expect(page.locator("#status")).to_have_text("行の参照をコピーできませんでした。ブラウザーのクリップボード設定を確認してください。")
            assert page.evaluate("navigator.clipboard.readText()") == "unchanged"
            expect(selection).to_have_text(f"{lines}〜{lines + 1}行を選択")

            # A delayed result for an earlier selection must not replace the
            # status of the newer copy while the same source file stays open.
            page.evaluate("""() => {
              window.lineCopies = [];
              navigator.clipboard.writeText = value => new Promise((resolve, reject) => {
                window.lineCopies.push({value, resolve, reject});
              });
            }""")
            gutter.press("Shift+F10")
            copy.click()
            gutter.press("Shift+ArrowUp")
            expect(selection).to_have_text(f"{lines - 1}〜{lines + 1}行を選択")
            gutter.press("Shift+F10")
            copy.click()
            assert page.evaluate("window.lineCopies.map(item => item.value)") == [
                f"wide.txt:{lines}-{lines + 1}",
                f"wide.txt:{lines - 1}-{lines + 1}",
            ]
            page.evaluate("""async () => {
              const latest = window.lineCopies[1];
              await window.writeWithoutOverride(latest.value);
              latest.resolve();
            }""")
            expect(page.locator("#status")).to_have_text("閲覧トップからの相対パスと行番号をコピーしました。")
            page.evaluate("""async () => {
              window.lineCopies[0].reject(new Error('earlier copy was rejected'));
              await new Promise(requestAnimationFrame);
            }""")
            expect(page.locator("#status")).to_have_text("閲覧トップからの相対パスと行番号をコピーしました。")
            assert page.evaluate("navigator.clipboard.readText()") == f"wide.txt:{lines - 1}-{lines + 1}"
            expect(gutter).to_be_focused()

            pane.evaluate("el => {el.scrollLeft=0}")
            gutter.press("Home")
            assert pane.evaluate("el => el.scrollTop") == 0
            check_edge_drag(page, pane, gutter, pitch)
            page.evaluate(
                """() => {
                   navigator.clipboard.writeText = window.writeWithoutOverride;
                   document.querySelector('#content pre.code').addEventListener(
                     'contextmenu', event => queueMicrotask(() => {
                       window.codeUsedNativeMenu = !event.defaultPrevented;
                     })
                   );
                 }"""
            )
            def first_text_position():
                return code.evaluate(
                    """pre => {
                      const range = document.createRange();
                      range.setStart(pre.firstChild, 0);
                      range.setEnd(pre.firstChild, 1);
                      const rect = range.getBoundingClientRect();
                      return [rect.left + 1, (rect.top + rect.bottom) / 2];
                    }"""
                )

            page.mouse.click(*first_text_position(), button="right")
            assert page.evaluate("window.codeUsedNativeMenu") is True
            expect(menu).to_be_hidden()
            page.keyboard.press("Escape")
            x, y = first_text_position()
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 83, y, steps=5)
            page.mouse.up()
            native = page.evaluate("window.getSelection().toString()")
            assert native.startswith("first wide"), native
            page.keyboard.press("Control+C")
            page.wait_for_function("(value) => navigator.clipboard.readText().then(text => text === value)",
                                   arg=native)

            gutter.focus()
            gutter.press("Shift+F10")
            expect(menu).to_be_visible()
            tree.get_by_text("blank.txt", exact=True).click()
            expect(menu).to_be_hidden()
            expect(numbers).to_have_text("1")
            expect(selection).to_have_text("")

            # Real text spans must not inject gutters or drop cross-line whitespace on copy.
            tree.get_by_text("highlighted.ts", exact=True).click()
            expect(code.locator("span").first).to_be_visible()
            copy_contents = menu.get_by_role("menuitem", name="行の内容をコピー", exact=True)
            x, second_y, third_y = code.evaluate("""pre => {
              const style = getComputedStyle(pre);
              const firstY = pre.getBoundingClientRect().top + parseFloat(style.paddingTop);
              const pitch = parseFloat(style.lineHeight);
              return [pre.getBoundingClientRect().left - 10, firstY + 1.5 * pitch, firstY + 2.5 * pitch];
            }""")
            page.mouse.click(x, second_y)
            expect(selection).to_have_text("2行を選択")
            page.mouse.down()
            expect(selection).to_have_text("2行を選択")
            page.mouse.up()
            expect(selection).to_have_text("")
            page.mouse.click(x, second_y, button="right")
            expect(selection).to_have_text("2行を選択")
            expect(copy).to_be_focused()
            page.keyboard.press("ArrowUp")
            expect(copy_contents).to_be_focused()
            page.keyboard.press("Home")
            expect(copy).to_be_focused()
            page.keyboard.press("ArrowDown")
            expect(copy_contents).to_be_focused()
            page.keyboard.press("Enter")
            expect(page.locator("#status")).to_have_text("行の内容をコピーしました。")
            assert page.evaluate("navigator.clipboard.readText()") == '\tconst 名 = "青🪐";  '
            expect(gutter).to_be_focused()

            # Shift-clicking the same line keeps the selection. Dragging from that line extends it.
            page.keyboard.down("Shift")
            page.mouse.click(x, second_y)
            page.keyboard.up("Shift")
            expect(selection).to_have_text("2行を選択")
            page.mouse.down()
            page.mouse.move(x, third_y)
            page.mouse.up()
            expect(selection).to_have_text("2〜3行を選択")

            # The reverse range keeps the original line order and whitespace.
            page.mouse.click(x, third_y)
            page.keyboard.down("Shift")
            page.mouse.click(x, second_y)
            page.keyboard.up("Shift")
            expect(selection).to_have_text("2〜3行を選択")
            page.mouse.click(x, second_y, button="right")
            expect(selection).to_have_text("2〜3行を選択")
            page.keyboard.press("End")
            expect(copy_contents).to_be_focused()
            page.keyboard.press("Enter")
            expect(page.locator("#status")).to_have_text("行の内容をコピーしました。")
            assert page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n") == (
                '\tconst 名 = "青🪐";  \n// e\u0301'
            )

            code.evaluate("""pre => {
              const range = document.createRange();
              range.selectNodeContents(pre);
              window.getSelection().removeAllRanges();
              window.getSelection().addRange(range);
            }""")
            page.keyboard.press("ControlOrMeta+c")
            # The OS clipboard may normalize newlines, not tabs, trailing spaces or Unicode.
            page.wait_for_function(
                r"""text => navigator.clipboard.readText().then(value => value.replace(/\r\n/g, "\n") === text)""",
                arg=highlighted.replace("\r\n", "\n"),
            )

            def read_without_relative_path(route):
                if (route.request.post_data_json or {}).get("op") != "read":
                    route.continue_()
                    return
                response = route.fetch()
                payload = response.json()
                payload.pop("relativePath")
                route.fulfill(response=response, json=payload)

            # Source responses without a relative path render without line numbers.
            page.route(endpoint, read_without_relative_path)
            tree.get_by_text("without-gutter.txt", exact=True).click()
            expect(code).to_have_text("No line numbers")
            expect(gutter).to_have_count(0)
            check_first_code_line(page, code)
        finally:
            context.close()
    _check_read_position_on_same_file_retry(browser, url, home)


def _check_read_position_on_same_file_retry(browser, url, home):
    with TemporaryDirectory(prefix="retry-source-range-", dir=home) as directory:
        root = Path(directory)
        target = root / "source.txt"
        alternate = root / "alternate.txt"
        source = "wide " * 400 + "\n" + "".join(f"line {n}\n" for n in range(2, 112))
        for file in (target, alternate):
            file.write_text(source, encoding="utf-8")
        page = browser.new_page(viewport={"width": 1024, "height": 720})
        endpoint = url + "/api"
        body = page.locator("body")
        pane = page.locator("#content")
        code = pane.locator("pre.code")
        gutter = page.get_by_role("group", name="コードの行番号")
        selection = gutter.locator(".code-range-status")
        top = page.locator("#folder-name")
        tree = page.locator("#tree")

        def open_source(file):
            tree.get_by_role("button", name=file.name, exact=True).press("Enter")
            expect(page.locator("#file-name")).to_have_text(file.name)
            expect(pane).not_to_have_attribute("aria-busy", "true")
            assert code.text_content() == source

        def is_read(request):
            return request.url == endpoint and (request.post_data_json or {}).get("op") == "read"

        def create_sibling(name):
            top.press("Shift+F10")
            page.once("dialog", lambda dialog: dialog.accept(name))
            with page.expect_request(is_read):
                page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")

        def scroll():
            return pane.evaluate("el => [el.scrollLeft, el.scrollTop]")

        try:
            page.goto(url)
            expect(body).to_have_attribute("aria-busy", "false")
            folder = tree.get_by_role("button", name=root.name, exact=True)
            folder.focus()
            folder_top_button(folder).press("Enter")
            expect(top).to_have_text(root.name)
            expect(body).to_have_attribute("aria-busy", "false")

            for select_another_file, staged in ((False, False), (True, False), (False, True)):
                if staged:
                    subprocess.run(["git", "init", "-q", str(root)], check=True, capture_output=True)
                    subprocess.run(["git", "-C", str(root), "add", "--", target.name], check=True, capture_output=True)
                open_source(target)
                if staged:
                    # Store the real Code choice rather than the default Preview fallback.
                    page.locator("[data-mode=code]").press("Enter")
                gutter.press("End")
                gutter.press("Shift+ArrowUp")
                expect(selection).to_have_text("111〜112行を選択")
                position = pane.evaluate("el => { el.scrollTo(45, 731); return [el.scrollLeft, el.scrollTop]; }")
                assert position == [45, 731]
                held = []

                def hold_read(route):
                    if is_read(route.request):
                        held.append(route)
                    else:
                        route.continue_()

                page.route(endpoint, hold_read)
                moved = target.with_name("temporarily-moved.txt")
                try:
                    create_sibling(f"created-{select_another_file}-{staged}.txt")
                    expect(body).to_have_attribute("aria-busy", "false")
                    expect(pane.locator(".code-range-view")).to_have_js_property("inert", True)
                    assert scroll() == position
                    assert len(held) == 1
                    if staged:
                        # A failed working-copy read and a valid, independently available
                        # Git comparison must not discard the position of the actual source.
                        held.pop().fulfill(status=503, json={"error": "原文を取得できませんでした。"})
                        expect(pane.get_by_role("region", name="変更後")).to_contain_text("line 111")
                        expect(page.locator("#status")).to_contain_text(f"created-{select_another_file}-{staged}.txt")
                    else:
                        target.rename(moved)
                        with page.expect_response(lambda response: is_read(response.request)) as failed:
                            held.pop().continue_()
                        assert failed.value.status == 400
                        expect(pane.locator(".message")).to_have_text(failed.value.json()["error"])
                finally:
                    if moved.exists():
                        moved.rename(target)
                    page.unroute(endpoint, hold_read)

                if select_another_file:
                    open_source(alternate)
                    expect(selection).to_be_empty()
                    assert scroll() == [0, 0]
                    open_source(target)
                    expect(selection).to_be_empty()
                    assert scroll() == [0, 0]
                else:
                    create_sibling(f"retry-{staged}.txt")
                    expect(body).to_have_attribute("aria-busy", "false")
                    expect(pane).not_to_have_attribute("aria-busy", "true")
                    assert code.text_content() == source
                    expect(selection).to_have_text("111〜112行を選択")
                    assert scroll() == position
                    expect(top).to_be_focused()
                    gutter.press("Shift+ArrowUp")
                    expect(selection).to_have_text("110〜112行を選択")
        finally:
            page.close()
