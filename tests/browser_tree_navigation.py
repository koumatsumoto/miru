"""The ordinary Explorer and its late Git updates remain scoped to the displayed top."""
import os
from pathlib import Path
import re
import subprocess
import tempfile

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_tree_navigation(browser, url, home, env):
    check_changed_folder_after_revert(browser, url, home, env)
    check_late_git_notice_after_search(browser, url, home, env)
    check_splitter_gesture_completion(browser, url)
    check_hidden_splitter_returns_focus_to_explorer(browser, url)
    check_dragging_splitter_then_narrowing_window(browser, url)
    check_filter_panel_after_scroll(browser, url, home)
    check_folder_focus_after_file_mutation(browser, url, home)
    check_alias_children_controls(browser, url, home, env)
    endpoint = url + "/api"
    with tempfile.TemporaryDirectory(prefix="tree-navigation-", dir=home) as fixture:
        old_top = Path(fixture)
        new_top = old_top / "new-top"
        new_top.mkdir()
        (old_top / "old-note.txt").write_text("old base", encoding="utf-8")
        (new_top / "new-note.txt").write_text("new base", encoding="utf-8")
        for args in (
            ["init", "--quiet"],
            ["add", "--", "old-note.txt", "new-top/new-note.txt"],
            ["-c", "user.name=Miru Browser", "-c", "user.email=fixture@localhost",
             "commit", "--quiet", "-m", "base"],
        ):
            subprocess.run(["git", "-C", os.fspath(old_top), *args], env=env, check=True)
        (old_top / "old-note.txt").write_text("old tree content", encoding="utf-8")
        (new_top / "new-note.txt").write_text("new tree content", encoding="utf-8")

        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        failed = []
        fail_next = True

        def fail_once(route):
            nonlocal fail_next
            request = route.request.post_data_json
            if (
                request.get("op") == "list"
                and request.get("context", {}).get("root") == str(new_top)
                and fail_next
            ):
                fail_next = False
                failed.append(request)
                route.fulfill(status=503, json={"error": "new top listing unavailable"})
            else:
                route.continue_()

        try:
            page.goto(url)
            heading = page.locator("#folder-name")
            tree = page.locator("#tree")
            folder_top_button(page.get_by_role("button", name=old_top.name, exact=True)).press("Enter")
            expect(heading).to_have_attribute("title", str(old_top))
            expect(page.get_by_role("button", name=re.compile(r"^old-note\.txt"))
                   .locator(".change-dot")).to_be_visible()
            # Store the genuine responses, but deliver them after navigation even though
            # their browser AbortSignals have fired. No server state is synthesized.
            page.evaluate("""() => {
              const original = window.fetch;
              window.fetch = async (url, init) => {
                if (url !== "/api") return original(url, init);
                const { op, context } = JSON.parse(init.body);
                if (context?.root !== document.querySelector("#folder-name").title ||
                    !["tree-git", "search"].includes(op))
                  return original(url, init);
                const key = op === "tree-git" ? "oldBadges" : "oldPaths";
                if (document.body.dataset[key]) return original(url, init);
                document.body.dataset[key] = "capturing";
                const response = await original(url, init);
                const value = await response.json();
                const expected = op === "tree-git"
                  ? value.git === "ready" && Object.values(value.folders).some(folder => folder.changedIds.length)
                  : value.results.some(entry => entry.displayPath === "old-note.txt");
                if (!response.ok || !expected) throw new Error("Missing the real result from the old top");
                init.signal.addEventListener("abort", () => document.body.dataset[key] = "aborted", {once: true});
                document.body.dataset[key] = "held";
                return new Promise(resolve => window[key] = () => resolve(Response.json(value)));
              };
            }""")
            page.get_by_role("button", name="絞り込み", exact=True).click()
            page.locator("#exclude-git").uncheck()
            expect(page.locator("body")).to_have_attribute("data-old-badges", "held")
            page.locator("#query").fill("old-note")
            expect(page.locator("body")).to_have_attribute("data-old-paths", "held")
            # The target state succeeds, but its first ordinary listing is unavailable.
            # A retry must remain in the new top and must not repeat navigation.
            page.route(endpoint, fail_once)
            folder_top_button(page.get_by_role("button", name="new-top", exact=True)).press("Enter")
            expect(heading).to_have_attribute("title", str(new_top))
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(page.locator("#status")).to_have_text("new top listing unavailable")
            expect(page.locator("body")).to_have_attribute("data-old-paths", "aborted")
            expect(page.locator("body")).to_have_attribute("data-old-badges", "aborted")
            page.evaluate("""async () => {
              window.oldPaths();
              window.oldBadges();
              await new Promise(requestAnimationFrame);
              await new Promise(requestAnimationFrame);
            }""")
            expect(page.locator("#status")).to_have_text("new top listing unavailable")
            expect(page.locator("#search-panel")).to_be_hidden()
            expect(page.locator("#results")).to_be_empty()
            expect(page.locator("#query")).to_have_value("")
            expect(tree).not_to_contain_text("old-note.txt")
            expect(heading).to_be_focused()
            heading.press("Shift+F10")
            retry = page.get_by_role("menuitem", name="再試行", exact=True)
            expect(retry).to_be_visible()
            recovery_requests = []

            def track_recovery(request):
                if request.url == endpoint:
                    recovery_requests.append(request.post_data_json)

            page.on("request", track_recovery)
            with page.expect_request(lambda request: request.url == endpoint
                                     and request.post_data_json.get("op") == "list") as listing:
                retry.press("Enter")
            request = listing.value.post_data_json
            assert request["id"] == failed[0]["id"]
            assert request["context"]["root"] == str(new_top)
            assert request["phase"] == "plain"
            expect(page.locator("#status")).to_be_empty()
            expect(heading).to_be_focused()
            row = page.get_by_role("button", name=re.compile(r"^new-note\.txt"))
            expect(row.locator(".change-dot")).to_be_visible()
            page.remove_listener("request", track_recovery)
            assert [item["op"] for item in recovery_requests] == ["list", "tree-git"]
            assert all(item["context"]["root"] == str(new_top) for item in recovery_requests)
            expect(tree).not_to_contain_text("old-note.txt")
            row.press("Enter")
            expect(row).to_be_focused()
            expect(page.locator("#content")).to_contain_text("new tree content")
            page.locator("#query").fill("new-note")
            expect(page.locator("#results")).to_contain_text("new-note.txt")
            expect(page.locator("#results")).not_to_contain_text("old-note.txt")

            # A successful open from header search commits the new top too. Restoring
            # the old query would show a suggestion that belonged to the previous scope.
            page.locator("#parent").press("Enter")
            expect(heading).to_have_attribute("title", str(old_top))
            page.locator("#query").fill("new-top")
            result = page.locator("#results").get_by_role("button", name="▸ new-top", exact=True)
            expect(result).to_be_visible()
            fail_next = True
            result.press("Enter")
            expect(heading).to_have_attribute("title", str(new_top))
            expect(page.locator("#status")).to_have_text("new top listing unavailable")
            expect(heading).to_be_focused()
            expect(page.locator("#query")).to_have_value("")
            expect(page.locator("#search-panel")).to_be_hidden()
            assert len(failed) == 2
        finally:
            page.close()

        with tempfile.TemporaryDirectory(prefix="no-repository-", dir=home) as plain:
            check_late_git_filter_focus(browser, url, Path(plain))

        check_moved_folder_retry_focus(browser, url, old_top)
        for change_git, manual in ((False, True), (True, False), (True, True)):
            check_manual_expansion_takes_over_restoration(browser, url, old_top, change_git, manual)
        check_saved_selection_during_folder_restoration(browser, url, old_top)
        check_filter_scope_recovery(browser, url, old_top)


