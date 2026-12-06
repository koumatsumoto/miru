"""Changes are navigable without scanning more of the filesystem."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def _fixture_snapshot(git, files):
    return (
        git("status", "--porcelain=v1", "--untracked-files=all"),
        git("ls-files", "--stage", "-z"),
        tuple(file.read_bytes() if file.is_file() else None for file in files),
    )


def check_diff_navigation(browser, url, home, git_env):
    with TemporaryDirectory(prefix="diff-navigation-", dir=home) as directory:
        root = Path(directory)
        primary = root / "01-primary.txt"
        extra = root / "02-extra.txt"
        removed = root / "03-deleted.md"
        rename_source = root / "03-original.md"
        renamed = root / "03-renamed.md"
        added = root / "04-new.txt"
        archived = root / "retired/archived.txt"
        hidden = root / "closed/hidden-change.txt"
        hidden.parent.mkdir()
        archived.parent.mkdir()
        # Each block is distinct so the edits are separated by shared context.
        first = ("horizontal content " * 150 + "\nfirst-0\n\n \n\t \n") + "".join(f"first-{i}\n" for i in range(4, 80))
        second = "".join(f"second-{i}\n" for i in range(80))
        third = "".join(f"third-{i}\n" for i in range(80))
        last = "".join(f"last-{i}\n" for i in range(80))
        primary.write_text(first + 'const label = "<tag>";\n' + second + third + "remove\n\n" + last)
        extra_context = "".join(f"short-{i}\n" for i in range(120))
        extra_tail = "".join(f"tail-{i}\n" for i in range(80))
        extra.write_text(extra_context + "original\n" + extra_tail)
        removed.write_text("deleted on purpose\n")
        rename_source.write_text("# Before the rename\n\nPreserved paragraph\n", encoding="utf-8")
        archived.write_text("readable from Git\n")
        hidden.write_text("original\n")

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=git_env, check=True, capture_output=True, text=True,
            ).stdout

        git("init", "-q")
        git("add", primary.name, extra.name, removed.name, rename_source.name, str(hidden.relative_to(root)), str(archived.relative_to(root)))
        git("commit", "-qm", "before")
        git("mv", "--", rename_source.name, renamed.name)
        renamed.write_text(renamed.read_text(encoding="utf-8") + "\nOnly in the working tree\n", encoding="utf-8")
        primary.write_text(primary.read_text() + "intentionally staged\n")
        git("add", primary.name)
        primary.write_text(
            first + 'a standalone insertion\nconst label = "<bag>";\n' + second
            + "insert\n" + third + "\n" + last + "intentionally staged\n"
        )
        extra.write_text(extra_context + "right side only " * 150 + "\n" + extra_tail)
        removed.unlink()
        archived.unlink()
        archived.parent.rmdir()
        added.write_text("new content\n" + "added log entry\n" * 9_999)
        hidden.write_text("not opened without expanding\n")
        files = (primary, extra, removed, rename_source, renamed, added, hidden, archived)
        before = _fixture_snapshot(git, files)

        context = browser.new_context()
        page = context.new_page()
        requests = []
        endpoint = url + "/api"

        def record(request):
            if request.url == endpoint:
                request_body = request.post_data_json or {}
                if (request_body.get("context") or {}).get("root") == str(root):
                    requests.append(request_body["op"])

        page.on("request", record)
        tree = page.locator("#tree")

        def row(name):
            return tree.locator("button.tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^" + re.escape(name) + "$"))
            )

        try:
            page.goto(url)
            row(root.name).hover()
            folder_top_button(row(root.name)).click()
            deleted_folder = row(archived.parent.name)
            expect(deleted_folder).to_have_attribute(
                "aria-label", "retired · 削除済み · Gitの変更あり"
            )
            deleted_folder.press("Shift+F10")
            actions = page.get_by_role("menu", name="フォルダの操作", exact=True)
            expect(folder_top_button(deleted_folder)).to_have_count(0)
            expect(actions.get_by_role("menuitem")).to_have_text(["パスをコピー"])
            page.keyboard.press("Escape")
            expect(deleted_folder).to_be_focused()
            requests.clear()
            deleted_folder.hover()
            deleted_folder_dot = deleted_folder.locator(".change-dot")
            expect(deleted_folder_dot).to_be_visible()
            deleted_folder.press("Enter")
            expect(deleted_folder).to_have_attribute("aria-expanded", "true")
            row(archived.name).press("Enter")
            expect(page.locator(".diff-side .removed")).to_contain_text("readable from Git")
            expect(page.locator("#folder-name")).to_have_text(root.name)
            assert "top" not in requests, requests
            deleted_folder.press("Enter")
            expect(deleted_folder).to_have_attribute("aria-expanded", "false")

            deleted_file = row(removed.name)
            deleted_file_dot = deleted_file.locator(".change-dot")
            expect(deleted_file_dot).to_be_visible()
            assert deleted_folder_dot.bounding_box()["x"] == deleted_file_dot.bounding_box()["x"]
            requests.clear()
            deleted_file.press("Enter")
            expect(deleted_file).to_have_attribute("aria-current", "true")
            expect(page.locator(".diff-side .removed")).to_contain_text("deleted on purpose")
            expect(page.locator("[data-mode=diff]")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("[data-mode=preview]")).to_be_hidden()
            expect(page.locator("[data-mode=code]")).to_be_hidden()
            expect(page.locator("#external")).to_be_hidden()
            assert "read" not in requests, requests

            # Reload in the regular tab, not in a `miru diff` launch.
            requests.clear()
            page.reload(wait_until="domcontentloaded")
            expect(deleted_file).to_have_attribute("aria-current", "true")
            expect(page.locator(".diff-side .removed")).to_contain_text("deleted on purpose")
            expect(page.locator("#stage")).to_have_value("unstaged")
            assert "read" not in requests, requests

            # Recreating the selected file in the editor restores its requested Preview.
            # Sample synchronously after the mode flip, before the loading skeleton
            # timer could hide an old Diff left behind by the refresh.
            page.evaluate("""() => {
                const preview = document.querySelector('[data-mode=preview]');
                const content = document.querySelector('#content');
                const watch = new MutationObserver(() => {
                    if (preview.getAttribute('aria-pressed') !== 'true') return;
                    window.restoreKeptOldDiff = content.querySelector('.diff-grid') !== null;
                    watch.disconnect();
                });
                watch.observe(preview, {attributeFilter: ['aria-pressed']});
            }""")
            held_restore = {}

            def restore_operation(request):
                if request.url != endpoint:
                    return None
                payload = request.post_data_json or {}
                if (payload.get("context") or {}).get("root") == str(root):
                    return payload.get("op")
                return None

            def hold_restore(route):
                op = restore_operation(route.request)
                if op in ("read", "list"):
                    assert op not in held_restore
                    held_restore[op] = route
                else:
                    route.continue_()

            def create_during_read(name):
                page.locator("#folder-name").press("Shift+F10")
                page.once("dialog", lambda dialog: dialog.accept(name))
                page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")

            removed.write_text("# Recreated on disk\n", encoding="utf-8")
            page.route(endpoint, hold_restore)
            try:
                with (
                    page.expect_request(lambda request: restore_operation(request) == "read"),
                    page.expect_request(lambda request: restore_operation(request) == "list"),
                ):
                    create_during_read("new-during-restore.txt")
                expect(page.locator("body")).to_have_attribute("aria-busy", "true")
                held_restore.pop("read").continue_()
                expect(page.locator("[data-mode=preview]")).to_have_attribute("aria-pressed", "true")
                assert page.evaluate("window.restoreKeptOldDiff") is False
                expect(page.locator("#content .diff-grid")).to_have_count(0)
                expect(page.frame_locator("iframe.document-preview").locator("h1")).to_have_text(
                    "Recreated on disk"
                )
                held_restore.pop("list").continue_()
                expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            finally:
                for route in held_restore.values():
                    route.continue_()
                page.unroute(endpoint, hold_restore)
                removed.unlink()
                (root / "new-during-restore.txt").unlink()
            page.reload(wait_until="domcontentloaded")
            expect(deleted_file).to_have_attribute("aria-current", "true")
            expect(page.locator(".diff-side .removed")).to_contain_text("deleted on purpose")

            first_file = row(primary.name)
            expect(first_file.locator(".change-dot")).to_be_visible()
            first_file.click()
            page.get_by_role("button", name="差分", exact=True).click()

            next_change = page.get_by_role("button", name="次の変更", exact=True)
            previous_change = page.get_by_role("button", name="前の変更", exact=True)
            next_file = page.get_by_role("button", name="次の変更ファイル", exact=True)
            previous_file = page.get_by_role("button", name="前の変更ファイル", exact=True)
            position = page.locator(".diff-navigation-status")
            panes = page.locator(".diff-side")
            stage = page.get_by_role("combobox", name="比較対象", exact=True)
            expect(position).to_have_text("– / 3")
            expect(previous_change).to_be_disabled()
            expect(previous_file).to_be_disabled()

            old_inline = panes.first.locator(".diff-inline")
            new_inline = panes.last.locator(".diff-inline")
            expect(old_inline).to_have_text("t")
            expect(new_inline).to_have_text("b")
            assert old_inline.evaluate("(node) => node.offsetTop") == new_inline.evaluate(
                "(node) => node.offsetTop"
            )
            assert old_inline.evaluate("""node => {
              const range = document.createRange();
              range.selectNodeContents(node.parentElement);
              const selection = window.getSelection();
              selection.addRange(range);
              const text = selection.toString();
              selection.removeAllRanges();
              return text;
            }""") == 'const label = "<tag>";'
            # The line-number column supplies the height of an empty line.
            # Native selection in a real Git diff must distinguish it from a space-only line.
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
            for pane in (panes.first, panes.last):
                page.evaluate("navigator.clipboard.writeText('not copied')")
                body = pane.locator(".diff-line").first.locator("span").last
                copied = body.evaluate("""node => {
                  const text = node.firstChild;
                  const range = document.createRange();
                  range.setStart(text, text.data.indexOf("first-0"));
                  range.setEnd(text, text.data.indexOf("first-4") + 7);
                  const selection = window.getSelection();
                  selection.removeAllRanges();
                  selection.addRange(range);
                  return selection.toString();
                }""")
                expected = "first-0\n\n \n\t \nfirst-4"
                assert copied == expected, repr(copied)
                page.keyboard.press("ControlOrMeta+c")
                page.wait_for_function(
                    r"text => navigator.clipboard.readText().then(value => value.replace(/\r\n/g, '\n') === text)",
                    arg=expected,
                )
                page.evaluate("window.getSelection().removeAllRanges()")
            # Copy across an insertion and a deletion on both sides. Alignment
            # gaps are not source lines, but the real empty line after "remove" is.
            for pane, inserted, removed_line in ((panes.first, "", "remove\n"), (panes.last, "insert\n", "")):
                for start, end, middle in (
                    ("second-79", "third-0", inserted),
                    ("third-79", "last-0", removed_line + "\n"),
                ):
                    pane.evaluate("""(pane, [start, end]) => {
                      const text = [...pane.querySelectorAll(".diff-line > span:last-child")]
                        .map(el => el.firstChild).filter(n => n?.nodeType === Node.TEXT_NODE);
                      const a = text.find(n => n.data.includes(start));
                      const b = text.find(n => n.data.includes(end));
                      getSelection().setBaseAndExtent(a, a.data.indexOf(start), b, b.data.indexOf(end) + end.length);
                    }""", [start, end])
                    page.keyboard.press("ControlOrMeta+c")
                    page.wait_for_function(
                        r"text => navigator.clipboard.readText().then(value => value.replace(/\r\n/g, '\n') === text)",
                        arg=start + "\n" + middle + end,
                    )
            page.evaluate("getSelection().removeAllRanges()")
            for edit in (old_inline, new_inline):
                assert edit.evaluate("""node => getComputedStyle(node).backgroundColor !==
                  getComputedStyle(node.closest(".diff-line")).backgroundColor""")

            # Forced colors remove the normal red/green backgrounds. Unselected
            # additions and removals must still differ without changing the text columns.
            markers = [
                (panes.locator(f".{kind} .line-number").first, style)
                for kind, style in (("added", "solid"), ("removed", "dashed"), ("gap", "none"))
            ]
            columns = """gutter => {
              const box = gutter.getBoundingClientRect();
              const code = gutter.nextElementSibling.getBoundingClientRect();
              const style = getComputedStyle(gutter);
              return [code.left - box.left, Number.parseFloat(style.paddingRight) +
                Number.parseFloat(style.borderRightWidth)];
            }"""
            normal = [gutter.evaluate(columns) for gutter, _ in markers]
            for gutter, _ in markers:
                expect(gutter).to_have_css("border-right-style", "none")
            page.emulate_media(forced_colors="active")
            expect(old_inline).to_have_css("text-decoration-line", "underline")
            expect(new_inline).to_have_css("text-decoration-line", "underline")
            for (gutter, style), original in zip(markers, normal):
                expect(gutter).to_have_css("border-right-style", style)
                assert gutter.evaluate(columns) == original
            page.emulate_media(forced_colors="none")

            # Count a replacement on both panes as one stop. Do not move focus or horizontal scroll.
            requests.clear()
            # Native scroll events may deliver a vertical move and a horizontal
            # move from opposite panes in the same frame. Neither axis is lost.
            for index, offset in ((0, 40), (1, 80)):
                panes.evaluate_all("""(nodes, [index, offset]) => {
                    nodes[index].scrollTop = offset;
                    nodes[1-index].scrollLeft = offset;
                }""", [index, offset])
                page.wait_for_function("""offset => Array.from(document.querySelectorAll('.diff-side'))
                    .every(pane => pane.scrollTop === offset && pane.scrollLeft === offset)""",
                    arg=offset)
            panes.first.hover()
            page.mouse.wheel(90, 0)
            page.wait_for_function("""() => {
              const [left, right] = document.querySelectorAll('.diff-side');
              return left.scrollLeft > 80 && right.scrollLeft === left.scrollLeft;
            }""")
            horizontal = panes.evaluate_all("(nodes) => nodes.map(node => node.scrollLeft)")

            # Keep the before/after captions visible while reading wide rows.
            def captions_in_view():
                return panes.evaluate_all("""nodes => nodes.every(pane => {
                    const range = document.createRange();
                    range.selectNodeContents(pane.querySelector('strong'));
                    const text = range.getBoundingClientRect(), box = pane.getBoundingClientRect();
                    return text.left >= box.left && text.right <= box.right &&
                      text.top >= box.top && text.bottom <= box.bottom;
                })""")

            assert captions_in_view()
            next_change.press("Enter")
            expect(position).to_have_text("1 / 3")
            assert captions_in_view()
            expect(next_change).to_be_focused()
            expect(panes.locator(".removed[data-current-hunk]")).to_have_count(1)
            expect(panes.locator(".added[data-current-hunk]")).to_have_count(2)
            assert panes.evaluate_all("(nodes) => nodes[0].scrollTop > 0 && nodes[0].scrollTop === nodes[1].scrollTop")
            assert panes.evaluate_all("(nodes) => nodes.map(node => node.scrollLeft)") == horizontal
            next_change.press("Enter")
            expect(position).to_have_text("2 / 3")
            next_change.press("Enter")
            expect(position).to_have_text("3 / 3")
            expect(next_change).to_be_disabled()
            next_change.press("Enter")
            expect(position).to_have_text("3 / 3")
            previous_change.press("Enter")
            expect(position).to_have_text("2 / 3")

            stage.select_option("staged")
            expect(position).to_have_text("– / 1")
            next_change.press("Enter")
            expect(position).to_have_text("1 / 1")
            expect(panes.locator(".added[data-current-hunk]")).to_contain_text("intentionally staged")
            # Use the only available stage without losing the choice for files with both.
            next_file.press("Enter")
            expect(row(extra.name)).to_have_attribute("aria-current", "true")
            expect(stage).to_have_value("unstaged")
            expect(stage.locator('option[value="staged"]')).to_have_js_property("disabled", True)
            expect(position).to_have_text("– / 1")
            expect(page.locator("#content .diff-notice")).to_have_count(0)
            expect(next_file).to_be_focused()
            previous_file.press("Enter")
            expect(row(primary.name)).to_have_attribute("aria-current", "true")
            expect(stage).to_have_value("staged")
            stage.select_option("unstaged")
            expect(position).to_have_text("– / 3")

            for file in (extra, removed, renamed, added):
                if file == renamed:
                    # Leave the deleted file from its focused hunk control, without
                    # asking Playwright to focus the next file button for us.
                    expect(next_change).to_be_focused()
                    page.keyboard.press("Tab")
                    expect(previous_file).to_be_focused()
                    page.keyboard.press("Tab")
                    expect(next_file).to_be_focused()
                    page.keyboard.press("Enter")
                else:
                    next_file.press("Enter")
                expect(row(file.name)).to_have_attribute("aria-current", "true")
                expect(position).to_have_text("– / 1")
                if file == renamed:
                    expect(next_file).to_be_focused()
                    expect(row(rename_source.name)).to_have_count(0)
                    content = page.get_by_role("region", name="ファイルの内容", exact=True)
                    old_pane = content.get_by_role("region", name="変更前", exact=True)
                    new_pane = content.get_by_role("region", name="変更後", exact=True)
                    for target in (content, old_pane, new_pane):
                        page.keyboard.press("Tab")
                        expect(target).to_be_focused()
                    expect(old_pane).to_contain_text("Preserved paragraph")
                    expect(old_pane).not_to_contain_text("Only in the working tree")
                    expect(new_pane).to_contain_text("Only in the working tree")
                    for target in (old_pane, content, next_file, previous_file, next_change, previous_change, stage):
                        page.keyboard.press("Shift+Tab")
                        expect(target).to_be_focused()

                    # A staged rename can change the path without changing the text.
                    page.keyboard.press("End")
                    expect(stage).to_have_value("staged")
                    expect(stage).to_be_focused()
                    expect(position).to_have_attribute("role", "status")
                    expect(position).to_have_text("本文の変更なし")
                    expect(next_change).to_be_disabled()
                    for pane in (old_pane, new_pane):
                        expect(pane).to_contain_text("Preserved paragraph")
                        expect(pane).not_to_contain_text("Only in the working tree")
                    page.keyboard.press("Home")
                    expect(stage).to_have_value("unstaged")
                    expect(stage).to_be_focused()
                    expect(position).to_have_text("– / 1")

                    # An external save during a comparison must also reach the rendered
                    # Markdown, without listing the tree or asking Git for stages again.
                    original = renamed.read_bytes()
                    try:
                        renamed.write_bytes(original.replace(b"Before the rename", b"Saved during comparison"))
                        start = len(requests)
                        page.locator("[data-mode=preview]").press("Enter")
                        expect(page.frame_locator("iframe.document-preview").locator("h1")).to_have_text(
                            "Saved during comparison"
                        )
                        assert requests[start:] == ["read"], requests[start:]
                    finally:
                        renamed.write_bytes(original)
                    page.locator("[data-mode=diff]").press("Enter")
                    expect(new_pane).to_contain_text("Only in the working tree")

                    # A keyboard user must not lose focus to the document body when a
                    # new read fails and the active Preview button becomes unavailable.
                    preview = page.locator("[data-mode=preview]")

                    def is_read(request):
                        return request.url == endpoint and (request.post_data_json or {}).get("op") == "read"

                    for move_focus in (False, True):
                        def fail_read(route):
                            if not is_read(route.request):
                                route.continue_()
                                return
                            # Request observation can precede interception. Move focus
                            # while the read is held, then deliver the failure.
                            if move_focus:
                                page.locator("#query").focus()
                            route.fulfill(status=503, json={"error": "本文を取得できません。"})

                        page.route(endpoint, fail_read)
                        try:
                            with page.expect_request(is_read):
                                preview.press("Enter")
                            expect(preview).to_be_hidden()
                            expect(page.locator("#status")).to_have_text("本文を取得できません。")
                            expect(new_pane).to_contain_text("Only in the working tree")
                            expect(page.locator("#query") if move_focus else content).to_be_focused()
                        finally:
                            page.unroute(endpoint, fail_read)
                        if not move_focus:
                            row(renamed.name).click()
                            expect(page.locator("[data-mode=diff]")).to_be_enabled()
                            page.locator("[data-mode=diff]").press("Enter")
                            expect(new_pane).to_contain_text("Only in the working tree")
                if file == extra:
                    panes.last.hover()
                    page.mouse.wheel(90, 0)
                    page.wait_for_function("() => document.querySelector('.diff-side:last-child').scrollLeft > 0")
                    page.evaluate("async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }")
                    one_sided = panes.evaluate_all("(nodes) => nodes.map(node => node.scrollLeft)")
                    assert one_sided[0] == 0 and one_sided[1] > 0
                next_change.press("Enter")
                expect(position).to_have_text("1 / 1")
                if file == extra:
                    page.evaluate("async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }")
                    assert panes.evaluate_all("(nodes) => nodes.every(node => node.scrollTop > 0)")
                    assert panes.evaluate_all("(nodes) => nodes.map(node => node.scrollLeft)") == one_sided
                    expect(next_change).to_be_focused()
                if file == added:
                    gutter = panes.last.locator(".added .line-number")
                    # A whole-file addition still supported by the diff can reach five digits.
                    assert gutter.text_content().splitlines()[-1] == "10000"
                    assert gutter.evaluate("""element => {
                      const text = element.firstChild;
                      const range = document.createRange();
                      range.setStart(text, text.length - 5);
                      range.setEnd(text, text.length);
                      const line = range.getBoundingClientRect();
                      const box = element.getBoundingClientRect();
                      const padding = Number.parseFloat(getComputedStyle(element).paddingRight);
                      return line.width > 0 && line.left >= box.left - 0.1 &&
                        line.right <= box.right - padding + 0.1;
                    }""")
            expect(next_file).to_be_disabled()
            next_file.press("Enter")
            expect(row(added.name)).to_have_attribute("aria-current", "true")
            expect(row(hidden.name)).to_have_count(0)
            assert not {"list", "list-batch", "tree-git", "tree-search"}.intersection(requests), requests
            # Only changes in the current name filter contribute to file navigation.
            page.get_by_role("button", name="絞り込み", exact=True).click()
            page.locator("#tree-query").fill(added.name)
            expect(row(extra.name)).to_have_count(0)
            expect(previous_file).to_be_disabled()
            previous_file.press("Enter")
            expect(row(added.name)).to_have_attribute("aria-current", "true")

            def unavailable(route):
                if (route.request.post_data_json or {}).get("op") == "diff":
                    route.fulfill(json={"message": "差分の取得に失敗しました。"})
                else:
                    route.continue_()

            page.locator("[data-mode=code]").click()
            expect(page.locator("#content pre.code")).to_contain_text("new content")
            page.route(endpoint, unavailable)
            page.get_by_role("button", name="差分", exact=True).click()
            expect(page.locator("#content .message")).to_have_text("差分の取得に失敗しました。")
            expect(position).to_have_text("変更位置を表示できません")
            expect(next_change).to_be_disabled()
            expect(previous_change).to_be_disabled()
            page.unroute(endpoint, unavailable)
            # A failed worker and a failed Git read can both be retried with the
            # selected Diff button, without navigating away or switching stages.
            page.evaluate("""() => {
                const post = Worker.prototype.postMessage;
                Worker.prototype.postMessage = function (...args) {
                    if (args[0]?.op === 'diff') {
                        Worker.prototype.postMessage = post;
                        throw new Error('test: comparison worker temporarily unavailable');
                    }
                    return post.apply(this, args);
                };
            }""")
            diff_button = page.get_by_role("button", name="差分", exact=True)
            diff_button.click()
            expect(page.locator("#content .message")).to_contain_text("差分を計算できませんでした")
            requests.clear()
            diff_button.click()
            expect(panes.last.locator(".added")).to_contain_text("new content")
            expect(position).to_have_text("– / 1")
            assert requests.count("diff") == 1 and "read" not in requests, requests
            assert _fixture_snapshot(git, files) == before
        finally:
            context.close()

    _check_diff_navigation_with_collapsed_selection(browser, url, home, git_env)
    _check_diff_navigation_at_comparison_limits(browser, url, home, git_env)
    _check_source_position_across_diff(browser, url, home, git_env)


def _check_diff_navigation_with_collapsed_selection(browser, url, home, git_env):
    with TemporaryDirectory(prefix="collapsed-diff-navigation-", dir=home) as directory:
        root = Path(directory)
        left = "01-visible/beside-left.txt"
        selected_path = "02-held/current.txt"
        hidden = ("02-held/almost-before.txt", "02-held/near-after.txt")
        right = "03-visible/beside-right.txt"
        other = "04-unopened/never-listed.txt"
        paths = (left, selected_path, *hidden, right, other)
        files = tuple(root / name for name in paths)

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=git_env, check=True, capture_output=True, text=True,
            ).stdout

        for file, name in zip(files, paths):
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(f"base {name}\n", encoding="utf-8")
        git("init", "-q")
        git("add", "--", *paths)
        git("commit", "-qm", "base")
        for file, name in zip(files, paths):
            file.write_text(f"staged {name}\n", encoding="utf-8")
        git("add", "--", *paths)
        before = _fixture_snapshot(git, files)

        context = browser.new_context()
        page = context.new_page()
        tree = page.locator("#tree")
        panel = page.locator("#content .diff-side").last
        stage = page.locator("#stage")
        toggle = page.get_by_role("button", name="絞り込み", exact=True)
        selected = page.locator("#file-name")
        diff = page.get_by_role("button", name="差分", exact=True)
        previous = page.get_by_role("button", name="前の変更ファイル", exact=True)
        following = page.get_by_role("button", name="次の変更ファイル", exact=True)
        requests = []

        def row(label):
            return tree.locator("button.tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^" + re.escape(label) + "$"))
            )

        def record(request):
            if request.url == url + "/api":
                payload = request.post_data_json or {}
                if (payload.get("context") or {}).get("root") == str(root):
                    requests.append(payload["op"])

        page.on("request", record)
        try:
            page.goto(url)
            row(root.name).hover()
            folder_top_button(row(root.name)).click()
            # Keyboard input must target the new interactive tree, not an inert navigation frame.
            expect(page.locator("#folder-name")).to_have_text(root.name)
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            toggle.press("Enter")
            query = page.locator("#tree-query")
            changed_only = page.get_by_role("checkbox", name="変更ファイルのみ", exact=True)
            changed_only.check()
            expect(changed_only).to_be_checked()
            query.press("Escape")
            expect(toggle).to_have_attribute("data-active", "")
            for folder in ("01-visible", "03-visible"):
                row(folder).press("Enter")
                expect(row(folder)).to_have_attribute("aria-expanded", "true")

            group = row("02-held")
            current = row(Path(selected_path).name)
            for action, target in ((following, right), (previous, left)):
                group.press("Enter")
                current.press("Enter")
                expect(diff).to_be_enabled()
                diff.press("Enter")
                expect(stage).to_have_value("staged")
                expect(panel).to_contain_text(f"staged {selected_path}")
                group.press("Enter")
                expect(group).to_have_attribute("aria-expanded", "false")
                expect(current).to_be_hidden()
                expect(current).to_have_attribute("aria-current", "true")
                for filename in hidden:
                    expect(row(Path(filename).name)).to_be_hidden()
                expect(panel).to_contain_text(f"staged {selected_path}")
                expect(previous).to_be_enabled()
                expect(following).to_be_enabled()

                requests.clear()
                action.press("Enter")
                expect(row(Path(target).name)).to_have_attribute("aria-current", "true")
                expect(panel).to_contain_text(f"staged {target}")
                expect(stage).to_have_value("staged")
                expect(action).to_be_disabled()
                expect(action).to_be_focused()
                page.keyboard.press("Enter")
                expect(selected).to_have_text(Path(target).name)
                expect(action).to_be_focused()
                expect(toggle).to_have_attribute("data-active", "")
                assert requests.count("diff") == 1, requests
                assert set(requests) <= {"diff", "diff-stages", "read"}, requests

            # Unlike collapsing a known row, a name filter can remove the anchor entirely.
            group.press("Enter")
            current.press("Enter")
            expect(diff).to_be_enabled()
            diff.press("Enter")
            toggle.press("Enter")
            query.fill("beside-")
            expect(row(left)).to_be_visible()
            expect(row(right)).to_be_visible()
            expect(current).to_have_count(0)
            expect(selected).to_have_text(Path(selected_path).name)
            expect(previous).to_be_disabled()
            expect(following).to_be_disabled()
            expect(changed_only).to_be_checked()
            query.press("Escape")
            row(left).press("Enter")
            expect(diff).to_be_enabled()
            diff.press("Enter")
            following.press("Enter")
            expect(row(right)).to_have_attribute("aria-current", "true")
            expect(panel).to_contain_text(f"staged {right}")
            expect(stage).to_have_value("staged")
            expect(following).to_be_focused()
            expect(toggle).to_have_attribute("data-active", "")
            expect(row(Path(other).name)).to_have_count(0)
            assert _fixture_snapshot(git, files) == before

            # The displayed badge can outlive the edit it describes. A keyboard
            # reader should land on the fallback source, not at the start of the page.
            (root / left).write_text(f"base {left}\n", encoding="utf-8")
            git("add", "--", left)
            after_edit = _fixture_snapshot(git, files)
            content = page.locator("#content")
            endpoint = url + "/api"
            for move_focus, stages_fail in ((False, False), (True, False), (False, True)):
                row(right).press("Enter")
                expect(panel).to_contain_text(f"staged {right}")
                held = []

                def hold_stages(route):
                    if route.request.post_data_json.get("op") == "diff-stages":
                        held.append(route)
                    else:
                        route.continue_()

                page.route(endpoint, hold_stages)
                with page.expect_request(lambda request: request.url == endpoint
                                         and request.post_data_json.get("op") == "diff-stages"):
                    previous.press("Enter")
                expect(row(left)).to_have_attribute("aria-current", "true")
                expect(previous).to_be_focused()
                if move_focus:
                    toggle.focus()
                    expect(toggle).to_be_focused()
                assert len(held) == 1
                if stages_fail:
                    held.pop().fulfill(status=503, json={"error": "Git temporarily unavailable"})
                else:
                    held.pop().continue_()
                expect(content.locator("pre.code")).to_contain_text(f"base {left}")
                expect(page.locator("#diff-options")).to_be_hidden()
                status = page.locator("#status")
                if stages_fail:
                    expect(status).to_have_text("差分を取得できませんでした。ファイルを選び直して再試行してください。")
                else:
                    expect(status).to_be_empty()
                expect(toggle if move_focus else content).to_be_focused()
                if not move_focus:
                    page.keyboard.press("Tab")
                    expect(content.get_by_role("group", name="コードの行番号")).to_be_focused()
                page.unroute(endpoint, hold_stages)
            row(right).press("Enter")
            expect(panel).to_contain_text(f"staged {right}")
            expect(page.locator("#status")).to_be_empty()
            assert _fixture_snapshot(git, files) == after_edit
        finally:
            context.close()


def _check_diff_navigation_at_comparison_limits(browser, url, home, git_env):
    with TemporaryDirectory(prefix="diff-limits-", dir=home) as directory:
        root = Path(directory)
        normal, line_limit, work_limit = files = tuple(
            root / name for name in ("01-normal.txt", "02-line-limit.txt", "03-work-limit.txt")
        )

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=git_env, check=True, capture_output=True, text=True,
            ).stdout

        normal.write_bytes(b"old first\nshared\nold last\n")
        line_limit.write_bytes(b"same\n" * 15_000)
        work_limit.write_bytes(b"left\n" * 750 + b"middle\n" + b"left\n" * 750)
        git("init", "-q")
        git("add", "--", *(file.name for file in files))
        git("commit", "-qm", "before")
        normal.write_bytes(b"new first\nshared\nnew last\n")
        line_limit.write_bytes(b"same\n" * 15_000 + b"one more\n")
        work_limit.write_bytes(b"right\n" * 750 + b"middle\n" + b"right\n" * 750)
        before = _fixture_snapshot(git, files)

        context = browser.new_context()
        page = context.new_page()
        content = page.locator("#content")
        selected = page.locator("#file-name")
        position = page.locator(".diff-navigation-status")
        previous = page.get_by_role("button", name="前の変更", exact=True)
        following = page.get_by_role("button", name="次の変更", exact=True)
        previous_file = page.get_by_role("button", name="前の変更ファイル", exact=True)
        following_file = page.get_by_role("button", name="次の変更ファイル", exact=True)

        def row(name):
            return page.locator("#tree button.tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^" + re.escape(name) + "$"))
            )

        def expect_unavailable(message):
            expect(content.locator(".message")).to_contain_text(message)
            expect(position).to_have_text("変更位置を表示できません")
            expect(content.locator(".diff-grid")).to_have_count(0)
            expect(previous).to_be_disabled()
            expect(following).to_be_disabled()

        try:
            page.goto(url)
            row(root.name).hover()
            folder_top_button(row(root.name)).click()
            row(normal.name).click()
            page.get_by_role("button", name="差分", exact=True).click()
            expect(position).to_have_text("– / 2")
            following.press("Enter")
            expect(position).to_have_text("1 / 2")
            expect(content.locator("[data-current-hunk]").first).to_be_attached()

            # Hold arrival of one real Git reply, even after its original selection is aborted.
            page.evaluate("""() => {
                const original = window.fetch;
                window.fetch = async function(input, init) {
                    if (input !== '/api' || JSON.parse(init.body).op !== 'diff')
                        return original.call(this, input, init);
                    window.fetch = original;
                    const response = await original.call(this, input, init);
                    const body = await response.json();
                    response.json = () => new Promise(resolve => {
                        window.releaseOldDiff = () => resolve(body);
                    });
                    return response;
                };
            }""")
            following_file.press("Enter")
            expect(selected).to_have_text(line_limit.name)
            page.wait_for_function("() => typeof window.releaseOldDiff === 'function'")
            expect(position).to_have_text("読み込み中")
            expect(previous).to_be_disabled()
            expect(following).to_be_disabled()
            expect(content.locator("[data-current-hunk]")).to_have_count(0)

            following_file.press("Enter")
            expect(selected).to_have_text(work_limit.name)
            expect_unavailable("この差分は複雑すぎるため表示できません")
            expect(following_file).to_be_focused()
            page.evaluate("""async () => {
                window.releaseOldDiff();
                await new Promise(requestAnimationFrame);
            }""")
            expect(selected).to_have_text(work_limit.name)
            expect_unavailable("この差分は複雑すぎるため表示できません")

            previous_file.press("Enter")
            expect(selected).to_have_text(line_limit.name)
            expect_unavailable("行数が多すぎます")
            previous_file.press("Enter")
            expect(selected).to_have_text(normal.name)
            expect(position).to_have_text("– / 2")
            expect(previous).to_be_disabled()
            expect(following).to_be_enabled()
            expect(content.locator("[data-current-hunk]")).to_have_count(0)
            following.press("Enter")
            expect(position).to_have_text("1 / 2")
            assert _fixture_snapshot(git, files) == before
        finally:
            context.close()


def _check_source_position_across_diff(browser, url, home, git_env):
    with TemporaryDirectory(prefix="diff-return-to-source-", dir=home) as directory:
        root = Path(directory)
        primary = root / "primary.txt"
        other = root / "other.txt"
        lines = [f"{i:03} 原文" for i in range(1, 121)]
        lines[39] = "SecondMarker"
        lines[66] = "FirstMarker " + "wide " * 80

        def write_primary():
            primary.write_text("\n".join(lines) + "\n", encoding="utf-8")

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=git_env, check=True, capture_output=True, text=True,
            ).stdout

        write_primary()
        other.write_text("other base\n", encoding="utf-8")
        git("init", "-q")
        git("add", "--", primary.name, other.name)
        git("commit", "-qm", "before")
        lines[21] = "staged edit"
        write_primary()
        git("add", "--", primary.name)
        lines[43] = "working copy edit"
        write_primary()
        other.write_text("other edited\n", encoding="utf-8")
        before = _fixture_snapshot(git, (primary, other))

        context = browser.new_context(viewport={"width": 1050, "height": 720})
        context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
        page = context.new_page()
        try:
            page.goto(url)
            tree = page.locator("#tree")
            folder = tree.get_by_role("button", name=root.name, exact=True)
            folder.hover()
            folder_top_button(folder).click()
            code = page.locator("[data-mode=code]")
            diff = page.locator("[data-mode=diff]")
            content = page.locator("#content")
            gutter = page.get_by_role("group", name="コードの行番号")
            selection = gutter.locator(".code-range-status")
            new_side = content.get_by_role("region", name="変更後")
            next_change = page.get_by_role("button", name="次の変更", exact=True)
            next_file = page.get_by_role("button", name="次の変更ファイル", exact=True)
            previous_file = page.get_by_role("button", name="前の変更ファイル", exact=True)

            operations = []
            endpoint = url + "/api"

            def operation(request):
                if request.url == endpoint:
                    return request.post_data_json.get("op")

            def record(request):
                op = operation(request)
                if op:
                    operations.append(op)

            page.on("request", record)

            def find(marker, line):
                page.locator("#query").fill(marker)
                page.get_by_role("button", name="全文", exact=True).click()
                results = page.locator("#results")
                results.get_by_role("button", name=f"{primary.name}:{line}", exact=False).press("Enter")
                expect(code).to_have_attribute("aria-pressed", "true")
                expect(selection).to_have_text(f"{line}行を選択")

            def position():
                return content.evaluate("el => [el.scrollLeft, el.scrollTop]")

            def compare():
                expect(diff).to_be_enabled()
                diff.press("Enter")

            def hold_source():
                # Delay JSON after the response arrived so the old reply can run
                # even after abort cancels its UI action.
                page.evaluate("""() => {
                  delete window.releaseOldSource;
                  const original = window.fetch;
                  window.fetch = async function(url, options) {
                    if (url !== '/api' || JSON.parse(options.body).op !== 'read')
                      return original.call(this, url, options);
                    window.fetch = original;
                    const response = await original.call(this, url, options);
                    const body = await response.json();
                    response.json = () => new Promise(resolve => {
                      window.releaseOldSource = () => resolve(body);
                    });
                    return response;
                  };
                }""")
                code.press("Enter")
                page.wait_for_function("() => typeof window.releaseOldSource === 'function'")

            def release_source():
                page.evaluate("""async () => {
                  window.releaseOldSource();
                  await new Promise(requestAnimationFrame);
                  await new Promise(requestAnimationFrame);
                }""")

            # Review a working-tree match, compare both Git stages, then continue reading.
            find("FirstMarker", 67)
            gutter.press("Shift+ArrowDown")
            gutter.press("Shift+ArrowDown")
            content.evaluate("el => el.scrollLeft = 237")
            before_diff = position()
            assert min(before_diff) > 0
            compare()
            expect(new_side).to_contain_text("working copy edit")
            page.get_by_role("combobox", name="比較対象").select_option("staged")
            expect(new_side).to_contain_text("staged edit")
            expect(new_side).not_to_contain_text("working copy edit")
            next_change.press("Enter")
            expect(page.locator(".diff-navigation-status")).to_have_text("1 / 1")
            # Refresh the same comparison via the Explorer's existing create action.
            page.locator("#folder-name").press("Shift+F10")
            page.once("dialog", lambda dialog: dialog.accept("temp.txt"))
            page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
            expect(tree.get_by_text("temp.txt", exact=True)).to_be_visible()
            expect(content).not_to_have_attribute("aria-busy", "true")
            expect(new_side).to_contain_text("staged edit")
            saved_line = lines[44]
            hold_source()
            compare()
            expect(new_side).to_contain_text("staged edit")
            # Another editor can save the file while we are still reading its comparison.
            lines[44] = "Saved in another editor"
            write_primary()
            operations.clear()
            code.press("Enter")
            expect(selection).to_have_text("67〜69行を選択")
            expect(content.locator("pre.code")).to_contain_text("Saved in another editor")
            assert operations == ["read"], operations
            release_source()
            expect(content.locator("pre.code")).to_contain_text("Saved in another editor")
            assert position() == before_diff
            assert content.locator("pre.code").text_content() == primary.read_text(encoding="utf-8")
            gutter.press("Shift+F10")
            page.get_by_role("menuitem", name="行のパスをコピー").press("Enter")
            assert page.evaluate("navigator.clipboard.readText()") == f"{primary.name}:67-69"

            # Do not carry the old selection and offset through a different file.
            compare()
            expect(new_side).to_contain_text("staged edit")
            hold_source()
            compare()
            expect(previous_file).to_be_enabled()
            previous_file.press("Enter")
            expect(new_side).to_contain_text("other edited")
            code.press("Enter")
            expect(selection).to_be_empty()
            release_source()
            expect(content.locator("pre.code")).to_have_text("other edited")
            assert position() == [0, 0]
            compare()
            expect(next_file).to_be_enabled()
            next_file.press("Enter")
            expect(new_side).to_contain_text("staged edit")
            code.press("Enter")
            expect(selection).to_be_empty()
            assert position() == [0, 0]

            # An explicit new match in the same file takes priority over the parked range.
            find("FirstMarker", 67)
            compare()
            expect(new_side).to_contain_text("staged edit")
            find("SecondMarker", 40)
            left, top = position()
            assert left == 0 and 0 < top < before_diff[1]

            # A transient source failure still shows the known stage, not cached source
            # or an empty diff. An in-app refresh can try the same source again.
            compare()
            expect(new_side).to_contain_text("staged edit")

            def fail_read(route):
                if operation(route.request) == "read":
                    route.fulfill(status=503, json={"error": "原文を一時的に取得できません。"})
                else:
                    route.continue_()

            page.route(endpoint, fail_read)
            try:
                with page.expect_request(lambda request: operation(request) == "read"):
                    code.press("Enter")
                expect(page.locator("#status")).to_have_text("原文を一時的に取得できません。")
                expect(new_side).to_contain_text("staged edit")
                expect(content).to_be_focused()
                expect(content.locator("pre.code")).to_have_count(0)
            finally:
                page.unroute(endpoint, fail_read)
            page.locator("#folder-name").press("Shift+F10")
            page.once("dialog", lambda dialog: dialog.accept("retry.txt"))
            page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
            expect(selection).to_have_text("40行を選択")
            expect(content.locator("pre.code")).to_contain_text("Saved in another editor")
            assert position() == [left, top]

            # A sibling action can publish its own success while the reader falls
            # back. Both the successful action and the source error must remain clear.
            page.route(endpoint, fail_read)
            try:
                page.locator("#folder-name").press("Shift+F10")
                page.once("dialog", lambda dialog: dialog.accept("created-during-failure.txt"))
                page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
                expect(page.locator("#status")).to_have_text("「created-during-failure.txt」を追加しました。")
                expect(new_side).to_contain_text("staged edit")
                expect(content.locator(".diff-notice > .message")).to_contain_text(
                    "原文を一時的に取得できません。"
                )
            finally:
                page.unroute(endpoint, fail_read)
            page.locator("#folder-name").press("Shift+F10")
            page.once("dialog", lambda dialog: dialog.accept("created-after-recovery.txt"))
            page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
            expect(selection).to_have_text("40行を選択")
            expect(content.locator(".diff-notice")).to_have_count(0)
            assert position() == [left, top]

            lines[44] = saved_line
            write_primary()
            (root / "retry.txt").unlink()
            (root / "temp.txt").unlink()
            (root / "created-during-failure.txt").unlink()
            (root / "created-after-recovery.txt").unlink()
            assert _fixture_snapshot(git, (primary, other)) == before
        finally:
            context.close()
