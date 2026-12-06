"""Desktop navigation preserves the latest keyboard action and its focus."""
from contextlib import contextmanager
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button
from browser_foreground import foreground


def check_navigation_menus(browser, build, home, env):
    with TemporaryDirectory(prefix="navigation-menu-", dir=home) as directory:
        root = Path(directory)
        name = "resize.txt"
        (root / "folder").mkdir()
        (root / "folder" / "child").mkdir()
        (root / "folder" / "child" / "entry.txt").touch()
        (root / "another.txt").touch()
        (root / name).write_text("one row\n" * 100, encoding="utf-8")
        with foreground(build, env, root, name) as url:
            page = browser.new_page(viewport={"width": 1050, "height": 720})
            try:
                page.goto(url)
                tree_file = page.locator("#tree").get_by_role("button", name=name, exact=True)
                _check_path_copy_after_permission_change(page, url, root, tree_file)
                _check_independent_file_actions(page, url, tree_file)
                _collapse_while_children_restore(page, url)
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

                # With DevTools docked below the page the entire folder menu may
                # be taller than the viewport. Keep its commands reachable.
                folder = page.locator("#tree").get_by_role("button", name="folder", exact=True)
                folder.press("Shift+F10")
                folder_menu = page.get_by_role("menu", name="フォルダの操作")
                last = folder_menu.get_by_role("menuitem", name="フォルダを削除", exact=True)
                page.keyboard.press("End")
                expect(last).to_be_focused()
                page.set_viewport_size({"width": 1050, "height": 160})
                expect(folder_menu).to_be_in_viewport(ratio=1)
                expect(last).to_be_in_viewport(ratio=1)
                page.keyboard.press("Home")
                first = folder_menu.get_by_role("menuitem", name="パスをコピー", exact=True)
                expect(first).to_be_focused()
                expect(first).to_be_in_viewport(ratio=1)
                page.keyboard.press("Escape")
                expect(folder).to_be_focused()

                page.set_viewport_size({"width": 1050, "height": 720})
                page.mouse.move(0, 0)
                page.emulate_media(forced_colors="active")
                shortcut = folder_top_button(folder)
                page.keyboard.press("Tab")
                expect(shortcut).to_be_focused()
                expect(shortcut).to_have_css("opacity", "1")
                for key in ("Shift+F10", "ContextMenu"):
                    page.keyboard.press(key)
                    expect(first).to_be_focused()
                    expect(first).to_have_css("outline-style", "solid")
                    expect(first).to_have_css("outline-width", "1px")
                    page.keyboard.press("Escape")
                    expect(folder_menu).to_be_hidden()
                    expect(shortcut).to_be_focused()
                shortcut.click(button="right")
                expect(first).to_be_focused()
                expect(first).to_have_css("outline-style", "none")
                page.keyboard.press("Escape")
                expect(shortcut).to_be_focused()
                page.keyboard.press("Enter")
                heading = page.locator("#folder-name")
                expect(heading).to_have_text("folder")
                expect(heading).to_have_accessible_description(str(root / "folder"))
                expect(heading).to_be_focused()
            finally:
                page.close()
    _check_menu_anchor_when_scrolling(browser, build, home, env)
    _check_menu_when_git_inserts_siblings(browser, build, home, env)
    _check_menu_during_ordinary_folder_open(browser, build, home, env)
    _check_late_bulk_expansion_diagnostic(browser, build, home, env)
    _check_focus_when_git_removes_folder_shortcut(browser, build, home, env)
    _check_git_keeps_the_retained_entry_kind(browser, build, home, env)
    _restore_saved_siblings_while_opening_another_folder(browser, build, home, env)


