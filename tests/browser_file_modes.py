"""The preferred file mode follows explicit choices across files and tabs."""

from playwright.sync_api import expect

from browser_fixtures import folder_top_button


def check_file_modes(browser, url):
    context = browser.new_context()
    first = context.new_page()
    second = context.new_page()

    def select(page, name, mode):
        page.locator("#tree").get_by_text(name, exact=True).click()
        expect(page.locator("#file-name")).to_have_text(name)
        expect(button(page, mode)).to_have_attribute("aria-pressed", "true")

    def button(page, mode):
        return page.locator(f"[data-mode={mode}]")

    try:
        for page in (first, second):
            page.goto(url)
            folder_top_button(page.get_by_role("button", name="workspace", exact=True)).press("Enter")
            expect(page.locator("#folder-name")).to_have_text("workspace")
            select(page, "readme.md", "preview")
            expect(button(page, "diff")).to_be_disabled()

        select(first, "test.txt", "code")
        expect(button(first, "preview")).to_be_hidden()
        expect(button(first, "diff")).to_be_enabled()
        select(first, "reference-index.md", "preview")

        # Code is already active because the text file only supports Code and Diff.
        select(first, "test.txt", "code")
        button(first, "code").click()
        expect(button(second, "preview")).to_have_attribute("aria-pressed", "true")
        select(second, "reference-index.md", "code")
        select(first, "pixel.png", "preview")
        expect(button(first, "code")).to_be_hidden()
        expect(button(first, "diff")).to_be_disabled()
        select(first, "reference-index.md", "code")
        first.reload()
        expect(first.locator("#file-name")).to_have_text("reference-index.md")
        expect(button(first, "code")).to_have_attribute("aria-pressed", "true")

        # Back restores this tab's view even if the preferred mode changed while away.
        first.goto("about:blank")
        button(second, "preview").click()
        expect(button(second, "preview")).to_have_attribute("aria-pressed", "true")
        first.go_back()
        expect(first.locator("#file-name")).to_have_text("reference-index.md")
        expect(button(first, "code")).to_have_attribute("aria-pressed", "true")
        select(first, "readme.md", "preview")

        select(first, "test.txt", "code")
        button(first, "diff").click()
        expect(first.locator(".diff-side").last).to_contain_text("unstaged")
        select(first, "readme.md", "preview")
        select(first, "sample.tsx", "code")
        select(first, "test.txt", "diff")
        expect(first.locator(".diff-side").last).to_contain_text("unstaged")

        # Explicit Preview also persists when it was already the fallback from Diff.
        select(first, "readme.md", "preview")
        button(first, "preview").click()
        query = first.locator("#query")
        query.fill("Unknown:")
        first.get_by_role("button", name="全文", exact=True).click()
        hit = first.locator("#results").get_by_role("button", name="code-fallback.md:1", exact=False)
        expect(hit).to_be_visible()
        hit.click()
        expect(button(first, "code")).to_have_attribute("aria-pressed", "true")
        expect(first.locator(".code-range-status")).to_have_text("1行を選択")
        select(first, "readme.md", "preview")
        endpoint = url + "/api"
        held = []

        def is_stage_request(request):
            return request.url == endpoint and (request.post_data_json or {}).get("op") == "diff-stages"

        def unavailable(route):
            if is_stage_request(route.request):
                held.append(route)
            else:
                route.continue_()

        first.route(endpoint, unavailable)
        with first.expect_request(is_stage_request):
            select(first, "test.txt", "code")
        expect(first.locator("#content pre.code")).to_have_text("unstaged")
        expect(button(first, "diff")).to_be_disabled()
        assert len(held) == 1
        with first.expect_response(lambda response: is_stage_request(response.request)) as failed:
            held.pop().fulfill(status=503, json={"error": "Git is unavailable"})
        assert failed.value.status == 503
        expect(button(first, "diff")).to_be_disabled()
        expect(first.locator("#content pre.code")).to_have_text("unstaged")
        first.unroute(endpoint, unavailable)
        select(first, "reference-index.md", "preview")
        select(first, "test.txt", "code")
        expect(button(first, "diff")).to_be_enabled()
    finally:
        context.close()
