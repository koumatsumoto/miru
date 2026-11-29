"""The header never searches bodies until the button is used."""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_code_location import foreground


def check_content_search(browser, build, home, env):
    with TemporaryDirectory(prefix="content-search-", dir=home) as folder:
        root = Path(folder)
        scope = root / "scope"
        scope.mkdir()
        name = "日本 語.md"
        marker = "InlineMarker"
        line = f"A <em>{marker}</em> 🐈"
        (scope / name).write_bytes(("zero\r\none\r\n" + line + "\r\n").encode())
        (root / "outside.md").write_text(marker, encoding="utf-8")
        (scope / ".env").write_text(marker, encoding="utf-8")
        with foreground(build, env, root, "scope") as origin:
            context = browser.new_context(viewport={"width": 960, "height": 700})
            try:
                page = context.new_page()
                observed = []
                page.on("request", lambda r: observed.append(r.post_data_json) if r.url == origin + "/api" else None)
                page.goto(origin)
                query = page.locator("#query")
                results = page.locator("#results")
                button = page.get_by_role("button", name="全文検索", exact=True)
                query.fill(marker)
                expect(page.locator("#status")).to_have_text("0件")
                expect(results).to_be_hidden()
                expect(button).to_be_visible()
                assert not any(r["op"] == "content-search" for r in observed)
                query.press("ArrowDown")
                expect(button).to_be_focused()
                button.press("Enter")
                expect(page.locator("#status")).to_have_text("全文検索 1件")
                expect(results.locator(".result")).to_have_count(1)
                expect(results.locator(".result")).to_contain_text(f"{name}:3")
                expect(results.locator(".content-snippet")).to_have_text(line)
                expect(results.locator("em")).to_have_count(0)
                assert sum(r["op"] == "content-search" for r in observed) == 1

                # A pending old content response cannot overwrite a new path query.
                page.evaluate("""() => {
                  window.originalSearchFetch = window.fetch;
                  window.fetch = (url, init) => {
                    const body = url === "/api" ? JSON.parse(init.body) : {};
                    if (body.op !== "content-search") return window.originalSearchFetch(url, init);
                    document.body.dataset.fullSearch = "waiting";
                    init.signal.addEventListener("abort", () => document.body.dataset.fullSearch = "cancelled");
                    return new Promise(resolve => window.finishSearch = () => resolve({
                      ok: true, json: () => Promise.resolve({
                        results: [{ id: 'old', displayPath: 'stale.txt', line: 2, snippet: 'discard' }],
                        truncated: false,
                      }),
                    }));
                  };
                }""")
                button.click()
                expect(page.locator("body")).to_have_attribute("data-full-search", "waiting")
                query.fill("日本")
                expect(page.locator("body")).to_have_attribute("data-full-search", "cancelled")
                page.evaluate("window.finishSearch()")
                expect(results.locator(".result")).to_have_text(f"· {name}")
                expect(results.get_by_text("stale.txt", exact=False)).to_have_count(0)
                page.evaluate("window.fetch = window.originalSearchFetch")
                query.fill(marker)
                button.click()
                results.get_by_role("button", name=f"{name}:3", exact=False).click()
                expect(page.locator("#file-name")).to_have_text(name)
                expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(page.locator(".code-range-status")).to_have_text("3行を選択")
                expect(page.locator("#search-panel")).to_be_hidden()
            finally:
                context.close()