def _check_menu_anchor_when_scrolling(browser, build, home, env):
    with TemporaryDirectory(prefix="menu-scroll-", dir=home) as directory:
        root = Path(directory)
        name = "00-first.txt"
        (root / name).write_text("long file\n" * 140, encoding="utf-8")
        for index in range(1, 55):
            (root / f"{index:02d}-next.txt").touch()
        with foreground(build, env, root, name) as url:
            page = browser.new_page(viewport={"width": 1050, "height": 720})
            try:
                page.goto(url)
                expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                row = page.locator("#tree").get_by_role("button", name=name, exact=True)
                pane = page.locator("#content")
                expect(pane.locator("pre.code")).to_contain_text("long file")
                explorer = page.locator("#explorer")
                row.press("Shift+F10")
                menu = page.get_by_role("menu", name="ファイルの操作", exact=True)
                first = menu.get_by_role("menuitem", name="パスをコピー", exact=True)
                expect(first).to_be_focused()
                # Scrolling the reader doesn't move the Explorer row or its menu.
                for scroller in (pane, explorer):
                    box = scroller.bounding_box()
                    page.mouse.move(box["x"] + box["width"] - 12, box["y"] + box["height"] - 36)
                    page.mouse.wheel(0, 440)
                    page.wait_for_function("node => node.scrollTop >= 300", arg=scroller.element_handle())
                    if scroller == pane:
                        expect(menu).to_be_visible()
                        expect(first).to_be_focused()
                expect(row).not_to_be_in_viewport()
                expect(menu).to_be_hidden()
                expect(row).to_be_focused()
                assert explorer.evaluate("node => node.scrollTop") >= 300
                expect(row).to_have_attribute("aria-current", "true")
                expect(pane.locator("pre.code")).to_contain_text("long file")
            finally:
                page.close()


