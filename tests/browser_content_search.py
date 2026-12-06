"""Only the explicitly selected content mode reads bodies for the given query."""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect

from browser_fixtures import folder_top_button
from browser_foreground import foreground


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
            check_search_during_initial_listing(browser, origin, name, marker)
            context = browser.new_context(viewport={"width": 960, "height": 700})
            try:
                page = context.new_page()
                observed = []
                page.on("request", lambda r: observed.append(r.post_data_json) if r.url == origin + "/api" else None)
                page.goto(origin)
                query = page.locator("#query")
                results = page.locator("#results")
                button = page.get_by_role("button", name="全文", exact=True)
                # Interacting with the viewer must not reset an already closed search panel.
                page.wait_for_selector("#query:enabled")
                assert page.evaluate("""() => {
                  const observer = new MutationObserver(() => {});
                  observer.observe(document.querySelector('#search-panel'), { attributes: true, childList: true, subtree: true });
                  document.querySelector('.brand').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                  const writes = observer.takeRecords().length;
                  observer.disconnect();
                  return writes;
                }""") == 0
                # ArrowDown while filename matches are still being fetched means
                # "select a match", not "switch to full-text search".
                endpoint = origin + "/api"
                held = []

                def hold_filename(route):
                    body = route.request.post_data_json or {}
                    if body.get("op") == "search" and body.get("query") == "日本":
                        held.append(route)
                    else:
                        route.continue_()

                page.route(endpoint, hold_filename)
                try:
                    for move_away in (False, True):
                        with page.expect_request(
                            lambda r: r.url == endpoint
                            and (r.post_data_json or {}).get("query") == "日本"
                        ):
                            query.fill("日本")
                        query.press("ArrowDown")
                        expect(query).to_be_focused()
                        if move_away:
                            page.keyboard.press("Tab")
                            next_control = page.get_by_role("button", name="ファイル名", exact=True)
                            expect(next_control).to_be_focused()
                        else:
                            page.keyboard.press("Enter")
                        assert len(held) == 1
                        held.pop().continue_()
                        hit = results.get_by_role("button", name=f"· {name}")
                        expect(hit).to_be_visible()
                        if move_away:
                            expect(next_control).to_be_focused()
                        else:
                            expect(hit).to_be_focused()
                        page.keyboard.press("Escape")
                    assert not any(r["op"] == "content-search" for r in observed)
                finally:
                    for route in held:
                        route.continue_()
                    page.unroute(endpoint, hold_filename)
                query.fill(marker)
                expect(page.locator("#status")).to_have_text("0件")
                expect(results).to_be_hidden()
                paths = page.get_by_role("button", name="ファイル名", exact=True)
                expect(button).to_be_visible()
                expect(paths).to_have_attribute("aria-pressed", "true")
                expect(button).to_have_attribute("aria-pressed", "false")
                assert not any(r["op"] == "content-search" for r in observed)
                query.press("ArrowDown")
                expect(button).to_be_focused()
                button.press("Enter")
                expect(page.locator("#status")).to_have_text("全文検索 1件")
                expect(button).to_have_attribute("aria-pressed", "true")
                expect(page.locator("#search-summary")).to_have_text("1行")
                expect(results.locator(".result")).to_have_count(1)
                expect(results.locator(".result")).to_contain_text(f"{name}:3")
                expect(results.locator(".content-snippet")).to_have_text(line)
                expect(results.locator("em")).to_have_count(0)
                assert sum(r["op"] == "content-search" for r in observed) == 1
                query.fill("日本")
                expect(results.locator(".result")).to_have_text(f"· {name}")
                expect(paths).to_have_attribute("aria-pressed", "true")
                assert sum(r["op"] == "content-search" for r in observed) == 1
                # Modified Down is still the editor's shortcut, not a result-selection command.
                page.evaluate("""() => {
                  document.addEventListener("keydown", event => {
                    if (event.target.id === "query" && event.key === "ArrowDown")
                      document.body.dataset.searchArrowDefault = String(event.defaultPrevented);
                  });
                }""")
                for modifier in ("Shift", "Control", "Alt", "Meta"):
                    query.press(f"{modifier}+ArrowDown")
                    expect(query).to_be_focused(timeout=1200)
                    expect(page.locator("body")).to_have_attribute("data-search-arrow-default", "false")
                    expect(results.locator(".result")).to_have_text(f"· {name}")
                query.press("ArrowDown")
                expect(results.locator(".result")).to_be_focused()
                query.fill(marker)
                expect(page.locator("#status")).to_have_text("0件")
                expect(button).to_have_attribute("aria-pressed", "false")
                (scope / f"{marker}-new.txt").write_text("not a result in contents", encoding="utf-8")
                query.press("Enter")
                expect(results.locator(".result")).to_have_text(f"· {marker}-new.txt")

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
                expect(page.locator("#search-summary")).to_have_text("検索中…")
                query.fill("日本")
                expect(page.locator("body")).to_have_attribute("data-full-search", "cancelled")
                page.evaluate("window.finishSearch()")
                expect(results.locator(".result")).to_have_text(f"· {name}")
                expect(paths).to_have_attribute("aria-pressed", "true")
                expect(results.get_by_text("stale.txt", exact=False)).to_have_count(0)
                page.evaluate("window.fetch = window.originalSearchFetch")
                query.fill(marker)
                button.click()
                match = results.get_by_role("button", name=f"{name}:3", exact=False)
                expect(match).to_be_visible()
                query.press("ArrowDown")
                expect(match).to_be_focused()
                page.keyboard.press("Enter")
                expect(page.locator("#file-name")).to_have_text(name)
                expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(page.locator(".code-range-status")).to_have_text("3行を選択")
                expect(page.locator("#content")).to_be_focused()
                expect(page.locator("#search-panel")).to_be_hidden()
                page.locator(".code-range-gutter").press("Shift+ArrowDown")
                expect(page.locator(".code-range-status")).to_have_text("3〜4行を選択")

                # Another process can rename a file between the search and opening.
                temporary = scope / "temporary-search.txt"
                temporary.write_text("example", encoding="utf-8")
                query.fill("temporary-search")
                expired = results.get_by_role("button", name="· temporary-search.txt")
                expect(expired).to_be_visible()
                query.press("ArrowDown")
                expect(expired).to_be_focused()
                renamed = temporary.with_name("temporary-search-renamed.txt")
                temporary.rename(renamed)
                with page.expect_response(
                    lambda response: response.url == origin + "/api"
                    and response.request.post_data_json.get("op") == "openSearch"
                ) as failed_open:
                    expired.press("Enter")
                assert failed_open.value.status == 400
                stale_notice = "検索結果のパスが変わりました。もう一度検索してください。"
                expect(page.locator("#status")).to_have_text(stale_notice)
                expect(query).to_be_focused()
                expect(query).to_have_value("temporary-search")
                expect(page.locator("#search-panel")).to_be_hidden()
                expect(page.locator("#file-name")).to_have_text(name)
                expect(page.locator(".code-range-status")).to_have_text("3〜4行を選択")
                before_retry = len(observed)
                query.press("ArrowDown")
                expect(results.get_by_role("button", name=f"· {renamed.name}", exact=True)).to_be_focused()
                assert [r["op"] for r in observed[before_retry:] if r["op"] in ("search", "content-search")] == ["search"]
                expect(page.locator(".code-range-status")).to_have_text("3〜4行を選択")
                page.keyboard.press("Escape")

                stale_term = "StaleContentReview"
                draft = scope / "draft-content.txt"
                moved = scope / "archived-content.txt"
                draft.write_text(f"First line\n{stale_term}\n", encoding="utf-8")
                query.fill(stale_term)
                button.click()
                result = results.get_by_role("button", name="draft-content.txt:2", exact=False)
                expect(result).to_be_visible()
                draft.rename(moved)
                result.click()
                expect(page.locator("#status")).to_have_text(stale_notice)
                expect(page.locator("#file-name")).to_have_text(name)
                expect(query).to_have_value(stale_term)
                expect(query).to_be_focused()
                query.press("Enter")
                expect(page.locator("#status")).to_have_text("0件")
                button.click()
                moved_hit = results.get_by_role("button", name="archived-content.txt:2", exact=False)
                expect(moved_hit).to_be_visible()

                # The user can move to an available control while the selected file is opening.
                endpoint = origin + "/api"
                pending_opens = []

                def is_open(request):
                    return request.url == endpoint and (request.post_data_json or {}).get("op") == "openSearch"

                def hold_open(route):
                    if is_open(route.request):
                        pending_opens.append(route)
                    else:
                        route.continue_()

                page.route(endpoint, hold_open)
                try:
                    with page.expect_request(is_open):
                        moved_hit.press("Enter")
                    settings = page.locator("#settings-toggle")
                    settings.focus()
                    expect(settings).to_be_focused()
                    assert len(pending_opens) == 1
                    pending_opens.pop().continue_()
                    expect(page.locator("body")).to_have_attribute("aria-busy", "false")
                    expect(settings).to_be_focused()
                finally:
                    for route in pending_opens:
                        route.continue_()
                    page.unroute(endpoint, hold_open)
                expect(page.locator("#file-name")).to_have_text(moved.name)
                expect(page.locator(".code-range-status")).to_have_text("2行を選択")

                # With more results than fit, keyboard focus must scroll within
                # the list instead of disappearing behind the mode controls.
                for i in range(22):
                    (scope / f"topic-{i:02}.txt").write_text("example", encoding="utf-8")
                query.fill("topic-")
                cards = results.locator(".result")
                expect(cards).to_have_count(22)
                cards.last.focus()
                for _ in range(14):
                    page.keyboard.press("Shift+Tab")
                    assert page.evaluate("""() => {
                      const button = document.activeElement;
                      const bar = document.querySelector('.search-toolbar').getBoundingClientRect();
                      return button.matches('#results .result') && button.getBoundingClientRect().top >= bar.bottom - 1;
                    }""")

                # The matching word itself must remain visible after wide Japanese context.
                term = "採用決定"
                (scope / "article.txt").write_text("題名\n" + "会議の資料です。" * 12 + term + "詳しい説明。" * 30, encoding="utf-8")
                query.fill(term)
                button.click()
                hit = results.get_by_role("button", name="article.txt:2", exact=False)
                excerpt = hit.locator(".content-snippet")
                expect(excerpt).to_contain_text(term)
                assert excerpt.evaluate("""(element, term) => {
                  const text = element.firstChild;
                  const start = text.textContent.indexOf(term);
                  const range = document.createRange();
                  range.setStart(text, start);
                  range.setEnd(text, start + term.length);
                  const box = element.getBoundingClientRect();
                  const rects = [...range.getClientRects()];
                  return rects.length > 0 && rects.every(r => r.width > 0 && r.left >= box.left - 1 &&
                    r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1);
                }""", term)
                height = hit.bounding_box()["height"]
                hit.focus()
                expect(hit).to_be_focused()
                hit.hover()
                assert hit.bounding_box()["height"] == height
                hit.press("Enter")
                expect(page.locator("#file-name")).to_have_text("article.txt")
                expect(page.locator(".code-range-status")).to_have_text("2行を選択")
            finally:
                context.close()
            check_search_after_changing_top(browser, origin, scope)
            check_repeated_matches(browser, origin, scope)
            check_keyboard_retry(browser, origin, name)
            check_same_folder_names_in_one_tab(browser, origin, scope)
    check_content_search_dismissed_by_file_selection(browser, build, home, env)
    check_empty_full_text_keyboard(browser, build, home, env)
    check_changed_match_before_open(browser, build, home, env)
    check_changed_filename_kind_before_open(browser, build, home, env)



