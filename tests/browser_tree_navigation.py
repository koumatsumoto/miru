"""The ordinary Explorer and its late Git updates remain scoped to the displayed top."""
import os
from pathlib import Path
import re
import subprocess
import tempfile

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_tree_navigation(browser, url, home, env):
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