def _check_focus_when_git_removes_folder_shortcut(browser, build, home, env):
    for owner in ("shortcut", "menu", "unrelated control", "child menu", "pending child", "unlisted selection"):
        with TemporaryDirectory(prefix="git-folder-focus-", dir=home) as directory:
            root = Path(directory)
            folder = root / "tracked-folder"
            folder.mkdir()
            file = folder / ("entry.html" if owner in ("child menu", "unlisted selection") else "entry.txt")
            file.write_text("preserved in Git\n", encoding="utf-8")

            unaffected = root / (folder.name + "-other") / "outside.html"
            if owner == "unrelated control":
                unaffected.parent.mkdir()
                unaffected.write_text("another file stays selected", encoding="utf-8")
            temporary = folder / "untracked.txt"
            temporary.touch()

            def git(*args):
                subprocess.run(
                    ["git", "-C", str(root), "-c", "user.name=Miru", "-c",
                     "user.email=miru@example.test", *args],
                    env=env, check=True, capture_output=True,
                )

            git("init", "-q")
            git("add", str(file.relative_to(root)))
            removed_sibling = root / "already-removed"
            if owner == "child menu":
                removed_sibling.mkdir()
                (removed_sibling / "kept.txt").touch()
                git("add", removed_sibling.name)
            git("commit", "-qm", "initial")
            if removed_sibling.exists():
                (removed_sibling / "kept.txt").unlink()
                removed_sibling.rmdir()
            with foreground(build, env, root, ".") as url:
                page = browser.new_page()
                endpoint = url + "/api"
                held = []

                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                child_reply = []
                hold_child = False
                hold_root = owner != "unlisted selection"
                root_id = None

                def is_git(request):
                    return request.url == endpoint and (request.post_data_json or {}).get("op") == "tree-git"

                def hold_first_git(route):
                    nonlocal hold_root
                    if hold_root and is_git(route.request) and (root_id is None or root_id in route.request.post_data_json["ids"]):
                        hold_root = False
                        held.append(route)
                    elif hold_child and route.request.post_data_json.get("op") == "list":
                        child_reply.append((route, route.fetch()))
                        page.evaluate("document.body.dataset.childListing = 'held'")
                    else:
                        route.continue_()

                try:
                    page.route(endpoint, hold_first_git)
                    with page.expect_request(is_git) as first:
                        page.goto(url)
                    root_id = first.value.post_data_json["ids"][0]
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    row = page.locator("#tree").locator(".tree-entry").filter(
                        has=page.get_by_text(folder.name, exact=True)
                    )
                    shortcut = folder_top_button(row)
                    settings = page.get_by_role("button", name="設定", exact=True)
                    menu = page.get_by_role("menu", name="フォルダの操作", exact=True)
                    row.focus()
                    page.keyboard.press("Tab")
                    expect(shortcut).to_be_focused()
                    if owner == "menu":
                        page.keyboard.press("Shift+F10")
                        expect(menu.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
                    elif owner == "unrelated control":
                        page.get_by_role("button", name=unaffected.parent.name, exact=True).press("Enter")
                        page.get_by_role("button", name=unaffected.name, exact=True).press("Enter")
                        expect(page.locator("#content")).to_contain_text("another file stays selected")
                        expect(page.locator("#external")).to_be_visible()
                        settings.focus()
                    elif owner == "child menu":
                        row.press("Enter")
                        page.get_by_role("button", name=file.name, exact=True).press("Enter")
                        expect(page.locator("#content")).to_contain_text("preserved in Git")
                        expect(page.locator("#external")).to_be_visible()
                        page.get_by_role("button", name=temporary.name, exact=True).press("Shift+F10")
                        expect(page.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
                    elif owner == "unlisted selection":
                        row.press("Enter")
                        page.get_by_role("button", name=file.name, exact=True).press("Enter")
                        expect(page.locator("#content")).to_contain_text("preserved in Git")
                        row.press("Enter")
                        hold_root = True
                        with page.expect_request(is_git):
                            page.reload()
                        expect(row).to_have_attribute("aria-expanded", "false")
                        expect(page.locator("#tree").get_by_text(file.name, exact=True)).to_have_count(0)
                        expect(page.locator("#content")).to_contain_text("preserved in Git")
                        expect(page.locator("#external")).to_be_visible()
                        settings.focus()
                    elif owner == "pending child":
                        hold_child = True
                        with page.expect_request(lambda q: q.url == endpoint and q.post_data_json.get("op") == "list"):
                            row.press("Enter")
                        expect(page.locator("body")).to_have_attribute("data-child-listing", "held")
                        hold_child = False

                    file.unlink()
                    temporary.unlink()
                    folder.rmdir()
                    assert len(held) == 1
                    with page.expect_response(lambda response: is_git(response.request)) as git_result:
                        held.pop().continue_()
                    assert git_result.value.status == 200
                    expect(row).to_have_attribute("aria-label", folder.name + " · 削除済み · Gitの変更あり")
                    expect(shortcut).to_be_hidden()
                    expect(menu).to_be_hidden()
                    expect(settings if owner in ("unrelated control", "unlisted selection") else row).to_be_focused()
                    expect(page.locator("#folder-name")).to_have_text(root.name)
                    if owner in ("child menu", "unlisted selection"):
                        expect(page.locator("#external")).to_be_hidden()
                        expect(page.locator("#content")).to_contain_text("preserved in Git")
                    elif owner == "unrelated control":
                        expect(page.locator("#external")).to_be_visible()
                        expect(page.locator("#content")).to_contain_text("another file stays selected")
                    if owner in ("child menu", "pending child"):
                        # The old disk listing (even if delivered late) cannot be
                        # reused as the contents of the now Git-only directory.
                        if owner == "pending child":
                            assert len(child_reply) == 1
                            pending, real = child_reply.pop()
                            assert {e["name"] for e in real.json()["entries"]} == {file.name, temporary.name}
                            with page.expect_response(lambda r: r.request == pending.request):
                                pending.fulfill(response=real)
                        expect(row).to_have_attribute("aria-expanded", "false")
                        expect(page.get_by_text(temporary.name, exact=True)).to_have_count(0)
                        expect(page.get_by_role("menu")).to_be_hidden()
                        if owner == "child menu":
                            expect(page.locator("#tree > .tree-group .tree-label")).to_have_text(
                                [removed_sibling.name, folder.name]
                            )
                    if owner not in ("unrelated control", "unlisted selection"):
                        page.keyboard.press("Enter")
                        expect(row).to_have_attribute("aria-expanded", "true")
                        retained = page.locator("#tree").get_by_text(file.name, exact=True)
                        expect(retained).to_be_visible()
                        expect(page.get_by_text(temporary.name, exact=True)).to_have_count(0)
                        if owner in ("child menu", "pending child"):
                            expect(retained.locator("..")).to_have_attribute(
                                "aria-label", file.name + " · 削除済み · Gitの変更あり"
                            )
                            expect(page.locator("#status")).to_be_empty()
                            retained.locator("..").press("Enter")
                            expect(page.locator(".diff-side .removed")).to_contain_text("preserved in Git")
                    assert not errors, errors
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


def _check_path_copy_after_permission_change(page, url, root, row):
    """A denied clipboard write can be retried from the same row without a reload."""
    other = root / "another.txt"
    heading = page.locator("#folder-name")
    pane = page.locator("#content")
    menu = page.get_by_role("menu", name="ファイルの操作", exact=True)
    copy_path = menu.get_by_role("menuitem", name="パスをコピー", exact=True)
    status = page.locator("#status")
    menu_trigger = page.locator("#tree").get_by_role("button", name=other.name, exact=True)
    expect(row).to_have_attribute("aria-current", "true")
    expect(pane).to_contain_text("one row")
    expect(heading).to_have_text(root.name)
    old_clipboard = "clipboard before Explorer copy"

    cdp = page.context.new_cdp_session(page)
    target = cdp.send("Target.getTargetInfo")["targetInfo"]

    def set_write_permission(setting):
        # Override the browser's permission for writeText without replacing the clipboard API.
        cdp.send("Browser.setPermission", {
            "browserContextId": target["browserContextId"],
            "origin": url,
            "permission": {"name": "clipboard-write", "allowWithoutSanitization": False},
            "setting": setting,
        })
        assert page.evaluate(
            "async () => (await navigator.permissions.query({name: 'clipboard-write'})).state"
        ) == setting

    try:
        page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
        page.evaluate("(text) => navigator.clipboard.writeText(text)", old_clipboard)
        set_write_permission("denied")

        menu_trigger.focus()
        page.keyboard.press("Shift+F10")
        expect(copy_path).to_be_focused()
        page.keyboard.press("Enter")
        expect(menu).to_be_hidden()
        expect(menu_trigger).to_be_focused()
        expect(status).to_have_text(
            "パスをコピーできませんでした。ブラウザーのクリップボード設定を確認してください。"
        )
        assert page.evaluate("navigator.clipboard.readText()") == old_clipboard
        expect(row).to_have_attribute("aria-current", "true")
        expect(pane).to_contain_text("one row")

        set_write_permission("granted")
        page.keyboard.press("Shift+F10")
        expect(copy_path).to_be_focused()
        page.keyboard.press("Enter")
        expect(menu).to_be_hidden()
        expect(menu_trigger).to_be_focused()
        expect(status).to_have_text("パスをコピーしました。")
        assert page.evaluate("navigator.clipboard.readText()") == str(other.resolve())
        expect(row).to_have_attribute("aria-current", "true")
        expect(pane).to_contain_text("one row")
    finally:
        page.context.clear_permissions()
        cdp.detach()


def _check_independent_file_actions(page, url, tree_file):
    # Only desktop handoffs are intercepted; do not launch the OS file manager or editor.
    pending = []
    seen = []

    def hold_desktop(route):
        op = route.request.post_data_json.get("op")
        if op in ("reveal", "edit", "open-folder"):
            seen.append(op)
            pending.append(route)
            page.evaluate("(count) => document.body.dataset.heldHandoffs = count", len(seen))
        else:
            route.continue_()

    def choose(trigger, name):
        trigger.press("Shift+F10")
        page.get_by_role("menuitem", name=name, exact=True).press("Enter")

    api = url + "/api"
    manager = "ファイルマネージャーで開く"
    page.route(api, hold_desktop)
    try:
        with page.expect_request(lambda r: r.url == api and r.post_data_json.get("op") == "reveal"):
            choose(tree_file, manager)
        choose(tree_file, manager)  # Same handoff pending: never open a duplicate.
        with page.expect_request(lambda r: r.url == api and r.post_data_json.get("op") == "edit"):
            choose(tree_file, "ファイルを編集")
        other = page.locator("#tree").get_by_role("button", name="another.txt", exact=True)
        with page.expect_request(lambda r: r.url == api and r.post_data_json.get("op") == "reveal"):
            choose(other, manager)
        folder = page.locator("#tree").get_by_role("button", name="folder", exact=True)
        with page.expect_request(lambda r: r.url == api and r.post_data_json.get("op") == "open-folder"):
            choose(folder, manager)
        # The request event can precede the routing callback owning its reply.
        expect(page.locator("body")).to_have_attribute("data-held-handoffs", "4")
        assert seen == ["reveal", "edit", "reveal", "open-folder"]
        pending.pop().fulfill(status=200, json={"ok": True})
        status = page.locator("#status")
        expect(status).to_have_text("ファイルマネージャーでフォルダを表示しました。")
        while pending:
            route = pending.pop()
            with page.expect_event("requestfinished", predicate=lambda r: r == route.request):
                route.fulfill(status=422, json={"error": "older handoff failed"})
        page.evaluate("() => new Promise(requestAnimationFrame)")
        expect(status).to_have_text("ファイルマネージャーでフォルダを表示しました。")
        expect(folder).to_be_focused()
        # HTTP success alone is not confirmation that the handoff completed.
        with page.expect_request(lambda r: r.url == api and r.post_data_json.get("op") == "reveal"):
            choose(tree_file, manager)
        expect(page.locator("body")).to_have_attribute("data-held-handoffs", "5")
        pending.pop().fulfill(status=200, json={"ok": False})
        expect(status).to_have_text("Miruから有効な応答がありませんでした。")
        expect(tree_file).to_be_focused()
    finally:
        for route in pending:
            route.abort()
        page.unroute(api, hold_desktop)


def _restore_saved_siblings_while_opening_another_folder(browser, build, home, env):
    """A new folder choice must not discard restoration of unrelated saved branches."""
    with TemporaryDirectory(prefix="restore-siblings-", dir=home) as directory:
        root = Path(directory)
        notes = {"a-saved": "a-note.txt", "b-saved": "b-note.txt", "c-manual": "manual.txt"}
        for name, note in notes.items():
            (root / name).mkdir()
            (root / name / note).write_text(name, encoding="utf-8")
        (root / "a-saved" / "inner").mkdir()
        (root / "a-saved" / "inner" / "inner.txt").touch()

        with foreground(build, env, root, ".") as url:
            page = browser.new_page()
            tree = page.locator("#tree")
            hold = []
            batches = []
            list_id = None
            listed = []
            endpoint = url + "/api"

            def folder(name):
                return tree.get_by_role("button", name=name, exact=True)

            def note(name):
                return tree.get_by_role("button", name=notes[name], exact=True)

            def hold_restoration(route):
                request = route.request.post_data_json
                op = request.get("op")
                if (list_id is None and op == "list-batch") or (op == "list" and request["id"] == list_id):
                    real = route.fetch()
                    assert real.ok
                    if op == "list-batch":
                        batches.append(request["ids"])
                    else:
                        listed.append(request["id"])
                    hold.append((route, real))
                    page.evaluate("document.body.dataset.restoration = 'held'")
                else:
                    route.continue_()

            def release():
                route, response = hold.pop()
                with page.expect_response(lambda r: r.request == route.request):
                    route.fulfill(response=response)

            try:
                page.goto(url)
                for name in ("a-saved", "b-saved"):
                    folder(name).press("Enter")
                    expect(note(name)).to_be_visible()
                note("a-saved").press("Enter")
                expect(page.locator("#file-name")).to_have_text(notes["a-saved"])
                page.route(endpoint, hold_restoration)
                page.reload()
                expect(page.locator("body")).to_have_attribute("data-restoration", "held")
                expect(folder("a-saved")).to_have_attribute("aria-expanded", "false")
                expect(folder("b-saved")).to_have_attribute("aria-expanded", "false")
                folder("c-manual").press("Enter")
                expect(note("c-manual")).to_be_visible()
                note("c-manual").press("Enter")
                expect(page.locator("#file-name")).to_have_text(notes["c-manual"])
                release()
                for name in ("a-saved", "b-saved"):
                    expect(note(name)).to_be_visible()
                assert len(batches) == 1
                assert set(batches[0]) == {
                    folder(name).get_attribute("aria-controls").removeprefix("children-")
                    for name in ("a-saved", "b-saved")
                }
                expect(note("c-manual")).to_have_attribute("aria-current", "true")
                expect(note("c-manual")).to_be_focused()
                folder("a-saved").press("Enter")
                expect(note("a-saved")).to_be_hidden()
                page.unroute(endpoint, hold_restoration)
                page.reload()
                expect(note("a-saved")).to_be_hidden()
                expect(note("b-saved")).to_be_visible()
                expect(note("c-manual")).to_have_attribute("aria-current", "true")

                # A child response already in flight must not reopen a branch that
                # the user collapses during the same automatic restoration.
                folder("a-saved").press("Enter")
                folder("inner").press("Enter")
                expect(tree.get_by_text("inner.txt", exact=True)).to_be_visible()
                list_id = folder("inner").get_attribute("aria-controls").removeprefix("children-")
                page.route(endpoint, hold_restoration)
                page.reload()
                expect(page.locator("body")).to_have_attribute("data-restoration", "held")
                expect(folder("a-saved")).to_have_attribute("aria-expanded", "true")
                folder("a-saved").press("Enter")
                with page.expect_response(
                    lambda response: response.url == endpoint
                    and response.request.post_data_json.get("op") == "tree-git"
                ):
                    release()
                expect(note("b-saved")).to_be_visible()
                expect(folder("a-saved")).to_have_attribute("aria-expanded", "false")
                expect(tree.get_by_text("inner.txt", exact=True)).to_have_count(0)
                expect(folder("a-saved")).to_be_focused()
                expect(note("c-manual")).to_have_attribute("aria-current", "true")
                assert listed == [list_id]
            finally:
                page.close()


def _collapse_while_children_restore(page, url):
    tree = page.locator("#tree")
    folder = tree.get_by_role("button", name="folder", exact=True)
    child = tree.get_by_role("button", name="child", exact=True)
    file = tree.get_by_role("button", name="entry.txt", exact=True)
    folder.press("Enter")
    child.press("Enter")
    expect(file).to_be_visible()
    child_id = child.get_attribute("aria-controls").removeprefix("children-")
    folder.press("Enter")
    expect(folder).to_have_attribute("aria-expanded", "false")
    page.reload()
    expect(folder).to_have_attribute("aria-expanded", "false")

    api = url + "/api"
    pending = []

    def is_child(request):
        return request.url == api and request.post_data_json.get("op") == "list" and request.post_data_json.get("id") == child_id

    def hold_child(route):
        if is_child(route.request):
            pending.append(route)
        else:
            route.continue_()

    page.route(api, hold_child)
    try:
        with page.expect_request(is_child):
            folder.press("Enter")
        expect(folder).to_have_attribute("aria-expanded", "true")
        folder.press("Enter")
        expect(folder).to_have_attribute("aria-expanded", "false", timeout=5000)
        expect(folder).to_be_focused()
        # Reopening before the same child read finishes must not duplicate it or lose the latest choice.
        folder.press("Enter")
        expect(folder).to_have_attribute("aria-expanded", "true")
        assert len(pending) == 1
        pending.pop().continue_()
        expect(file).to_be_visible()
        expect(folder).to_be_focused()
        folder.press("Enter")
        expect(folder).to_have_attribute("aria-expanded", "false")
    finally:
        for route in pending:
            route.continue_()
        page.unroute(api, hold_child)


def _check_git_keeps_the_retained_entry_kind(browser, build, home, env):
    """An entry from Git has the historical type, not the type of a vanished replacement."""
    with TemporaryDirectory(prefix="git-retained-kind-", dir=home) as directory:
        root = Path(directory)
        folder = root / "z-folder"
        folder.mkdir()
        tracked = folder / "tracked.txt"
        tracked.write_text("saved child\n", encoding="utf-8")
        file = root / "a-file"
        file.write_text("saved file\n", encoding="utf-8")
        (root / "m-directory").mkdir()
        (root / "b-file").touch()

        def git(*args):
            subprocess.run(["git", "-C", directory, "-c", "user.name=Miru", "-c",
                            "user.email=miru@example.test", *args], env=env, check=True, capture_output=True)

        git("init", "-q")
        git("add", "--", folder.name, file.name)
        git("commit", "-qm", "initial")
        tracked.unlink()
        folder.rmdir()
        folder.touch()
        file.unlink()
        file.mkdir()
        transient = file / "transient.html"
        transient.write_text("<p>temporary reading</p>", encoding="utf-8")
        with foreground(build, env, root, ".") as url:
            page = browser.new_page()
            hold = []

            def hold_initial_git(route):
                if not hold and route.request.post_data_json.get("op") == "tree-git":
                    hold.append(route)
                else:
                    route.continue_()

            try:
                page.route(url + "/api", hold_initial_git)
                page.goto(url)
                tree = page.locator("#tree")

                def entry(name):
                    return tree.locator(".tree-entry").filter(has=page.get_by_text(name, exact=True))

                rows = tree.locator(":scope > .tree-group > .tree-entry .tree-label, "
                                    ":scope > .tree-group > .tree-folder-row .tree-label")
                expect(rows).to_have_text([file.name, "m-directory", "b-file", folder.name])
                entry(file.name).press("Enter")
                entry(transient.name).press("Enter")
                expect(page.locator("#content")).to_contain_text("temporary reading")
                expect(page.locator("#external")).to_be_visible()
                entry(transient.name).press("Shift+F10")
                expect(page.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
                folder.unlink()
                transient.unlink()
                file.rmdir()
                assert len(hold) == 1
                with page.expect_response(lambda r: r.request == hold[0].request) as response:
                    hold[0].continue_()
                deleted = next(iter(response.value.json()["folders"].values()))["deleted"]
                assert {(e["name"], e["directory"]) for e in deleted} == {(file.name, False), (folder.name, True)}
                expect(rows).to_have_text(["m-directory", folder.name, file.name, "b-file"])
                expect(page.get_by_role("menu")).to_be_hidden()
                expect(entry(file.name)).to_be_focused()
                expect(page.locator("#content")).to_contain_text("temporary reading")
                expect(page.locator("#external")).to_be_hidden()
                assert entry(file.name).get_attribute("aria-expanded") is None
                expect(entry(folder.name)).to_have_attribute("aria-expanded", "false")
                entry(file.name).press("Enter")
                expect(page.locator(".diff-side .removed")).to_contain_text("saved file")
                entry(folder.name).press("Enter")
                entry(tracked.name).press("Enter")
                expect(page.locator(".diff-side .removed")).to_contain_text("saved child")
                expect(entry(transient.name)).to_have_count(0)

                git("restore", "--", file.name, folder.name)
                page.reload()
                expect(entry(folder.name)).to_have_attribute("aria-label", folder.name)
                expect(entry(tracked.name)).to_have_attribute("aria-label", tracked.name)
                expect(entry(file.name)).to_have_attribute("aria-label", file.name)
                expect(entry(transient.name)).to_have_count(0)
                expect(rows).to_have_text(["m-directory", folder.name, file.name, "b-file"])
            finally:
                page.close()

            _check_selected_child_before_listing(browser, url, file, transient)


def _check_selected_child_before_listing(browser, url, file, transient):
    # On a fresh visit the reader and the Explorer load independently.
    # Git may retain a file at a path the Explorer never saw as a folder.
    file.unlink()
    file.mkdir()
    transient.write_text("read before the tree arrives", encoding="utf-8")
    page = browser.new_page()
    held_list = []

    def hold_root_list(route):
        if not held_list and route.request.post_data_json.get("op") == "list":
            held_list.append(route)
        else:
            route.continue_()

    try:
        page.goto(url)
        tree = page.locator("#tree")
        row = tree.locator(".tree-entry").filter(has=page.get_by_text(file.name, exact=True))
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        if row.get_attribute("aria-expanded") == "false":
            row.press("Enter")
        tree.locator(".tree-entry").filter(has=page.get_by_text(transient.name, exact=True)).press("Enter")
        expect(page.locator("#content")).to_contain_text("read before the tree arrives")
        row.press("Enter")
        page.route(url + "/api", hold_root_list)
        with page.expect_request(lambda r: r.url == url + "/api" and r.post_data_json["op"] == "list"):
            page.reload()
        expect(page.locator("#content")).to_contain_text("read before the tree arrives")
        expect(page.locator("#external")).to_be_visible()
        transient.unlink()
        file.rmdir()
        with page.expect_response(lambda r: r.request == held_list[0].request) as result:
            held_list[0].continue_()
        assert all(e["name"] != file.name for e in result.value.json()["entries"])
        expect(tree.get_by_role("button", name=file.name + " · 削除済み · Gitの変更あり")).to_be_visible()
        expect(page.locator("#external")).to_be_hidden()
        expect(page.locator("#content")).to_contain_text("read before the tree arrives")
    finally:
        page.close()


def _check_menu_when_git_inserts_siblings(browser, build, home, env):
    with TemporaryDirectory(prefix="menu-git-insertion-", dir=home) as directory:
        root = Path(directory)
        for name in ("a-stable.txt", "b-removed.txt", "c-removed.txt", "z-moved.txt"):
            (root / name).touch()
        for args in (("init", "-q"), ("add", "."), ("-c", "user.name=Miru", "-c",
                     "user.email=miru@example.test", "commit", "-qm", "initial")):
            subprocess.run(["git", "-C", directory, *args], env=env, check=True, capture_output=True)
        (root / "b-removed.txt").unlink()
        (root / "c-removed.txt").unlink()
        with foreground(build, env, root, ".") as url:
            for name, moves in (("a-stable.txt", False), ("z-moved.txt", True)):
                page = browser.new_page()
                held = []

                def hold_git(route):
                    if not held and route.request.post_data_json.get("op") == "tree-git":
                        held.append(route)
                    else:
                        route.continue_()

                try:
                    page.route(url + "/api", hold_git)
                    page.goto(url)
                    row = page.locator("#tree").get_by_role("button", name=name, exact=True)
                    with _opened_menu_during_layout(page, row, moves):
                        assert len(held) == 1
                        held.pop().continue_()
                        expect(page.get_by_role("button", name="b-removed.txt · 削除済み · Gitの変更あり")).to_be_visible()
                finally:
                    page.close()


def _check_menu_during_ordinary_folder_open(browser, build, home, env):
    with TemporaryDirectory(prefix="menu-folder-open-", dir=home) as directory:
        root = Path(directory)
        for name in ("a-stable", "b-opening", "c-moved"):
            (root / name).mkdir()
        (root / "b-opening" / "child.txt").write_text("visible after the listing")
        with foreground(build, env, root, ".") as url:
            for name, moves in (("a-stable", False), ("c-moved", True)):
                page = browser.new_page()
                held = []
                try:
                    page.goto(url)
                    tree = page.locator("#tree")
                    opening = tree.get_by_role("button", name="b-opening", exact=True)
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    expect(opening).to_be_visible()
                    child_id = opening.get_attribute("aria-controls").removeprefix("children-")
                    endpoint = url + "/api"

                    def opening_child(request):
                        return (request.url == endpoint and request.post_data_json.get("op") == "list"
                                and request.post_data_json.get("id") == child_id)

                    def delay_listing(route):
                        if opening_child(route.request):
                            held.append(route)
                            page.evaluate("document.body.dataset.childListing = 'held'")
                        else:
                            route.continue_()

                    page.route(endpoint, delay_listing)
                    with page.expect_request(opening_child):
                        opening.press("Enter")
                    expect(page.locator("body")).to_have_attribute("data-child-listing", "held")
                    row = tree.get_by_role("button", name=name, exact=True)
                    with _opened_menu_during_layout(page, row, moves):
                        assert len(held) == 1
                        held.pop().continue_()
                        expect(tree.get_by_role("button", name="child.txt", exact=True)).to_be_visible()
                finally:
                    page.close()


@contextmanager
def _opened_menu_during_layout(page, row, moves):
    row.press("Shift+F10")
    first = page.get_by_role("menuitem", name="パスをコピー", exact=True)
    expect(first).to_be_focused()
    before = row.bounding_box()["y"]
    yield
    assert (row.bounding_box()["y"] != before) == moves
    assert page.locator("#explorer").evaluate("el => el.scrollTop") == 0
    if moves:
        expect(first).to_be_hidden()
        expect(row).to_be_focused()
    else:
        expect(first).to_be_focused()


def _check_late_bulk_expansion_diagnostic(browser, build, home, env):
    with TemporaryDirectory(prefix="late-expansion-diagnostic-", dir=home) as directory:
        root = Path(directory)
        folder = root / "expand-later"
        moved = root / "moved"
        folder.mkdir()
        (folder / "entry.txt").touch()
        note = root / "note.txt"
        note.touch()
        copied = "パスをコピーしました。"
        with foreground(build, env, root, ".") as url:
            for newer_copy in (False, True):
                context = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
                page = context.new_page()
                try:
                    page.goto(url)
                    tree = page.locator("#tree")
                    branch = tree.get_by_role("button", name=folder.name, exact=True)
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    expect(branch).to_be_visible()
                    branch_id = branch.get_attribute("aria-controls").removeprefix("children-")
                    endpoint = url + "/api"
                    held = []

                    def is_child_list(request):
                        return (request.url == endpoint and request.post_data_json.get("op") == "list"
                                and request.post_data_json.get("id") == branch_id)

                    def hold_child(route):
                        if is_child_list(route.request):
                            held.append(route)
                            page.evaluate("document.body.dataset.childListing = 'held'")
                        else:
                            route.continue_()

                    page.route(endpoint, hold_child)
                    heading = page.locator("#folder-name")
                    heading.press("Shift+F10")
                    with page.expect_request(is_child_list):
                        page.get_by_role("menuitem", name="フォルダ内を全て展開", exact=True).press("Enter")
                    expect(page.locator("body")).to_have_attribute("data-child-listing", "held")
                    status = page.locator("#status")
                    if newer_copy:
                        row = tree.get_by_role("button", name=note.name, exact=True)
                        row.press("Shift+F10")
                        page.get_by_role("menuitem", name="パスをコピー", exact=True).press("Enter")
                        expect(status).to_have_text(copied)
                        assert page.evaluate("navigator.clipboard.readText()") == str(note)
                        page.locator("#settings-toggle").press("Enter")
                    assert len(held) == 1
                    folder.rename(moved)
                    try:
                        with page.expect_response(lambda reply: is_child_list(reply.request)) as response:
                            held.pop().continue_()
                        assert not response.value.ok
                        if newer_copy:
                            # Let the real response finish before checking it did not
                            # replace the latest successful action or steal focus.
                            page.evaluate("""async () => {
                              await new Promise(requestAnimationFrame);
                              await new Promise(requestAnimationFrame);
                            }""")
                            expect(status).to_have_text(copied)
                            expect(page.locator("#settings-title")).to_be_focused()
                        else:
                            expect(status).to_contain_text("サブフォルダを展開できませんでした。")
                            expect(heading).to_be_focused()
                        expect(branch).to_have_attribute("aria-expanded", "false")
                    finally:
                        moved.rename(folder)
                finally:
                    context.close()