def check_search_during_initial_listing(browser, origin, filename, marker):
    """Search only becomes available after the first real Explorer listing."""
    endpoint = origin + "/api"
    script_url = origin + "/assets/index-*.js"
    held_script = []
    held_api = []
    operations = []

    def is_operation(request, op):
        return request.url == endpoint and (request.post_data_json or {}).get("op") == op

    def gate(route):
        op = (route.request.post_data_json or {}).get("op")
        operations.append(op)
        if op in ("list", "content-search"):
            held_api.append(route)
        else:
            route.continue_()

    with browser.new_context() as context:
        page = context.new_page()
        page.route(script_url, lambda route: held_script.append(route), times=1)
        page.route(endpoint, gate)
        try:
            with page.expect_request(script_url):
                page.goto(origin, wait_until="commit")
            query = page.get_by_role("searchbox", name="ファイルを検索")
            body = page.locator("body")
            form = page.get_by_role("search", name="表示中のフォルダ内を検索")
            panel = page.locator("#search-panel")
            summary = page.locator("#search-summary")
            results = page.locator("#results")
            status = page.locator("#status")
            expect(query).to_be_disabled()
            expect(body).to_have_attribute("aria-busy", "true")
            expect(panel).to_be_hidden()
            expect(status).to_be_empty()

            assert len(held_script) == 1
            with page.expect_request(lambda request: is_operation(request, "list")):
                held_script.pop().continue_()
            expect(body).to_have_attribute("aria-busy", "true")
            expect(query).to_be_disabled()
            expect(panel).to_be_hidden()
            expect(status).to_be_empty()
            assert "search" not in operations and "content-search" not in operations
            assert len(held_api) == 1
            held_api.pop().continue_()

            expect(body).to_have_attribute("aria-busy", "false")
            expect(query).to_be_enabled()
            expect(page.get_by_role("navigation", name="ファイルツリー")).to_contain_text(filename)
            for term, count in ((marker, 1), ("StartupNoSuchResult", 0)):
                query.fill(term)
                expect(status).to_have_text("0件")
                query.press("ArrowDown")
                full_text = page.get_by_role("button", name="全文", exact=True)
                expect(full_text).to_be_focused()
                with page.expect_request(lambda request: is_operation(request, "content-search")):
                    page.keyboard.press("Enter")
                expect(form).to_have_attribute("aria-busy", "true")
                expect(summary).to_have_text("検索中…")
                expect(page.locator("#search-loading")).to_be_visible()
                expect(results).to_be_hidden()
                expect(status).to_be_empty()
                assert len(held_api) == 1
                held_api.pop().continue_()
                expect(summary).to_have_text(f"{count}行")
                expect(status).to_have_text(f"全文検索 {count}件")
                expect(form).not_to_have_attribute("aria-busy", "true")
                expect(page.locator("#search-loading")).to_be_hidden()
                if count:
                    expect(results.get_by_role("button", name=f"{filename}:3", exact=False)).to_be_visible()
                else:
                    expect(results).to_be_hidden()
                    expect(results).to_be_empty()
            assert operations.count("search") == operations.count("content-search") == 2
        finally:
            for route in [*held_script, *held_api]:
                route.abort()