def check_changed_folder_after_revert(browser, url, home, env):
    """An open folder's empty result describes its own, possibly partial Git snapshot."""
    with tempfile.TemporaryDirectory(prefix="reverted-folders-", dir=home) as fixture:
        root = Path(fixture)
        folders = [root / name for name in ("first", "second")]
        for folder in folders:
            folder.mkdir()
            (folder / "tracked.txt").write_text("base", encoding="utf-8")
        for args in (("init", "-q"), ("add", "."), ("-c", "user.name=Miru", "-c",
                     "user.email=fixture@localhost", "commit", "-qm", "base")):
            subprocess.run(["git", "-C", str(root), *args], env=env, check=True)
        for batched in (False, True):
            for partial in (False, True):
                if partial and (os.name != "posix" or os.geteuid() == 0):
                    continue
                for folder in folders:
                    (folder / "tracked.txt").write_text("changed", encoding="utf-8")
                page = browser.new_page()
                blocked = root / "unreadable"
                try:
                    page.goto(url)
                    folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
                    expect(page.locator("#folder-name")).to_have_attribute("title", str(root))
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    expect(page.get_by_role("button", name="first · Gitの変更あり", exact=True)).to_be_visible()
                    page.get_by_role("button", name="絞り込み", exact=True).press("Enter")
                    page.locator("#changed-only").check()
                    page.locator("#tree-query").press("Escape")
                    rows = [page.get_by_role("button", name=f"{f.name} · Gitの変更あり", exact=True)
                            for f in folders]
                    for row in rows:
                        expect(row).to_be_visible()
                    for folder in folders:
                        (folder / "tracked.txt").write_text("base", encoding="utf-8")
                    if partial:
                        blocked.mkdir()
                        (blocked / "untracked.txt").touch()
                        blocked.chmod(0)
                    if batched:
                        page.locator("#folder-name").press("Shift+F10")
                        action = page.get_by_role("menuitem", name="フォルダ内を全て展開")
                    else:
                        action = rows[0]
                    op = "list-batch" if batched else "list"
                    with page.expect_response(lambda r: r.url == url + "/api" and
                                              r.request.post_data_json.get("op") == op) as sent:
                        action.press("Enter")
                    reply = sent.value.json()
                    assert reply["filters"]["applied"]["changedOnly"]
                    assert bool(reply.get("gitMessage")) == partial
                    message = "確認できた範囲に変更ファイルはありません" if partial else "変更ファイルはありません"
                    for row in (rows if batched else rows[:1]):
                        expect(row).to_have_attribute("aria-expanded", "true")
                        children = page.locator(f'[id="{row.get_attribute("aria-controls")}"]')
                        expect(children.locator(".tree-empty")).to_have_text(message)
                    if partial and not batched:
                        page.get_by_role("button", name="絞り込み", exact=True).press("Enter")
                        with page.expect_response(lambda r: r.url == url + "/api" and
                                                  r.request.post_data_json.get("op") == "tree-search") as found:
                            page.locator("#tree-query").fill("tracked")
                        search = found.value.json()
                        assert search["truncated"] and not search["entries"]
                        expect(page.locator("#tree .tree-empty")).to_have_text("検索は途中までです")
                        expect(page.locator("#status")).to_contain_text(search["gitMessage"])
                        (root / "readable-match.txt").touch()
                        page.locator("#tree-query").fill("readable-match")
                        expect(page.locator("#tree")).to_contain_text("readable-match.txt")
                        expect(page.locator("#status")).to_contain_text(search["gitMessage"])
                        blocked.chmod(0o700)
                        page.locator("#tree-query").fill("no-such-match")
                        expect(page.locator("#status")).to_have_text("一致する項目はありません")
                finally:
                    page.close()
                    if blocked.exists():
                        blocked.chmod(0o700)
                        (blocked / "untracked.txt").unlink()
                        blocked.rmdir()


