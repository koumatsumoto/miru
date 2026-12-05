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
        delayed = nested / "delayed.txt"
        delayed.write_text("unpinned source", encoding="utf-8")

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
        git("add", file.name, html.name, str(second.relative_to(root)), str(delayed.relative_to(root)))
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

                _choose_during_refresh(page, url, row(second), row(delayed), delayed)
                # While the ordinary file read is pending the Explorer remains usable.
                # Its later clipboard confirmation stays separate from the reader's error.
                endpoint = url + "/api"
                held = []

                def is_read(request):
                    return request.url == endpoint and request.post_data_json.get("op") == "read"

                def hold_read(route):
                    if is_read(route.request):
                        held.append(route)
                    else:
                        route.continue_()

                page.route(endpoint, hold_read)
                with page.expect_response(lambda response: response.url == endpoint and
                                          response.request.post_data_json.get("op") == "diff-stages") as stages:
                    with page.expect_request(is_read):
                        row(delayed).press("Enter")
                assert stages.value.json()["stages"] == []
                expect(heading).to_have_text(delayed.name)
                copy_with_keyboard(row(delayed), delayed)
                delayed.rename(nested / "moved.txt")
                assert len(held) == 1
                with page.expect_response(lambda response: is_read(response.request)) as failed:
                    held.pop().continue_()
                assert failed.value.status == 400
                expect(pane.locator(".message")).to_have_text(failed.value.json()["error"])
                expect(page.locator("#status")).to_have_text("パスをコピーしました。")
                expect(row(delayed)).to_be_focused()
            finally:
                page.close()
    _check_mode_while_changing_top(browser, build, home, env)


def _choose_during_refresh(page, url, changed_row, target_row, target):
    """A fallback remains automatic until the reader explicitly chooses a mode."""
    code = page.locator("[data-mode=code]")
    diff = page.locator("[data-mode=diff]")
    pane = page.locator("#content")
    endpoint = url + "/api"
    original = target.read_text(encoding="utf-8")

    def is_stages(request):
        return request.url == endpoint and request.post_data_json.get("op") == "diff-stages"

    for choose_code in (False, True):
        changed_row.press("Enter")
        expect(diff).to_be_enabled()
        diff.press("Enter")
        expect(pane.locator(".diff-grid")).to_be_visible()
        target_row.press("Enter")
        expect(code).to_have_attribute("aria-pressed", "true")
        expect(pane.locator("pre.code")).to_have_text(original)
        expect(diff).to_be_disabled()

        target.write_text("edited in another window", encoding="utf-8")
        held = []

        def hold_stages(route):
            if is_stages(route.request):
                held.append(route)
            else:
                route.continue_()

        page.route(endpoint, hold_stages)
        try:
            with page.expect_request(is_stages):
                page.locator("#folder-name").press("Shift+F10")
                page.once("dialog", lambda dialog: dialog.accept(f"sibling-{choose_code}.txt"))
                page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
            expect(code).to_be_enabled()
            expect(code).to_have_attribute("aria-pressed", "true")
            if choose_code:
                code.press("Enter")
                expect(pane.locator("pre.code")).to_have_text("edited in another window")
            assert len(held) == 1
            held.pop().continue_()
            expect(diff).to_be_enabled()
            expect(pane).not_to_have_attribute("aria-busy", "true")
            if choose_code:
                expect(code).to_have_attribute("aria-pressed", "true")
                expect(pane.locator("pre.code")).to_have_text("edited in another window")
                expect(code).to_be_focused()
            else:
                expect(diff).to_have_attribute("aria-pressed", "true")
                expect(pane.get_by_role("region", name="変更後")).to_contain_text("edited in another window")
        finally:
            page.unroute(endpoint, hold_stages)
            target.write_text(original, encoding="utf-8")