def check_search_after_changing_top(browser, origin, scope):
    marker = "ChangeTopMarker"
    old_name = "旧トップ.txt"
    new_name = "新しい資料.md"
    child = scope / "資料室"
    child.mkdir()
    (scope / old_name).write_text(marker, encoding="utf-8")
    (child / new_name).write_text(f"heading\n\n{marker}\n", encoding="utf-8")
    with browser.new_context(viewport={"width": 960, "height": 700}, has_touch=True) as context:
        page = context.new_page()
        requests = []

        def record_content_search(request):
            if request.url != origin + "/api":
                return
            body = request.post_data_json
            if body["op"] == "content-search":
                requests.append(body["context"]["root"])

        page.on("request", record_content_search)
        page.goto(origin)
        query = page.locator("#query")
        expect(query).to_be_enabled()
        mode = page.get_by_role("button", name="全文", exact=True)
        panel = page.locator("#search-panel")
        results = page.locator("#results")
        # Let the server complete the first search and postpone delivery to the
        # controller, even if the browser view has already canceled its signal.
        page.evaluate("""() => {
          const fetchNormally = window.fetch;
          window.fetch = async (url, options) => {
            if (url !== "/api" || JSON.parse(options.body).op !== "content-search")
              return fetchNormally(url, options);
            window.fetch = fetchNormally;
            options.signal.addEventListener("abort", () => document.body.dataset.oldSearchAborted = "yes");
            const response = await fetchNormally(url, options);
            const result = await response.clone().json();
            document.body.dataset.oldSearchCount = String(result.results.length);
            await new Promise(resolve => { window.releaseOldSearch = resolve; });
            return response;
          };
        }""")
        query.fill(marker)
        mode.tap()
        expect(page.locator("body")).to_have_attribute("data-old-search-count", "2")
        expect(page.locator("#search-summary")).to_have_text("検索中…")

        folder = page.locator("#tree").get_by_role("button", name=child.name, exact=True)
        folder.focus()
        page.keyboard.press("Tab")
        expect(folder_top_button(folder)).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#folder-name")).to_have_text(child.name)
        expect(page.locator("body")).to_have_attribute("data-old-search-aborted", "yes")
        expect(panel).to_be_hidden()
        expect(query).to_have_value("")
        expect(query).to_be_enabled()

        query.fill(marker)
        page.evaluate("window.releaseOldSearch()")
        expect(page.locator("#status")).to_have_text("0件")
        expect(results.locator(".result")).to_have_count(0)
        expect(mode).to_have_attribute("aria-pressed", "false")
        mode.tap()
        hit = results.get_by_role("button", name=f"{new_name}:3", exact=False)
        expect(hit).to_be_visible()
        expect(results.locator(".result")).to_have_count(1)
        assert len(requests) == 2 and requests[0] != requests[1]
        hit.tap()
        expect(page.locator("#file-name")).to_have_text(new_name)
        expect(page.locator("#folder-name")).to_have_text(child.name)
        expect(page.locator(".code-range-status")).to_have_text("3行を選択")
        expect(panel).to_be_hidden()