def check_late_git_notice_after_search(browser, url, home, env):
    """Background Git details never replace the latest explicit search announcement."""
    if os.name != "posix" or os.geteuid() == 0:
        return
    with tempfile.TemporaryDirectory(prefix="late-git-notice-", dir=home) as fixture:
        root = Path(fixture)
        guide = root / "release-guide.txt"
        guide.write_text("base", encoding="utf-8")
        for args in (("init", "-q"), ("add", guide.name), ("-c", "user.name=Miru", "-c",
                     "user.email=fixture@localhost", "commit", "-qm", "base")):
            subprocess.run(["git", "-C", str(root), *args], env=env, check=True)
        guide.write_text("working copy", encoding="utf-8")
        blocked = root / "private"
        blocked.mkdir()
        (blocked / "untracked.txt").touch()
        blocked.chmod(0)
        try:
            for search in (False, True):
                with browser.new_context() as context:
                    page = context.new_page()
                    page.goto(url)
                    page.evaluate("""root => {
                      const fetchNormally = window.fetch;
                      window.fetch = async (url, init) => {
                        const request = url === "/api" ? JSON.parse(init.body) : {};
                        if (request.op !== "tree-git" || request.context.root !== root)
                          return fetchNormally(url, init);
                        const response = await fetchNormally(url, init);
                        const result = await response.clone().json();
                        document.body.dataset.lateGitNotice = result.gitMessage ?? "no warning";
                        await new Promise(resolve => window.releaseLateGitNotice = resolve);
                        return response;
                      };
                    }""", str(root))
                    folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
                    expect(page.locator("body")).to_have_attribute("data-late-git-notice", re.compile("アクセス権"))
                    expect(page.locator("#folder-name")).to_have_attribute("title", str(root))
                    if search:
                        query = page.get_by_role("searchbox", name="ファイルを検索")
                        query.fill("release-guide")
                        expect(page.locator("#results .result")).to_have_text(f"· {guide.name}")
                        expect(page.locator("#search-summary")).to_have_text("1件 · 途中まで")
                        expect(page.locator("#status")).to_contain_text("検索結果は途中までです")
                    page.evaluate("window.releaseLateGitNotice()")
                    expect(page.locator("#tree").get_by_role("button", name=f"{guide.name} · Gitの変更あり")).to_be_visible()
                    if search:
                        expect(query).to_be_focused()
                        expect(page.locator("#status")).to_contain_text("検索結果は途中までです", timeout=1200)
                    else:
                        expect(page.locator("#status")).to_contain_text("アクセス権")
        finally:
            blocked.chmod(0o700)


def check_filter_panel_after_scroll(browser, url, home):
    """Scrolling the popup out of view closes it without losing the filter."""
    with tempfile.TemporaryDirectory(prefix="filter-scroll-", dir=home) as fixture:
        root = Path(fixture)
        for index in range(60):
            (root / f"work-note-{index:02}.txt").touch()
        (root / "unrelated.txt").touch()
        with browser.new_context(viewport={"width": 1050, "height": 620}) as context:
            page = context.new_page()
            page.goto(url)
            folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
            expect(page.locator("#folder-name")).to_have_attribute("title", str(root))
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            explorer = page.locator("#explorer")
            toggle = page.get_by_role("button", name="絞り込み", exact=True)
            panel = page.locator("#tree-filters")
            query = page.locator("#tree-query")
            toggle.press("Enter")
            expect(query).to_be_focused()
            query.fill("work-note")
            expect(page.locator("#tree .tree-label")).to_have_count(60)
            expect(page.get_by_role("button", name="unrelated.txt", exact=True)).to_have_count(0)
            expect(panel).to_be_in_viewport()
            box = explorer.bounding_box()
            page.mouse.move(box["x"] + 30, box["y"] + box["height"] - 55)
            page.mouse.wheel(0, 60)
            page.wait_for_function("(el) => el.scrollTop >= 40", arg=explorer.element_handle())
            expect(panel).to_be_in_viewport()
            expect(query).to_be_focused()
            page.mouse.wheel(0, 370)
            page.wait_for_function("(el) => el.scrollTop >= 300", arg=explorer.element_handle())
            expect(panel).to_be_hidden(timeout=1300)
            expect(toggle).to_have_attribute("aria-expanded", "false")
            expect(toggle).to_be_focused()
            expect(toggle).to_have_attribute("data-active", "")
            expect(query).to_have_value("work-note")
            expect(page.locator("#tree .tree-label")).to_have_count(60)
            assert explorer.evaluate("node => node.scrollTop") >= 300
            page.keyboard.press("Enter")
            expect(panel).to_be_in_viewport()
            expect(query).to_be_focused()
            expect(query).to_have_value("work-note")


