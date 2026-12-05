"""The explorer must not list dependency trees as a side effect of another operation."""
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_dependency_folders(browser, url, home):
    with TemporaryDirectory(prefix="dependency-tree-", dir=home) as directory:
        root = Path(directory).resolve()
        for path in [
            "node_modules/vendor-lib/collection", ".venv/Lib", ".nuget/packages/nuget-lib",
            "source/packages", "build/output",
        ]:
            (root / path).mkdir(parents=True)
        # A dependency with many files must cost no extra list requests before activation.
        for index in range(150):
            (root / "node_modules/vendor-lib/collection" / f"library-{index}.txt").touch()
        (root / "node_modules/vendor-lib/index.txt").write_text("Dependency example", encoding="utf-8")
        (root / "source/packages/source-leaf.txt").touch()
        (root / "build/output/build-leaf.txt").touch()

        context = browser.new_context()
        page = context.new_page()
        endpoint = url + "/api"
        requests = []

        def row(name, parent=None):
            scope = parent if parent is not None else page.locator("#tree")
            return scope.locator("button.tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^" + re.escape(name) + "$"))
            )

        def folder_id(button):
            return button.get_attribute("aria-controls").removeprefix("children-")

        def children(button):
            return page.locator(f'[id="{button.get_attribute("aria-controls")}"]')

        def scoped(payload):
            return (payload.get("context") or {}).get("root") == str(root)

        def record(request):
            if request.url == endpoint:
                payload = request.post_data_json or {}
                if scoped(payload):
                    if payload.get("op") == "list":
                        requests.append(payload["id"])
                    elif payload.get("op") == "list-batch":
                        requests.extend(payload["ids"])

        def restored(response):
            if response.url != endpoint:
                return False
            payload = response.request.post_data_json or {}
            return payload.get("op") == "tree-git" and scoped(payload)

        page.on("request", record)
        try:
            page.goto(url)
            row(root.name).hover()
            with page.expect_response(restored):
                folder_top_button(row(root.name)).click()
            expect(page.locator("#folder-name")).to_have_text(root.name)
            node = row("node_modules")
            python = row(".venv")
            expect(node).to_have_accessible_name(re.compile("Node.js の依存フォルダ"))
            assert node.get_attribute("title") is None
            expect(node.locator("[title], svg title")).to_have_count(0)
            expect(python).to_have_accessible_name(re.compile("Python の仮想環境"))
            expect(node.locator(".tree-package-badge")).to_be_visible()
            node_id, python_id = folder_id(node), folder_id(python)
            assert node_id not in requests and python_id not in requests, requests

            row(".nuget").click()
            nuget = row("packages", children(row(".nuget")))
            expect(nuget).to_have_accessible_name(re.compile("NuGet の依存フォルダ"))
            managed = {node_id, python_id, folder_id(nuget)}
            # Seed real saved expansion state, including an interior directory.
            node.focus()
            node.press("Enter")
            lib = row("vendor-lib")
            expect(lib).to_be_visible()
            lib_id = folder_id(lib)
            assert requests.count(node_id) == 1 and lib_id not in requests, requests
            lib.click()
            collection = row("collection")
            expect(collection).to_be_visible()
            collection_id = folder_id(collection)
            collection.click()
            expect(row("library-0.txt")).to_be_visible()
            row("source").click()
            expect(row("packages", children(row("source")))).to_be_visible()

            requests.clear()
            with page.expect_response(restored):
                page.reload(wait_until="domcontentloaded")
            expect(row("source")).to_have_attribute("aria-expanded", "true")
            expect(node).to_have_attribute("aria-expanded", "false")
            assert set(requests).isdisjoint(managed | {lib_id, collection_id}), requests

            page.locator("#folder-name").click(button="right")
            page.get_by_role("menuitem", name="フォルダ内を全て展開").click()
            expect(row("build-leaf.txt")).to_be_visible()
            expect(row("source-leaf.txt")).to_be_visible()
            assert set(requests).isdisjoint(managed | {lib_id, collection_id}), requests
            node.click()
            expect(lib).to_have_attribute("aria-expanded", "false")
            assert requests.count(node_id) == 1 and lib_id not in requests, requests
            # Once opened, close and reopen the same rendered branch without refetching it.
            node.click()
            node.press("Enter")
            expect(lib).to_be_visible()
            assert requests.count(node_id) == 1 and lib_id not in requests, requests

            # Reopening a previously expanded package does not implicitly
            # restore its saved descendants while reading a file next to them.
            lib.press("Enter")
            expect(collection).to_have_attribute("aria-expanded", "false")
            row("index.txt").click()
            expect(page.locator("pre.code")).to_have_text("Dependency example")
            assert requests.count(lib_id) == 1 and collection_id not in requests, requests
            collection.press("Enter")
            expect(row("library-0.txt")).to_be_visible()
            assert requests.count(collection_id) == 1, requests

            # A top with only a file has no bulk expansion action.
            folder_top_button(row("output")).press("Enter")
            heading = page.locator("#folder-name")
            expect(heading).to_have_text("output")
            leaf = row("build-leaf.txt")
            leaf.press("Enter")
            expect(leaf).to_have_attribute("aria-current", "true")
            heading.press("Shift+F10")
            menu = page.get_by_role("menu", name="フォルダの操作")
            expect(menu.get_by_role("menuitem", name="フォルダ内を全て展開")).to_have_count(0)
            expect(menu.get_by_role("menuitem", name="ファイルを追加")).to_be_visible()
            page.keyboard.press("Escape")
            expect(heading).to_be_focused()
            expect(leaf).to_have_attribute("aria-current", "true")
        finally:
            context.close()