def check_repeated_matches(browser, origin, scope):
    marker = "RepeatedExact"
    name = "同じ名前 𠮷.md"
    folders = [scope / "第1分室", scope / "第2分室"]
    sources = {}
    expected = {}
    for folder in folders:
        folder.mkdir()
        file = folder / name
        lines = [folder.name, f"{marker} {marker}", "", "本文", marker]
        source = "\r\n".join(lines) + "\r\n"
        file.write_bytes(source.encode())
        sources[file] = source
        for n in (2, 5):
            expected[f"{folder.name}/{name}:{n}"] = lines[n - 1]

    with browser.new_context(viewport={"width": 960, "height": 700}) as context:
        for folder, line in zip(folders, (5, 2), strict=True):
            # Each tab starts with the common top, then opens the selected result's folder.
            page = context.new_page()
            try:
                page.goto(origin)
                query = page.locator("#query")
                expect(query).to_be_enabled()
                query.fill(marker)
                expect(page.locator("#status")).to_have_text("0件")
                query.press("ArrowDown")
                mode = page.get_by_role("button", name="全文", exact=True)
                expect(mode).to_be_focused()
                page.keyboard.press("Enter")

                expect(page.locator("#search-summary")).to_have_text("4行")
                rows = page.locator("#results .result")
                actual = rows.evaluate_all("""rows => rows.map(row => [
                  row.firstChild.textContent, row.querySelector('.content-snippet').textContent,
                ])""")
                assert len(actual) == len(expected) and dict(actual) == expected
                label = f"{folder.name}/{name}:{line}"
                index = [path for path, _ in actual].index(label)
                query.press("ArrowDown")
                for _ in range(index):
                    page.keyboard.press("Tab")
                expect(rows.nth(index)).to_be_focused()
                page.keyboard.press("Enter")

                file = folder / name
                expect(page.locator("#file-name")).to_have_attribute("title", str(file.resolve()))
                expect(page.locator("#folder-name")).to_have_text(folder.name)
                expect(page.locator(".code-range-status")).to_have_text(f"{line}行を選択")
                expect(page.locator("#content")).to_be_focused()
                assert page.locator("#content .code").text_content() == sources[file]
            finally:
                page.close()