def check_folder_focus_after_file_mutation(browser, url, home):
    """Keyboard file actions keep the containing folder usable after rebuilding the path."""
    with tempfile.TemporaryDirectory(prefix="edit-rebuild-focus-", dir=home) as fixture:
        root = Path(fixture)
        target = root / "notes" / "drafts"
        target.mkdir(parents=True)
        (root / "already-reading.txt").write_text("original display", encoding="utf-8")
        (target / "remaining-draft.txt").write_text("keep this draft", encoding="utf-8")
        for index in range(50):
            (root / f"a-filler-{index:02}.txt").touch()

        for focus in ("folder", "settings-during-refresh", "settings-during-reveal"):
            with browser.new_context(viewport={"width": 1100, "height": 610}) as context:
                page = context.new_page()
                page.goto(url)
                tree = page.locator("#tree")
                heading = page.locator("#folder-name")
                folder_top_button(tree.get_by_role("button", name=root.name, exact=True)).press("Enter")
                expect(heading).to_have_attribute("title", str(root))
                expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                original = tree.get_by_role("button", name="already-reading.txt", exact=True)
                original.press("Enter")
                expect(page.locator("#content pre.code")).to_have_text("original display")
                tree.get_by_role("button", name="notes", exact=True).press("Enter")
                drafts = tree.get_by_role("button", name="drafts", exact=True)
                expect(drafts).to_be_visible()

                filename = f"from-{focus}.txt"
                held = []

                def hold_at_owner_change(route):
                    op = route.request.post_data_json.get("op")
                    if focus == "settings-during-refresh" and op == "refresh":
                        held.append((route, None))
                    elif focus == "settings-during-reveal" and op == "list":
                        reply = route.fetch()
                        if not any(entry["name"] == filename for entry in reply.json().get("entries", [])):
                            route.fulfill(response=reply)
                            return
                        held.append((route, reply))
                    else:
                        route.continue_()
                        return
                    page.evaluate("document.body.dataset.editFocus = 'held'")

                if focus != "folder":
                    page.route(url + "/api", hold_at_owner_change)
                drafts.press("Shift+F10")
                page.once("dialog", lambda prompt: prompt.accept(filename))
                page.get_by_role("menuitem", name="ファイルを追加", exact=True).press("Enter")
                if focus != "folder":
                    expect(page.locator("body")).to_have_attribute("data-edit-focus", "held")
                    if focus == "settings-during-reveal":
                        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                        expect(heading).to_be_focused()
                    page.locator("#settings-toggle").press("Enter")
                    expect(page.locator("#settings-title")).to_be_focused()
                    route, reply = held.pop()
                    if reply is None:
                        route.continue_()
                    else:
                        route.fulfill(response=reply)

                expect(tree.get_by_role("button", name=filename, exact=True)).to_be_visible()
                expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                expect(heading).to_have_attribute("title", str(root))
                expect(original).to_have_attribute("aria-current", "true")
                expect(page.locator("#content pre.code")).to_have_text("original display")
                assert (target / filename).read_bytes() == b""
                if focus == "folder":
                    expect(drafts).to_be_focused(timeout=1400)
                    expect(drafts).to_be_in_viewport()
                    page.keyboard.press("Shift+F10")
                    expect(page.get_by_role("menuitem", name="ファイルを追加")).to_be_visible()
                    page.keyboard.press("Escape")

                    made = tree.get_by_role("button", name=filename, exact=True)
                    made.press("Shift+F10")
                    page.once("dialog", lambda confirm: confirm.dismiss())
                    page.get_by_role("menuitem", name="ファイルを削除", exact=True).press("Enter")
                    expect(made).to_be_focused()
                    assert (target / filename).is_file()

                    made.press("Shift+F10")
                    page.once("dialog", lambda confirm: confirm.accept())
                    page.get_by_role("menuitem", name="ファイルを削除", exact=True).press("Enter")
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    expect(tree.get_by_role("button", name="remaining-draft.txt", exact=True)).to_be_visible()
                    expect(made).to_have_count(0)
                    assert not (target / filename).exists()
                    expect(drafts).to_be_focused(timeout=1400)
                    expect(drafts).to_be_in_viewport()
                    expect(heading).to_have_attribute("title", str(root))
                    expect(original).to_have_attribute("aria-current", "true")
                    expect(page.locator("#content pre.code")).to_have_text("original display")
                else:
                    expect(page.locator("#settings-title")).to_be_focused()


