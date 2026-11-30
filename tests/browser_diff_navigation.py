"""Changes are navigable without scanning more of the filesystem."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect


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
        removed = root / "03-deleted.txt"
        added = root / "04-new.txt"
        hidden = root / "closed/hidden-change.txt"
        hidden.parent.mkdir()
        # Each block is distinct so the edits are separated by shared context.
        first = ("horizontal content " * 150 + "\n") + "".join(f"first-{i}\n" for i in range(80))
        second = "".join(f"second-{i}\n" for i in range(80))
        third = "".join(f"third-{i}\n" for i in range(80))
        last = "".join(f"last-{i}\n" for i in range(80))
        primary.write_text(first + "before\n" + second + third + "remove\n\n" + last)
        extra_context = "".join(f"short-{i}\n" for i in range(120))
        extra_tail = "".join(f"tail-{i}\n" for i in range(80))
        extra.write_text(extra_context + "original\n" + extra_tail)
        removed.write_text("deleted on purpose\n")
        hidden.write_text("original\n")

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=git_env, check=True, capture_output=True, text=True,
            ).stdout

        git("init", "-q")
        git("add", primary.name, extra.name, removed.name, str(hidden.relative_to(root)))
        git("commit", "-qm", "before")
        primary.write_text(primary.read_text() + "intentionally staged\n")
        git("add", primary.name)
        primary.write_text(first + "after\n" + second + "insert\n" + third + "\n" + last + "intentionally staged\n")
        extra.write_text(extra_context + "right side only " * 150 + "\n" + extra_tail)
        removed.unlink()
        added.write_text("new content\n")
        hidden.write_text("not opened without expanding\n")
        files = (primary, extra, removed, added, hidden)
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
            row(root.name).click(button="right")
            page.get_by_role("menuitem", name="ここをトップにして表示").click()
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
            stage = page.locator("#stage")
            expect(position).to_have_text("– / 3")
            expect(previous_change).to_be_disabled()
            expect(previous_file).to_be_disabled()

            # Count a replacement on both panes as one stop. Do not move focus or horizontal scroll.
            requests.clear()
            panes.first.hover()
            page.mouse.wheel(90, 0)
            page.wait_for_function("""() => {
              const [left, right] = document.querySelectorAll('.diff-side');
              return left.scrollLeft > 0 && right.scrollLeft === left.scrollLeft;
            }""")
            horizontal = panes.evaluate_all("(nodes) => nodes.map(node => node.scrollLeft)")
            next_change.press("Enter")
            expect(position).to_have_text("1 / 3")
            expect(next_change).to_be_focused()
            expect(panes.locator(".removed[data-current-hunk]")).to_have_count(1)
            expect(panes.locator(".added[data-current-hunk]")).to_have_count(1)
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
            # Existing comparison mode survives changing files, even in normal browsing.
            next_file.press("Enter")
            expect(row(extra.name)).to_have_attribute("aria-current", "true")
            expect(stage).to_have_value("staged")
            expect(next_file).to_be_focused()
            previous_file.press("Enter")
            expect(row(primary.name)).to_have_attribute("aria-current", "true")
            expect(stage).to_have_value("staged")
            stage.select_option("unstaged")
            expect(position).to_have_text("– / 3")

            for file in (extra, removed, added):
                next_file.press("Enter")
                expect(row(file.name)).to_have_attribute("aria-current", "true")
                expect(position).to_have_text("– / 1")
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

            page.route(endpoint, unavailable)
            stage.select_option("staged")
            expect(page.locator("#content .message")).to_have_text("差分の取得に失敗しました。")
            expect(position).to_have_text("変更位置を表示できません")
            expect(next_change).to_be_disabled()
            expect(previous_change).to_be_disabled()
            assert _fixture_snapshot(git, files) == before
        finally:
            context.close()