def check_keyboard_retry(browser, origin, name):
    error = "ファイル名を検索できませんでした。少し待って再試行してください。"
    endpoint = origin + "/api"
    with browser.new_context() as context:
        page = context.new_page()
        page.goto(origin)
        query = page.locator("#query")
        expect(query).to_be_enabled()
        searches = []
        blocked = []

        def handle(route):
            data = route.request.post_data_json
            if data["op"] in ("search", "content-search"):
                searches.append(data["op"])
            if searches == ["search"] and data["op"] == "search":
                blocked.append(route)
            else:
                route.continue_()

        page.route(endpoint, handle)
        try:
            with page.expect_request(
                lambda r: r.url == endpoint and r.post_data_json.get("op") == "search"
            ):
                query.fill("日本")
            expect(page.locator("#search-form")).to_have_attribute("aria-busy", "true")
            query.press("ArrowDown")
            expect(query).to_be_focused()
            assert len(blocked) == 1
            blocked.pop().fulfill(status=422, json={"error": error})

            expect(page.locator("#status")).to_have_text(error)
            filename = page.get_by_role("button", name="ファイル名", exact=True)
            expect(filename).to_be_focused()
            expect(filename).to_have_attribute("aria-pressed", "true")
            page.keyboard.press("Enter")
            expect(page.locator("#status")).to_have_text("1件")
            expect(page.locator("#results .result")).to_have_text(f"· {name}")
            expect(filename).to_be_focused()
            assert searches == ["search", "search"]
        finally:
            for route in blocked:
                route.continue_()
            page.unroute(endpoint, handle)