def check_alias_children_controls(browser, url, home, env):
    """Each visible occurrence of a directory controls its own children."""
    with tempfile.TemporaryDirectory(prefix="tree-alias-controls-", dir=home) as fixture:
        root = Path(fixture)
        target = root / "projects" / "docs"
        target.mkdir(parents=True)
        (target / "notes.txt").write_text("Project notes", encoding="utf-8")
        try:
            (root / "quick-notes").symlink_to("projects", target_is_directory=True)
        except OSError as error:
            if os.name == "nt" and getattr(error, "winerror", None) == 1314:
                return
            raise

        direct = "projects"
        alias = "quick-notes"

        def enter_workspace(page):
            page.goto(url)
            tree = page.locator("#tree")
            folder_top_button(tree.get_by_role("button", name=root.name, exact=True)).press("Enter")
            expect(page.locator("#folder-name")).to_have_attribute("title", str(root))
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            return tree

        def expand(tree, name):
            row = tree.get_by_role("button", name=re.compile(r"^" + re.escape(name) + r"(?: ·|$)"))
            row.press("Enter")
            group = tree.locator(f'[id="{row.get_attribute("aria-controls")}"]')
            docs = group.get_by_role("button", name=re.compile(r"^docs(?: ·|$)"))
            expect(docs).to_be_visible()
            return row, group, docs

        for first, second in ((direct, alias), (alias, direct)):
            with browser.new_context() as context:
                page = context.new_page()
                tree = enter_workspace(page)
                first_row, first_group, first_docs = expand(tree, first)
                _, second_group, second_docs = expand(tree, second)
                ids = [docs.get_attribute("aria-controls") for docs in (first_docs, second_docs)]
                assert ids[0] != ids[1]
                def note_in(group, id_):
                    expect(page.locator(f'[id="{id_}"]')).to_have_count(1)
                    return group.locator(f'[id="{id_}"]').get_by_role("button", name="notes.txt")

                first_docs.press("Enter")
                expect(first_docs).to_have_attribute("aria-expanded", "true")
                first_note = note_in(first_group, ids[0])
                expect(first_note).to_be_visible()
                first_note.press("Enter")
                expect(first_note).to_have_attribute("aria-current", "true")
                expect(page.locator("#content pre.code")).to_have_text("Project notes")

                second_docs.press("Enter")
                expect(second_docs).to_have_attribute("aria-expanded", "true")
                second_note = note_in(second_group, ids[1])
                expect(second_note).to_be_visible()
                expect(first_note).to_have_attribute("aria-current", "true", timeout=1200)
                expect(second_note).not_to_have_attribute("aria-current", "true")
                expect(second_docs).to_be_focused()

                first_row.press("Enter")
                expect(first_group).to_be_hidden()
                expect(second_note).to_be_visible()
                second_note.press("Enter")
                expect(second_note).to_have_attribute("aria-current", "true")
                expect(page.locator("#content pre.code")).to_have_text("Project notes")

        neighbor = target / "second-reader.txt"
        unrelated = root / "zz-unrelated.txt"
        neighbor.write_text("Second text", encoding="utf-8")
        unrelated.write_text("Unrelated text", encoding="utf-8")

        # The same plain listing arriving through both paths must receive one
        # physical Git delta in both places, even while its response is delayed.
        for args in (("init", "-q"), ("add", "--", "projects", "quick-notes", unrelated.name),
                     ("-c", "user.name=Miru", "-c", "user.email=fixture@localhost", "commit", "-qm", "base")):
            subprocess.run(["git", "-C", str(root), *args], env=env, check=True)
        (target / "notes.txt").write_text("Project changed notes", encoding="utf-8")
        neighbor.write_text("Second changed text", encoding="utf-8")
        unrelated.write_text("Unrelated changed text", encoding="utf-8")
        with browser.new_context() as context:
            page = context.new_page()
            tree = enter_workspace(page)
            page.evaluate("""() => {
              const fetchNormally = window.fetch;
              let docsId;
              window.fetch = async (url, init) => {
                if (url !== "/api") return fetchNormally(url, init);
                const request = JSON.parse(init.body);
                const response = await fetchNormally(url, init);
                if (request.op === "list") {
                  const listing = await response.clone().json();
                  if (listing.entries?.some(row => row.name === "notes.txt")) docsId = request.id;
                } else if (request.op === "tree-git" && request.ids.includes(docsId)) {
                  const delta = await response.clone().json();
                  if (!delta.folders[docsId]?.changedIds.length)
                    throw new Error("Expected the real Git delta for notes.txt");
                  window.fetch = fetchNormally;
                  document.body.dataset.aliasGit = "held";
                  await new Promise(resolve => window.releaseAliasGit = resolve);
                }
                return response;
              };
            }""")
            _, first_group, first_docs = expand(tree, direct)
            _, second_group, second_docs = expand(tree, alias)
            for group, docs in ((first_group, first_docs), (second_group, second_docs)):
                docs.press("Enter")
                expect(group.get_by_role("button", name="notes.txt", exact=True)).to_be_visible()
                expect(page.locator("body")).to_have_attribute("data-alias-git", "held")
            page.evaluate("window.releaseAliasGit()")
            for group in (second_group, first_group):
                expect(group.get_by_role("button", name="notes.txt · Gitの変更あり", exact=True)).to_be_visible()
            expect(second_docs).to_be_focused()
            second_group.get_by_role("button", name="notes.txt · Gitの変更あり", exact=True).press("Enter")
            expect(page.locator("#content pre.code")).to_have_text("Project changed notes")

            # Navigation visits visible changed files, not their duplicate rows.
            first_group.get_by_role("button", name="notes.txt · Gitの変更あり", exact=True).press("Enter")
            diff = page.get_by_role("button", name="差分", exact=True)
            expect(diff).to_be_enabled()
            diff.press("Enter")
            content = page.locator("#content")
            expect(content.locator(".diff-side").last).to_contain_text("Project changed notes")
            following = page.get_by_role("button", name="次の変更ファイル", exact=True)
            previous = page.get_by_role("button", name="前の変更ファイル", exact=True)
            expect(previous).to_be_disabled()
            following.press("Enter")
            expect(content.locator(".diff-side").last).to_contain_text("Second changed text")
            following.press("Enter")
            expect(content.locator(".diff-side").last).to_contain_text("Unrelated changed text", timeout=1400)
            expect(following).to_be_disabled()
            previous.press("Enter")
            expect(content.locator(".diff-side").last).to_contain_text("Second changed text")
            previous.press("Enter")
            expect(content.locator(".diff-side").last).to_contain_text("Project changed notes")
            expect(previous).to_be_disabled()


def check_splitter_gesture_completion(browser, url):
    """Only the release commits a new width, including the release's actual position."""
    with browser.new_context(viewport={"width": 1200, "height": 750}, has_touch=True) as context:
        page = context.new_page()
        page.goto(url)
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        splitter = page.get_by_role("separator", name="サイドナビの幅")
        splitter.press("ArrowRight")
        before = int(splitter.get_attribute("aria-valuenow"))
        bounds = splitter.bounding_box()
        x, y = bounds["x"] + bounds["width"] / 2, bounds["y"] + 40
        cdp = context.new_cdp_session(page)
        for phase, points in (("touchStart", [{"x": x, "y": y}]),
                              ("touchMove", [{"x": x + 82, "y": y}])):
            cdp.send("Input.dispatchTouchEvent", {"type": phase, "touchPoints": points})
        expect(splitter).to_have_attribute("aria-valuenow", str(before + 82))
        cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        expect(splitter).to_have_attribute("aria-valuenow", str(before))
        page.reload()
        expect(splitter).to_have_attribute("aria-valuenow", str(before))
        # A fast mouse release can land past the last delivered pointermove.
        cdp.send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y,
                                             "button": "left", "buttons": 1, "clickCount": 1})
        cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x + 38, "y": y,
                                             "button": "left", "buttons": 0, "clickCount": 1})
        expect(splitter).to_have_attribute("aria-valuenow", str(before + 38))
        page.reload()
        expect(splitter).to_have_attribute("aria-valuenow", str(before + 38))