def _check_mode_while_changing_top(browser, build, home, env):
    """A pending preview survives failed navigation but never outlives a successful change of top."""
    with TemporaryDirectory(prefix="preview-during-top-", dir=home) as directory:
        root = Path(directory).resolve()
        nested = root / "nested"
        nested.mkdir()
        old = root / "guide.md"
        old.write_text("# Original guide\n\n![Preview fixture](pixel.png)\n", encoding="utf-8")
        (nested / old.name).write_text("# Nested guide\n", encoding="utf-8")
        (root / "pixel.png").write_bytes(bytes.fromhex(
            "89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c02"
            "0000000b4944415478da63fcff1f0003030200efa699b90000000049454e44ae426082"
        ))
        with foreground(build, env, root, old.name) as url:
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            endpoint = url + "/api"
            held = []

            def is_top(request):
                return request.url == endpoint and request.post_data_json.get("op") == "top"

            def hold_top(route):
                if is_top(route.request):
                    held.append(route)
                else:
                    route.continue_()

            try:
                page.goto(url)
                top = page.locator("#folder-name")
                status = page.locator("#status")
                body = page.locator("body")
                tree = page.locator("#tree")
                pane = page.locator("#content")
                preview = page.get_by_role("button", name="プレビュー", exact=True)
                code = page.get_by_role("button", name="コード", exact=True)
                folder = tree.get_by_role("button", name=nested.name, exact=True)
                chooser = folder_top_button(folder)
                guide = tree.get_by_role("button", name=old.name, exact=True)
                old_preview = pane.frame_locator("iframe")
                image = old_preview.get_by_role("img", name="Preview fixture", exact=True)
                # Hold a preview the user opens below, not the initial document's image.
                expect(image).to_have_js_property("naturalWidth", 1)

                page.evaluate("""() => {
                  const fetchOriginal = window.fetch;
                  window.fetch = async (url, init) => {
                    const result = await fetchOriginal(url, init);
                    if (url !== "/api" || JSON.parse(init.body).op !== "resource") return result;
                    if (!result.ok || !(await result.clone().json()).data)
                      throw new Error("Missing the real preview fixture");
                    document.body.dataset.previewFetch = "held";
                    init.signal.addEventListener("abort", () => document.body.dataset.previewFetch = "aborted",
                                                 {once: true});
                    return new Promise(resolve => window.releasePreview = () => resolve(result));
                  };
                }""")
                page.route(endpoint, hold_top)

                for going_to_fail in (True, False):
                    # A visible mode button can still be disabled until the Explorer finishes.
                    expect(code).to_be_enabled()
                    code.press("Enter")
                    expect(code).to_have_attribute("aria-pressed", "true")
                    expect(pane.locator("pre.code")).to_contain_text("# Original guide")
                    expect(guide).to_have_attribute("aria-current", "true")
                    expect(top).to_have_attribute("title", str(root))
                    page.evaluate("delete document.body.dataset.previewFetch")
                    expect(preview).to_be_enabled()
                    preview.press("Enter")
                    expect(body).to_have_attribute("data-preview-fetch", "held")

                    folder.focus()
                    page.keyboard.press("Tab")
                    expect(chooser).to_be_focused()
                    with page.expect_request(is_top):
                        page.keyboard.press("Enter")
                    expect(body).to_have_attribute("aria-busy", "true")
                    expect(top).to_have_attribute("title", str(root))
                    expect(preview).to_be_disabled()
                    expect(code).to_be_disabled()
                    assert len(held) == 1
                    route = held.pop()
                    unavailable = root / "nested-moved"
                    if going_to_fail:
                        nested.rename(unavailable)
                    try:
                        with page.expect_response(lambda response: is_top(response.request)) as received:
                            route.continue_()
                        assert received.value.status == (400 if going_to_fail else 200)
                        expect(body).to_have_attribute("aria-busy", "false")
                    finally:
                        if going_to_fail:
                            unavailable.rename(nested)

                    if going_to_fail:
                        expect(status).to_have_text(
                            "この項目は見つかりません。ページを再読み込みしてください。"
                        )
                        expect(chooser).to_be_focused()
                        expect(body).to_have_attribute("data-preview-fetch", "held")
                        page.evaluate("window.releasePreview()")
                        expect(old_preview.get_by_role("heading")).to_have_text("Original guide")
                        expect(image).to_have_js_property("naturalWidth", 1)
                        expect(guide).to_have_attribute("aria-current", "true")
                        expect(preview).to_have_attribute("aria-pressed", "true")
                        expect(chooser).to_be_focused()
                        page.keyboard.press("Shift+Tab")
                        expect(folder).to_be_focused()
                    else:
                        expect(top).to_have_attribute("title", str(nested))
                        expect(top).to_be_focused()
                        expect(body).to_have_attribute("data-preview-fetch", "aborted")
                        expect(page.locator("#file-bar")).to_be_hidden()
                        page.keyboard.press("Tab")
                        expect(page.get_by_role("button", name="絞り込み", exact=True)).to_be_focused()
                        page.keyboard.press("Tab")
                        expect(guide).to_be_focused()
                        page.keyboard.press("Enter")
                        preview_heading = pane.frame_locator("iframe").get_by_role("heading")
                        expect(preview_heading).to_have_text("Nested guide")
                        page.evaluate("""async () => {
                            window.releasePreview();
                            await new Promise(requestAnimationFrame);
                            await new Promise(requestAnimationFrame);
                        }""")
                        expect(guide).to_be_focused()
                        expect(guide).to_have_attribute("aria-current", "true")
                        expect(preview_heading).to_have_text("Nested guide")
                        expect(pane.locator("iframe")).to_have_count(1)
                        expect(status).to_be_empty()
            finally:
                page.close()