def check_same_folder_names_in_one_tab(browser, origin, scope):
    directory = "同名閲覧室"
    filename = "本文.txt"
    marker = "VerifiedReadingLine"
    fixtures = [
        ("東分室", f"東の原文\r\n{marker}\r\n", 2),
        ("西分室", f"西の原文\n追記\n{marker}\n", 3),
    ]
    for branch, source, _ in fixtures:
        folder = scope / branch / directory
        folder.mkdir(parents=True)
        (folder / filename).write_bytes(source.encode())

    with browser.new_context(viewport={"width": 800, "height": 620}) as context:
        page = context.new_page()
        page.goto(origin)
        query = page.get_by_role("searchbox", name="ファイルを検索")
        heading = page.locator("#folder-name")
        tree = page.get_by_role("navigation", name="ファイルツリー")
        content = page.get_by_role("region", name="ファイルの内容")
        results = page.locator("#results .result")
        parent = page.get_by_role("button", name="親を一段表示", exact=True)

        def focus_visible(control):
            expect(control).to_be_focused()
            expect(control).to_be_in_viewport()
            assert control.evaluate("el => el.matches(':focus-visible')")
            expect(control).to_have_css("outline-style", "solid")

        for branch, source, line in fixtures:
            folder = scope / branch / directory
            query.fill(directory)
            path = f"▸ {branch}/{directory}"
            expect(results.filter(has_text=path)).to_have_count(1)
            query.press("ArrowDown")
            focus_visible(results.first)
            for _ in range(results.all_text_contents().index(path)):
                page.keyboard.press("Tab")
            focus_visible(results.filter(has_text=path))
            page.keyboard.press("Enter")
            expect(heading).to_have_attribute("title", str(folder.resolve()))
            focus_visible(heading)
            expect(tree.locator("[aria-current]")).to_have_count(0)
            expect(content).to_be_empty()

            # Starting from the new top heading reaches its own Explorer row,
            # not a selected row from the last directory with the same name.
            page.keyboard.press("Tab")
            focus_visible(page.get_by_role("button", name="絞り込み", exact=True))
            page.keyboard.press("Tab")
            row = tree.get_by_role("button", name=filename, exact=True)
            focus_visible(row)
            page.keyboard.press("Enter")
            focus_visible(row)
            expect(row).to_have_attribute("aria-current", "true")
            expect(content.locator("pre.code")).to_be_visible()
            assert content.locator("pre.code").text_content() == source

            query.fill(marker)
            expect(page.locator("#search-summary")).to_have_text("0件")
            query.press("ArrowDown")
            focus_visible(page.get_by_role("button", name="全文", exact=True))
            page.keyboard.press("Enter")
            expect(results).to_have_count(1)
            query.press("ArrowDown")
            focus_visible(results.first)
            expect(results.first).to_contain_text(f"{filename}:{line}")
            page.keyboard.press("Enter")
            focus_visible(content)
            expect(content.locator(".code-range-status")).to_have_text(f"{line}行を選択")
            expect(tree.locator("[aria-current]")).to_have_count(1)
            expect(row).to_have_attribute("aria-current", "true")
            assert content.locator("pre.code").text_content() == source
            page.keyboard.press("Tab")
            focus_visible(page.get_by_role("group", name="コードの行番号"))

            for expected in (folder.parent, scope):
                parent.press("Enter")
                expect(heading).to_have_attribute("title", str(expected.resolve()))
                focus_visible(heading)
                expect(tree.locator("[aria-current]")).to_have_count(0)
                expect(content).to_be_empty()