def check_dragging_splitter_then_narrowing_window(browser, url):
    """Losing the divider mid-drag must not save a width the reader cannot see."""
    wide = {"width": 1100, "height": 730}
    for colors in ("none", "active"):
        with browser.new_context(viewport=wide, forced_colors=colors) as context:
            page = context.new_page()
            page.goto(url)
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            splitter = page.get_by_role("separator", name="サイドナビの幅")
            splitter.press("ArrowRight")
            saved = splitter.get_attribute("aria-valuenow")
            box = splitter.bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + 30
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 45, y)
            expect(splitter).to_have_attribute("aria-valuenow", str(int(saved) + 45))
            page.set_viewport_size({"width": 675, "height": 730})
            expect(splitter).to_be_hidden()
            expect(page.locator("#folder-name")).to_be_focused()
            page.mouse.move(x + 110, y)
            page.mouse.up()
            page.set_viewport_size(wide)
            expect(splitter).to_have_attribute("aria-valuenow", saved)
            page.reload()
            expect(splitter).to_have_attribute("aria-valuenow", saved)


def check_hidden_splitter_returns_focus_to_explorer(browser, url):
    """A viewport change never leaves focus on the body or steals it from another control."""
    with browser.new_context(viewport={"width": 1010, "height": 730}) as context:
        page = context.new_page()
        page.goto(url)
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        splitter = page.get_by_role("separator", name="サイドナビの幅")
        folder = page.locator("#folder-name")
        settings = page.locator("#settings-panel")
        for pane in ("file", "settings"):
            if pane == "settings":
                page.locator("#settings-toggle").click()
                expect(settings).to_be_visible()
            splitter.focus()
            page.set_viewport_size({"width": 890, "height": 730})
            expect(splitter).to_be_focused()
            page.set_viewport_size({"width": 700, "height": 730})
            expect(splitter).to_be_hidden()
            expect(folder).to_be_focused()
            assert settings.is_visible() == (pane == "settings")
            page.keyboard.press("Tab")
            expect(page.locator("#tree-filter-toggle")).to_be_focused()
            page.set_viewport_size({"width": 1010, "height": 730})
            expect(splitter).to_be_visible()
            expect(page.locator("#tree-filter-toggle")).to_be_focused()
        query = page.get_by_role("searchbox", name="ファイルを検索")
        query.focus()
        page.set_viewport_size({"width": 700, "height": 730})
        expect(splitter).to_be_hidden()
        expect(query).to_be_focused()


def check_late_git_filter_focus(browser, url, root):
    """Late Git availability must not strand the keyboard or steal it from another control."""
    (root / "note.txt").touch()
    for target in ("exclude-git", "settings", "exclude-ignored", "changed-only", "apply", "apply then settings"):
        page = browser.new_page()
        held = []
        try:
            def hold_git(route):
                data = route.request.post_data_json
                filtered = data.get("op") == "list" and data.get("changedOnly")
                if (data.get("op") == "tree-git" or filtered) and data["context"]["root"] == str(root):
                    response = route.fetch()
                    assert response.ok and response.json()["git"] == "unavailable"
                    held.append((route, response))
                    page.evaluate("op => document.body.dataset.filterGit = op", data["op"])
                else:
                    route.continue_()

            page.goto(url)
            page.route(url + "/api", hold_git)
            folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
            expect(page.locator("body")).to_have_attribute("data-filter-git", "tree-git")
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            toggle = page.get_by_role("button", name="絞り込み", exact=True)
            toggle.press("Enter")
            query = page.locator("#tree-query")
            expect(query).to_be_focused()
            if target == "settings":
                page.locator("#settings-toggle").click()
                focus = page.locator("#settings-title")
            else:
                for control in ("exclude-git", "exclude-ignored", "changed-only"):
                    page.keyboard.press("Tab")
                    expect(page.locator("#" + control)).to_be_focused()
                    if control == target:
                        break
                focus = page.locator("#exclude-git") if target == "exclude-git" else query
                if target.startswith("apply"):
                    # The user can apply the provisional filter before Git is known.
                    page.keyboard.press("Space")
                    expect(page.locator("body")).to_have_attribute("data-filter-git", "list")
                    if target == "apply then settings":
                        page.locator("#settings-toggle").click()
                        focus = page.locator("#settings-title")
                    # This ordinary listing has superseded the pending Git request.
                    old, reply = held.pop(0)
                    old.fulfill(response=reply)

            route, response = held.pop()
            route.fulfill(response=response)
            expect(page.locator("#changed-only")).to_be_disabled()
            expect(page.locator("#exclude-ignored")).to_be_disabled()
            expect(focus).to_be_focused()
            if target not in ("settings", "apply then settings"):
                expect(query).to_be_visible()
                page.keyboard.press("Escape")
                expect(toggle).to_be_focused()
                expect(query).to_be_hidden()
        finally:
            page.close()


def check_moved_folder_retry_focus(browser, url, root):
    """A retry after a moved folder restores focus, unless the user has moved it."""
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    heading = page.locator("#folder-name")
    settings = page.locator("#settings-toggle")
    busy = page.locator("body")
    status = page.locator("#status")
    moved = root.with_name(root.name + "-moved")
    warning = "表示中のフォルダが変わりました。ターミナルから miru <path> で開き直してください。"

    def request_state(reply):
        return reply.url == url + "/api" and reply.request.post_data_json.get("op") == "state"

    try:
        page.goto(url)
        folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
        expect(heading).to_have_attribute("title", str(root))
        expect(busy).to_have_attribute("aria-busy", "false")

        for keep_other_focus in (False, True):
            root.rename(moved)
            try:
                with page.expect_response(request_state) as failed:
                    page.reload(wait_until="domcontentloaded")
                assert failed.value.status == 400
                expect(status).to_have_text(warning)
                expect(busy).to_have_attribute("aria-busy", "false")
            finally:
                moved.rename(root)

            # Hold a real successful response until the earlier focus is gone.
            page.evaluate("""() => {
              const actual = window.fetch;
              window.fetch = async (input, init) => {
                const response = await actual(input, init);
                if (input !== "/api" || JSON.parse(init.body).op !== "state") return response;
                if (!response.ok) throw new Error("The original folder is available again");
                document.body.dataset.retry = "held";
                return new Promise(resolve => window.releaseState = () => resolve(response));
              };
            }""")
            heading.press("Shift+F10")
            page.get_by_role("menuitem", name="再試行", exact=True).press("Enter")
            expect(busy).to_have_attribute("data-retry", "held")
            expect(busy).to_have_attribute("aria-busy", "true")
            expect(heading).not_to_be_focused()
            if keep_other_focus:
                settings.focus()
                expect(settings).to_be_focused()
            page.evaluate("window.releaseState()")
            expect(busy).to_have_attribute("aria-busy", "false")
            expect(status).to_be_empty()
            expect(heading).to_have_attribute("title", str(root))
            expect(settings if keep_other_focus else heading).to_be_focused()
    finally:
        page.close()


def check_saved_selection_during_folder_restoration(browser, url, root):
    """An unrelated saved expansion does not prevent reopening a deleted file's diff."""
    endpoint = url + "/api"
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    held = []
    requests = []

    def git_batches():
        return [item["ids"] for item in requests if item.get("op") == "tree-git"]

    def reload_with_child_held():
        requests.clear()
        with page.expect_request(lambda request: request.url == endpoint
                                 and request.post_data_json.get("op") == "list"
                                 and request.post_data_json.get("id") == child_id):
            page.reload(wait_until="domcontentloaded")
        listed = [item["id"] for item in requests if item.get("op") == "list"]
        assert len(listed) == 2 and listed[1] == child_id and listed[0] != child_id
        return listed[0]


    def still_restoring(route):
        request = route.request.post_data_json
        if request.get("op") == "list" and request.get("id") == child_id:
            held.append(route)
        else:
            route.continue_()

    try:
        page.goto(url)
        heading = page.locator("#folder-name")
        folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
        expect(heading).to_have_attribute("title", str(root))
        folder = page.get_by_role("button", name=re.compile(r"^new-top(?: ·|$)"))
        with page.expect_request(lambda request: request.url == endpoint
                                 and request.post_data_json.get("op") == "list") as child:
            folder.press("Enter")
        child_id = child.value.post_data_json["id"]
        expect(page.get_by_role("button", name=re.compile(r"^new-note\.txt"))).to_be_visible()
        old_file = page.get_by_role("button", name=re.compile(r"^old-note\.txt"))
        old_file.press("Enter")
        expect(page.locator("#content")).to_contain_text("old tree content")
        page.route(endpoint, still_restoring)
        page.on("request", lambda request: requests.append(request.post_data_json)
                if request.url == endpoint else None)

        # An existing file already has its contents. Its badges can still be
        # fetched in one batch together with the restored folder's badges.
        root_id = reload_with_child_held()
        expect(page.locator("#content")).to_contain_text("old tree content")
        expect(old_file).to_have_attribute("aria-current", "true")
        assert git_batches() == [] and len(held) == 1
        held.pop().continue_()
        child_file = page.get_by_role("button", name=re.compile(r"^new-note\.txt"))
        expect(child_file.locator(".change-dot")).to_be_visible()
        assert git_batches() == [[root_id, child_id]]

        (root / "old-note.txt").unlink()
        assert reload_with_child_held() == root_id
        # Before receiving the unrelated child list, root Git must restore the actual saved
        # file from its verified deletion and allow reading the tracked text.
        expect(page.locator("#file-name")).to_have_text("old-note.txt")
        expect(old_file).to_have_attribute("aria-current", "true")
        expect(old_file).to_have_attribute("aria-label", re.compile("削除済み"))
        expect(page.locator(".diff-side .removed")).to_contain_text("old base")
        expect(folder).to_have_attribute("aria-expanded", "false")
        assert git_batches() == [[root_id]] and len(held) == 1
        with page.expect_request(lambda request: request.url == endpoint
                                 and request.post_data_json.get("op") == "tree-git"
                                 and request.post_data_json["ids"] == [child_id]):
            held.pop().continue_()
        expect(folder).to_have_attribute("aria-expanded", "true")
        expect(child_file.locator(".change-dot")).to_be_visible()
        expect(old_file).to_have_attribute("aria-current", "true")
        assert git_batches() == [[root_id], [child_id]]

        # Even a genuine, late Git confirmation cannot reopen a deleted
        # selection after the user has switched to another top.
        page.unroute(endpoint, still_restoring)
        page.add_init_script("""(() => {
          const fetchOriginal = window.fetch;
          window.fetch = async (url, init) => {
            const response = await fetchOriginal(url, init);
            if (url !== "/api" || document.body.dataset.pendingGit) return response;
            const { op, context } = JSON.parse(init.body);
            if (op !== "tree-git" || !context.selected) return response;
            const value = await response.clone().json();
            if (value.git !== "ready" || !value.selected?.deleted ||
                value.selected.id !== context.selected) return response;
            document.body.dataset.pendingGit = "held";
            init.signal.addEventListener("abort", () => document.body.dataset.pendingGit = "aborted",
                                         { once: true });
            return new Promise(resolve => window.releasePendingGit = () => resolve(response));
          };
        })()""")
        page.reload(wait_until="domcontentloaded")
        expect(page.locator("body")).to_have_attribute("data-pending-git", "held")
        expect(page.locator("#file-name")).to_be_empty()
        folder_top_button(folder).press("Enter")
        expect(heading).to_have_attribute("title", str(root / "new-top"))
        expect(page.locator("body")).to_have_attribute("data-pending-git", "aborted")
        child_file.press("Enter")
        expect(page.locator("#content")).to_contain_text("new tree content")
        page.evaluate("""async () => {
          window.releasePendingGit();
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        }""")
        expect(page.locator("#file-name")).to_have_text("new-note.txt")
        expect(child_file).to_have_attribute("aria-current", "true")
        expect(old_file).to_have_count(0)
    finally:
        page.close()