def check_content_search_dismissed_by_file_selection(browser, build, home, env):
    """A completed search cannot take back the reader after the user has left its popup."""
    with TemporaryDirectory(prefix="leave-search-for-file-", dir=home) as fixture:
        root = Path(fixture)
        (root / "reference.txt").write_text("one\nPreservedSearchTerm\n", encoding="utf-8")
        cases = [("pointer.txt", "pointer chosen"), ("keyboard.txt", "keyboard chosen")]
        for name, text in cases:
            (root / name).write_text(text, encoding="utf-8")

        with foreground(build, env, target=str(root)) as origin:
            page = browser.new_page(viewport={"width": 1060, "height": 740})
            try:
                page.goto(origin)
                query = page.get_by_role("searchbox", name="ファイルを検索")
                modes = page.get_by_role("group", name="検索対象")
                full_text = modes.get_by_role("button", name="全文", exact=True)
                tree = page.get_by_role("navigation", name="ファイルツリー")
                content = page.get_by_role("region", name="ファイルの内容")
                results = page.locator("#results")
                panel = page.locator("#search-panel")
                status = page.locator("#status")

                def open_search():
                    query.fill("PreservedSearchTerm")
                    expect(status).to_have_text("0件")
                    query.press("ArrowDown")
                    expect(full_text).to_be_focused()
                    page.keyboard.press("Enter")

                for index, (name, source) in enumerate(cases):
                    # Delay delivering a real completed result, even if fetch is aborted.
                    page.evaluate("""() => {
                      const original = window.fetch;
                      window.fetch = async (url, init) => {
                        if (url !== "/api" || JSON.parse(init.body).op !== "content-search")
                          return original(url, init);
                        window.fetch = original;
                        const response = await original(url, init);
                        const value = await response.clone().json();
                        if (!response.ok || value.results[0]?.displayPath !== "reference.txt")
                          throw new Error("Expected a real completed content match");
                        return new Promise(resolve => {
                          document.body.dataset.dismissedSearch = "held";
                          init.signal.addEventListener("abort", () => {
                            document.body.dataset.dismissedSearch = "cancelled";
                          }, {once:true});
                          window.releaseDismissedSearch = () => resolve(response);
                        });
                      };
                    }""")
                    open_search()
                    expect(page.locator("body")).to_have_attribute("data-dismissed-search", "held")
                    expect(page.locator("#search-summary")).to_have_text("検索中…")

                    row = tree.get_by_role("button", name=name, exact=True)
                    if not index:
                        row.click()
                    else:
                        # Tab out of the empty search results while the reply is held.
                        page.keyboard.press("Tab")
                        expect(page.get_by_role("button", name="親を一段表示", exact=True)).to_be_focused()
                        for control in (
                            page.locator("#folder-name"),
                            page.get_by_role("button", name="絞り込み", exact=True),
                            row,
                        ):
                            page.keyboard.press("Tab")
                            expect(control).to_be_focused()
                        page.keyboard.press("Enter")
                    expect(page.locator("body")).to_have_attribute("data-dismissed-search", "cancelled")
                    expect(content.locator("pre.code")).to_have_text(source)
                    expect(row).to_have_attribute("aria-current", "true")
                    expect(row).to_be_focused()
                    expect(panel).to_be_hidden()
                    page.evaluate("""async () => {
                      window.releaseDismissedSearch();
                      await new Promise(requestAnimationFrame);
                      await new Promise(requestAnimationFrame);
                    }""")
                    expect(panel).to_be_hidden()
                    expect(results).to_be_empty()
                    expect(status).to_be_empty()
                    expect(row).to_be_focused()
                    expect(content.locator("pre.code")).to_have_text(source)
                    expect(query).to_have_value("PreservedSearchTerm")

                    # Returning to the same query offers the filename mode again.
                    query.focus()
                    expect(status).to_have_text("0件")
                    expect(modes.get_by_role("button", name="ファイル名")).to_have_attribute("aria-pressed", "true")
                    expect(results).to_be_empty()
                    full_text.press("Enter")
                    expect(results.get_by_role("button", name="reference.txt:2", exact=False)).to_be_visible()
                    expect(row).to_have_attribute("aria-current", "true")
                    page.keyboard.press("Escape")
                    expect(query).to_be_focused()
                    expect(query).to_have_value("")
            finally:
                page.close()


def check_empty_full_text_keyboard(browser, build, home, env):
    """After an empty or excluded full-text query, ArrowDown offers the other usable search."""
    with TemporaryDirectory(prefix="content-fallback-", dir=home) as folder:
        root = Path(folder)
        for top, expected in ((root / "sources", "0行"), (root / "node_modules", "検索対象外")):
            top.mkdir()
            name = "release-summary.txt"
            source = "publication notes\n"
            (top / name).write_text(source, encoding="utf-8")
            with foreground(build, env, target=str(top)) as origin, browser.new_context() as context:
                page = context.new_page()
                page.goto(origin)
                query = page.get_by_role("searchbox", name="ファイルを検索")
                paths = page.get_by_role("button", name="ファイル名", exact=True)
                contents = page.get_by_role("button", name="全文", exact=True)
                hit = page.locator("#results").get_by_role("button", name=f"· {name}")
                query.fill("release")
                expect(hit).to_be_visible()
                contents.click()
                expect(page.locator("#search-summary")).to_have_text(expected)
                # Down chooses a control but never starts another read by itself.
                query.press("ArrowDown")
                expect(paths).to_be_focused()
                expect(contents).to_have_attribute("aria-pressed", "true")
                page.keyboard.press("Enter")
                expect(hit).to_be_visible()
                query.press("ArrowDown")
                expect(hit).to_be_focused()
                page.keyboard.press("Enter")
                content = page.get_by_role("region", name="ファイルの内容")
                expect(page.locator("#file-name")).to_have_text(name)
                expect(content.locator("pre")).to_have_text(source)
                expect(content).to_be_focused()
                page.keyboard.press("Tab")
                expect(content.get_by_role("group", name="コードの行番号")).to_be_focused()


def check_changed_match_before_open(browser, build, home, env):
    """A search result is a line hint, not permission to mark unrelated updated text as a hit."""
    with TemporaryDirectory(prefix="changed-content-hit-", dir=home) as folder:
        root = Path(folder)
        target = root / "notes.txt"
        term = "κόσμος"
        # English/default Unicode lowercasing yields final ς at the word boundary,
        # but the search contract also accepts σ and does not depend on browser locale.
        original = "start\r\nΚΌΣΜΟΣ previously\rfinish"
        cases = [
            ("added\nstart\nΚΌΣΜΟΣ previously\nfinish", False),
            ("Start\rCurrent κόσμοσ\rUpdated", True),
            ("ΚΌΣΜΟΣ on the only remaining line", False),
        ]
        with foreground(build, env, target=str(root)) as origin:
            for replacement, still_matches in cases:
                target.write_bytes(original.encode())
                with browser.new_context(locale="tr-TR") as context:
                    page = context.new_page()
                    requests = []
                    page.on("request", lambda r: requests.append(r.post_data_json) if r.url == origin + "/api" else None)
                    page.goto(origin)
                    query = page.get_by_role("searchbox", name="ファイルを検索")
                    query.fill(term)
                    page.get_by_role("button", name="全文", exact=True).click()
                    hit = page.locator("#results").get_by_role("button", name="notes.txt:2", exact=False)
                    expect(hit).to_be_visible()
                    target.write_bytes(replacement.encode())
                    hit.press("Enter")
                    content = page.get_by_role("region", name="ファイルの内容")
                    expect(content).to_be_focused()
                    expect(content.locator("pre.code")).to_be_visible()
                    selection = content.locator(".code-range-status")
                    if still_matches:
                        expect(selection).to_have_text("2行を選択")
                        expect(page.locator("#status")).to_be_empty()
                    else:
                        expect(selection).to_be_empty()
                        expect(page.locator("#status")).to_have_text("検索結果の行に語句が見つかりません。もう一度検索してください。")
                    # Recheck the displayed bytes, not a second file read or persisted query.
                    assert [r["op"] for r in requests].count("read") == 1
                    opening = next(r for r in requests if r["op"] == "openSearch")
                    assert term not in str(opening) and opening["location"] == {"from": 2, "to": 2}
                    assert page.evaluate("""q => [localStorage, sessionStorage].every(storage =>
                      Object.values(storage).every(value => !value.includes(q)))""", term)
                    assert target.read_bytes() == replacement.encode()

def check_changed_filename_kind_before_open(browser, build, home, env):
    """Opening a filename hit cannot silently switch a file action into folder navigation or back."""
    with TemporaryDirectory(prefix="replaced-search-kind-", dir=home) as folder:
        for was_folder in (False, True):
            root = Path(folder) / ("folder-first" if was_folder else "file-first")
            root.mkdir()
            candidate = root / "same-name.txt"
            if was_folder:
                candidate.mkdir()
            else:
                candidate.write_text("old candidate", encoding="utf-8")
            (root / "reference.txt").write_text("current source", encoding="utf-8")

            with foreground(build, env, target=str(root)) as origin, browser.new_context() as context:
                page = context.new_page()
                page.goto(origin)
                query = page.get_by_role("searchbox", name="ファイルを検索")
                results = page.locator("#results")
                heading = page.locator("#folder-name")
                content = page.get_by_role("region", name="ファイルの内容")
                page.get_by_role("button", name="reference.txt", exact=True).press("Enter")
                expect(content.locator("pre.code")).to_have_text("current source")
                query.fill("same-name")
                sign = "▸" if was_folder else "·"
                old = results.get_by_role("button", name=f"{sign} {candidate.name}", exact=True)
                expect(old).to_be_visible()
                if was_folder:
                    candidate.rmdir()
                    candidate.write_text("replacement source", encoding="utf-8")
                else:
                    candidate.unlink()
                    candidate.mkdir()
                    (candidate / "inside.txt").write_text("replacement folder", encoding="utf-8")
                old.press("Enter")
                expect(page.locator("#status")).to_contain_text("もう一度検索してください", timeout=1200)
                expect(heading).to_have_attribute("title", str(root))
                expect(content.locator("pre.code")).to_have_text("current source")
                expect(query).to_have_value("same-name")
                expect(query).to_be_focused()
                expect(results).to_be_hidden()

                query.press("ArrowDown")
                sign = "·" if was_folder else "▸"
                refreshed = results.get_by_role("button", name=f"{sign} {candidate.name}", exact=True)
                expect(refreshed).to_be_focused()
                page.keyboard.press("Enter")
                if was_folder:
                    expect(heading).to_have_attribute("title", str(root))
                    expect(content.locator("pre.code")).to_have_text("replacement source")
                    expect(content).to_be_focused()
                else:
                    expect(heading).to_have_attribute("title", str(candidate))
                    expect(content).to_be_empty()
                    expect(heading).to_be_focused()
                    expect(page.get_by_role("button", name="inside.txt", exact=True)).to_be_visible()