def check_filter_scope_recovery(browser, url, root):
    """If Git disappears during expansion, rebuild the visible tree as one recoverable listing."""
    endpoint = url + "/api"
    git_path = root / ".git"
    saved_git = root.with_name(root.name + "-git")
    moved_root = root.with_name(root.name + "-absent")
    for lose_listing in (True, False):
        page = browser.new_page()
        child = []
        errors = []
        try:
            page.goto(url)
            folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
            page.get_by_role("button", name="絞り込み", exact=True).click()
            changed = page.locator("#changed-only")
            with page.expect_request(lambda req: req.url == endpoint and req.post_data_json.get("op") == "list"
                                     and req.post_data_json.get("changedOnly")) as listing:
                changed.check()
            root_id = listing.value.post_data_json["id"]
            sub = page.locator("#tree").get_by_role("button", name=re.compile("^new-top(?: ·|$)"))
            expect(sub).to_have_attribute("aria-label", re.compile("Gitの変更あり"))
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            child_id = sub.get_attribute("aria-controls").removeprefix("children-")
            page.locator("#tree-query").press("Escape")
            hold_child = True

            def transition(route):
                nonlocal hold_child
                request = route.request.post_data_json
                if request.get("op") != "list":
                    route.continue_()
                elif request["id"] == child_id and hold_child:
                    hold_child = False
                    child.append(route)
                    page.evaluate("document.body.dataset.childListing = 'held'")
                elif request["id"] == root_id and lose_listing and not errors:
                    root.rename(moved_root)
                    try:
                        reply = route.fetch()
                        assert not reply.ok
                        errors.append(reply.json()["error"])
                    finally:
                        moved_root.rename(root)
                    route.fulfill(response=reply)
                else:
                    route.continue_()

            page.route(endpoint, transition)
            git_path.rename(saved_git)
            with page.expect_request(lambda req: req.url == endpoint and req.post_data_json.get("op") == "list"
                                     and req.post_data_json.get("id") == child_id):
                sub.press("Enter")
            # Request events can arrive before the interception handler has run.
            expect(page.locator("body")).to_have_attribute("data-child-listing", "held")
            assert len(child) == 1
            if not lose_listing:
                page.locator("#settings-toggle").press("Enter")
            child.pop().continue_()
            heading = page.locator("#folder-name")
            if lose_listing:
                status = page.locator("#status")
                expect(status).not_to_be_empty()
                assert errors and status.text_content() == errors[0]
                expect(heading).to_be_focused()
                heading.press("Shift+F10")
                retry = page.get_by_role("menuitem", name="再試行", exact=True)
                expect(retry).to_be_visible()
                retry.press("Enter")
                expect(heading).to_be_focused()
                expect(status).to_be_empty()
            expect(changed).to_be_disabled()
            expect(page.get_by_role("button", name="new-note.txt", exact=True)).to_be_visible()
            if not lose_listing:
                expect(page.locator("#settings-title")).to_be_focused()
        finally:
            if saved_git.exists():
                saved_git.rename(git_path)
            page.close()

def check_manual_expansion_takes_over_restoration(browser, url, root, change_git, manual):
    """A manual expansion joining a saved request still owns the choice after Git changes."""
    page = browser.new_page()
    endpoint = url + "/api"
    saved_git = root.with_name(root.name + "-git")
    git_path = root / ".git"
    held = []
    try:
        page.goto(url)
        folder_top_button(page.get_by_role("button", name=root.name, exact=True)).press("Enter")
        expect(page.locator("#folder-name")).to_have_attribute("title", str(root))
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        toggle = page.get_by_role("button", name="絞り込み", exact=True)
        toggle.press("Enter")
        changed = page.locator("#changed-only")
        expect(changed).to_be_enabled()
        changed.check()
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        expect(changed).to_be_checked()
        page.locator("#tree-query").press("Escape")
        folder = page.locator("#tree").get_by_role("button", name=re.compile(r"^new-top(?: ·|$)"))
        note = page.get_by_role("button", name=re.compile(r"^new-note\.txt(?: ·|$)"))
        folder.press("Enter")
        expect(note).to_be_visible()
        child_id = folder.get_attribute("aria-controls").removeprefix("children-")

        def hold_restoration(route):
            request = route.request.post_data_json
            if request.get("op") == "list" and request.get("id") == child_id and not held:
                held.append(route)
                page.evaluate("document.body.dataset.restoreListing = 'held'")
            else:
                route.continue_()

        page.route(endpoint, hold_restoration)
        page.reload()
        expect(page.locator("body")).to_have_attribute("data-restore-listing", "held")
        expect(page.locator("body")).to_have_attribute("aria-busy", "false")
        expect(folder).to_have_attribute("aria-expanded", "false")
        expect(note).to_have_count(0)
        if manual:
            folder.press("Enter")
            expect(folder).to_be_focused()
        if change_git:
            git_path.rename(saved_git)
        reply = held[0].fetch()
        assert reply.ok and reply.json()["git"] == ("unavailable" if change_git else "ready")
        held[0].fulfill(response=reply)
        if change_git:
            expect(changed).to_be_disabled()
            expect(folder).to_have_attribute("aria-label", "new-top")
        else:
            expect(changed).to_be_checked()

        # Only an explicit request should reopen the folder in the new listing.
        expect(folder).to_have_attribute("aria-expanded", str(manual).lower())
        if manual:
            expect(note).to_be_visible()
        else:
            expect(note).to_have_count(0)
    finally:
        if saved_git.exists():
            saved_git.rename(git_path)
        page.close()
