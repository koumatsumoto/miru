"""Exercise local preview budgets and same-name images through the bundled viewer."""

from base64 import b64encode
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote, urlsplit
import zlib

from playwright.sync_api import expect
from browser_foreground import foreground

MAX_FILE_BYTES = 2 * 1024 * 1024


def png_chunk(kind, payload):
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))


def pixel(color, size=None):
    header = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    data = png_chunk(b"IDAT", zlib.compress(b"\0" + bytes(color)))
    end = png_chunk(b"IEND", b"")
    if size is None:
        return header + data + end
    # A valid metadata chunk reaches the exact byte threshold without a large decoded image.
    prefix = b"Comment\0"
    padding = size - len(header + data + end) - len(png_chunk(b"tEXt", prefix))
    result = header + data + png_chunk(b"tEXt", prefix + b"A" * padding) + end
    assert len(result) == size
    return result


def check_preview_read_permission_recovery(page, entry, file):
    if os.name != "posix":
        print("SKIP real preview permission recovery: requires POSIX permissions")
        return
    mode = stat.S_IMODE(file.stat().st_mode)
    try:
        file.chmod(0)
        # Root, capabilities or unusual filesystems may still permit opening it.
        try:
            with file.open("rb"):
                print("SKIP real preview permission recovery: file is still readable")
                return
        except PermissionError:
            pass
        entry(file.name).click()
        pane = page.locator("#content")
        expect(pane).to_contain_text("アクセス権")
        expect(pane).not_to_contain_text("Recovered")
        expect(pane.locator("iframe, pre")).to_have_count(0)
        expect(page.locator("#status")).to_contain_text("アクセス権")
    finally:
        file.chmod(mode)

    entry("empty.md").click()
    entry(file.name).click()
    frame = pane.frame_locator("iframe.document-preview")
    expect(frame.get_by_role("heading", name="Recovered", exact=True)).to_be_visible()
    expect(page.locator("#status")).to_have_text("")


def check_preview_status(page, url, entry):
    pane = page.get_by_role("region", name="ファイルの内容")
    status = page.locator("#status")
    skeleton = pane.locator(".loading-skeleton")
    endpoint = url + "/api"
    held = []
    problem = "Markdown の読み取りに失敗しました。"

    def delay_read(route):
        if (route.request.post_data_json or {}).get("op") == "read":
            held.append(route)
        else:
            route.continue_()

    page.route(endpoint, delay_read)
    try:
        entry("retry.md").click()
        expect(pane).to_have_attribute("aria-busy", "true")
        expect(skeleton).to_be_visible()
        expect(skeleton).to_have_attribute("aria-hidden", "true")
        expect(pane).to_have_text("")
        expect(status).to_have_text("")
        assert len(held) == 1
        held.pop().fulfill(status=503, json={"error": problem})
        expect(pane.get_by_text(problem, exact=True)).to_be_visible()
        expect(skeleton).to_have_count(0)
        expect(pane).not_to_have_attribute("aria-busy", "true")
        expect(page.get_by_role("status")).to_have_count(1)
        expect(status).to_have_attribute("role", "status")
        expect(status).to_have_text(problem)
        expect(pane.locator("[role=status], [role=alert], [aria-live]")).to_have_count(0)
    finally:
        page.unroute(endpoint, delay_read)
        for route in held:
            route.continue_()

    entry("empty.md").click()
    expect(pane.get_by_text("このMarkdownファイルは空です。", exact=True)).to_be_visible()
    expect(pane.get_by_text(problem, exact=True)).to_have_count(0)
    expect(status).to_have_text("")
    expect(status).to_have_attribute("tabindex", "-1")
    expect(pane).not_to_have_attribute("aria-busy", "true")

    entry("retry.md").click()
    frame = pane.frame_locator("iframe.document-preview")
    expect(frame.get_by_role("heading", name="Recovered", exact=True)).to_be_visible()
    expect(pane.get_by_text(problem, exact=True)).to_have_count(0)
    expect(status).to_have_text("")
    expect(skeleton).to_have_count(0)
    expect(pane).not_to_have_attribute("aria-busy", "true")

    # A 200 reply without source text isn't evidence that the selected document is empty.
    def omit_source(route):
        if (route.request.post_data_json or {}).get("op") == "read":
            route.fulfill(json={"mime": "text/markdown", "binary": False, "data": ""})
        else:
            route.continue_()

    page.route(endpoint, omit_source)
    try:
        entry("empty.md").click()
        expect(pane).to_have_text("Miruから有効な応答がありませんでした。")
        expect(status).to_have_text("Miruから有効な応答がありませんでした。")
    finally:
        page.unroute(endpoint, omit_source)
    entry("retry.md").click()
    expect(frame.get_by_role("heading", name="Recovered", exact=True)).to_be_visible()
    expect(status).to_have_text("")
    entry("empty.md").click()
    expect(pane).to_have_text("このMarkdownファイルは空です。")
    expect(status).to_have_text("")


def check_optional_fence_highlighting(page, entry):
    # Parsing succeeds in the real Worker; lose only the optional decoration reply.
    page.evaluate("""() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(message, ...args) {
            if (message.op !== 'highlight') return post.call(this, message, ...args);
            Worker.prototype.postMessage = post;
            queueMicrotask(() => this.dispatchEvent(new Event('messageerror')));
        };
    }""")
    entry("fences.md").click()
    frame = page.frame_locator("iframe.document-preview")
    heading = frame.get_by_role("heading", name="資料", exact=True)
    expect(heading).to_be_visible()
    blocks = frame.locator("pre > code")
    expected = ['const city = "東京🐈";\r\n', "select 1;\r\n"]
    assert blocks.all_text_contents() == expected
    expect(blocks.locator("span")).to_have_count(0)
    expect(frame.get_by_role("heading", name="末尾", exact=True)).to_be_visible()

    entry("retry.md").click()
    expect(frame.get_by_role("heading", name="Recovered", exact=True)).to_be_visible()
    entry("fences.md").click()
    expect(heading).to_be_visible()
    expect(frame.locator("pre.syntax-highlighted")).to_have_count(2)
    assert blocks.all_text_contents() == expected


def check_source_copy_after_highlight_timeout(page, origin, entry, source):
    # Leave one decoration unanswered; the source and its gutter are independent of that deadline.
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
    page.evaluate("""() => {
        const {postMessage, terminate} = Worker.prototype;
        const probe = window.highlightDeadline = {worker: null, busy: false, readableAtDeadline: false};
        Worker.prototype.postMessage = function(message, ...args) {
            if (!probe.worker && message.op === 'highlight' &&
                message.blocks[0]?.hint.filename === 'read-me.ts') {
                probe.worker = this;
                probe.busy = document.querySelector("#content").getAttribute("aria-busy") === "true";
                return;
            }
            return postMessage.call(this, message, ...args);
        };
        Worker.prototype.terminate = function() {
            if (this === probe.worker) {
                const pane = document.querySelector("#content");
                probe.readableAtDeadline = !!pane.querySelector(".code-range-gutter") && !pane.hasAttribute("aria-busy");
                pane.dataset.highlightDeadline = "elapsed";
            }
            return terminate.call(this);
        };
        probe.restore = () => Object.assign(Worker.prototype, {postMessage, terminate});
    }""")
    try:
        entry("read-me.ts").click()
        pane = page.locator("#content")
        code = pane.locator("pre.code")
        expect(code).to_have_text(source, timeout=8_000)
        assert code.text_content() == source
        expect(code.locator("span")).to_have_count(0)
        assert page.evaluate("window.highlightDeadline.busy")
        expect(pane).not_to_have_attribute("aria-busy", "true")

        gutter = page.get_by_role("group", name="コードの行番号")
        gutter.press("Home")
        gutter.press("ArrowDown")
        gutter.press("Shift+ArrowDown")
        gutter.press("Shift+F10")
        menu = page.get_by_role("menu", name="行の操作")
        menu.get_by_role("menuitem", name="行の内容をコピー", exact=True).click()
        expect(page.locator("#status")).to_have_text("行の内容をコピーしました。")
        # Clipboard newline normalization depends on the platform.
        value = page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n")
        assert value == source.split("\r\n", 1)[1].replace("\r\n", "\n")
        expect(pane).to_have_attribute("data-highlight-deadline", "elapsed", timeout=8_000)
        assert page.evaluate("window.highlightDeadline.readableAtDeadline")
        assert code.text_content() == source

        entry("retry.md").click()
        frame = page.frame_locator("iframe.document-preview")
        expect(frame.get_by_role("heading", name="Recovered", exact=True)).to_be_visible()
        entry("read-me.ts").click()
        expect(code.locator(".token-keyword").first).to_have_text("const")
        assert code.text_content() == source
    finally:
        page.evaluate("window.highlightDeadline.restore(); delete window.highlightDeadline")


def check_selected_text_while_highlight_arrives(page, entry, source):
    entry("retry.md").click()
    expect(page.frame_locator("iframe.document-preview").get_by_role("heading", name="Recovered")).to_be_visible()
    # Hold a real worker's ordinary request, then allow exactly that worker to color this file.
    page.evaluate("""() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(message, ...args) {
            if (message.op !== 'highlight' || message.blocks[0]?.hint.filename !== 'read-me.ts') {
                return post.call(this, message, ...args);
            }
            Worker.prototype.postMessage = post;
            this.addEventListener('message', () => { document.body.dataset.colorReply = 'received'; }, {once: true});
            window.resumeColor = () => post.call(this, message, ...args);
        };
    }""")
    entry("read-me.ts").click()
    code = page.locator("#content pre.code")
    expect(code).to_have_text(source)
    # Start the drag inside a line (not at offset zero), then let the worker reply
    # while the mouse is down, before the browser has extended the selection.
    x1, x2, y = code.evaluate("""element => {
        const range = document.createRange();
        range.setStart(element.firstChild, 6);
        range.setEnd(element.firstChild, 10);
        const box = range.getBoundingClientRect();
        return [box.x + 0.1, box.right - 0.1, box.y + box.height / 2];
    }""")
    page.mouse.move(x2, y)
    page.mouse.down()
    try:
        page.evaluate("window.resumeColor()")
        expect(page.locator("body")).to_have_attribute("data-color-reply", "received")
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        page.mouse.move(x1, y, steps=6)
    finally:
        page.mouse.up()
    selected = source[6:10]
    assert page.evaluate("window.getSelection().toString()") == selected
    page.keyboard.press("Control+c")
    assert page.evaluate("navigator.clipboard.readText()") == selected
    expect(code.locator(".token-keyword")).to_have_count(0)
    page.evaluate("window.getSelection().removeAllRanges()")
    expect(code.locator(".token-keyword").first).to_have_text("const")
    assert code.text_content() == source


def check_diagram_theme_during_image_read(page, origin, entry):
    endpoint = origin + "/api"
    held = []
    reads = []

    def operation(request):
        if request.url != endpoint:
            return {}
        return request.post_data_json or {}

    def is_image_request(request):
        body = operation(request)
        return body.get("op") == "resource" and body.get("reference") == "theme-pixel.png"

    def hold_first_image(route):
        if operation(route.request).get("op") == "read":
            reads.append(route.request)
        if not held and is_image_request(route.request):
            held.append(route)
        else:
            route.continue_()

    # The first diagram has already rendered while its companion raster is pending.
    page.evaluate("""() => {
        const {postMessage} = Worker.prototype;
        const {toDataURL} = HTMLCanvasElement.prototype;
        const draws = [], parsers = [];
        Worker.prototype.postMessage = function(message, ...args) {
            if (message.op === 'parse') parsers.push(this);
            return postMessage.call(this, message, ...args);
        };
        HTMLCanvasElement.prototype.toDataURL = function(...args) {
            const png = toDataURL.apply(this, args);
            draws.push(png);
            document.documentElement.dataset.diagramDraws = String(draws.length);
            return png;
        };
        window.themeDrawProbe = {
            draws, reusedParser: () => parsers.length === 2 && parsers[0] === parsers[1],
            restore: () => {
                Worker.prototype.postMessage = postMessage;
                HTMLCanvasElement.prototype.toDataURL = toDataURL;
                delete document.documentElement.dataset.diagramDraws;
            },
        };
    }""")
    page.route(endpoint, hold_first_image)
    settings = page.get_by_role("button", name="設定", exact=True)
    panel = page.locator("#settings-panel")
    theme = page.locator("html")
    initial = theme.get_attribute("data-theme")
    target = "dark" if initial == "light" else "light"
    try:
        with page.expect_request(is_image_request):
            entry("theme-diagram.md").click()
        expect(theme).to_have_attribute("data-diagram-draws", "1")
        expect(page.locator("#content")).to_have_attribute("aria-busy", "true")
        expect(page.locator("iframe.document-preview")).to_have_count(0)
        assert len(held) == 1

        settings.click()
        with page.expect_event("requestfailed", predicate=is_image_request) as abandoned:
            panel.locator(f'input[value="{target}"]').check()
        assert abandoned.value == held[0].request
        assert re.search(r"abort|cancel", abandoned.value.failure or "", re.IGNORECASE)
        expect(theme).to_have_attribute("data-theme", target)
        settings.click()

        frame = page.frame_locator("iframe.document-preview")
        expect(frame.get_by_role("heading", name="Current picture", exact=True)).to_be_visible()
        expect(frame.locator("html")).to_have_attribute("data-theme", target)
        expect(frame.get_by_alt_text("Companion")).to_have_attribute("src", re.compile("^data:image/png;base64,"))
        diagram = frame.locator(".mermaid-figure img")
        assert diagram.evaluate("async img => { await img.decode(); return img.naturalWidth; }") > 0
        first, second = page.evaluate("window.themeDrawProbe.draws")
        assert first != second
        expect(diagram).to_have_attribute("src", second)
        assert page.evaluate("window.themeDrawProbe.reusedParser()")
        assert len(reads) == 1
    finally:
        page.unroute(endpoint, hold_first_image)
        for route in held:
            route.fallback()
        page.evaluate("window.themeDrawProbe.restore(); delete window.themeDrawProbe")
    settings.click()
    panel.locator(f'input[value="{initial}"]').check()
    expect(theme).to_have_attribute("data-theme", initial)
    settings.click()
    expect(frame.locator("html")).to_have_attribute("data-theme", initial)


def check_preview_for_resolved_modes(page, entry):
    pane = page.locator("#content")
    frame = page.frame_locator("iframe.document-preview")
    code = page.locator("[data-mode=code]")
    preview = page.locator("[data-mode=preview]")
    entry("handoff.md").click()
    expect(frame.get_by_role("heading", name="Continue reading", exact=True)).to_be_visible()
    details = frame.locator("details")
    expect(details.locator("summary")).to_have_text("Report & notes")
    expect(details.locator("kbd")).to_have_text("Alt")
    good = details.get_by_alt_text("Readable")
    bad = details.get_by_alt_text("Unavailable figure")
    expect(good).to_have_attribute("title", "A & B")
    expect(good).to_have_attribute("width", "3")
    expect(good).to_have_attribute("height", "2")
    assert good.evaluate("async img => { await img.decode(); return img.naturalWidth; }") == 1
    assert bad.evaluate("img => img.decode().then(() => false, () => true)")
    # A malformed embedded image retains its native alternative text, not a document-wide error.
    expect(bad).to_have_attribute("alt", "Unavailable figure")
    expect(pane.locator(".message")).to_have_count(0)

    code.click()
    expect(pane.locator("pre.code")).to_contain_text("# Continue reading")
    entry("theme-pixel.png").click()
    expect(preview).to_have_attribute("aria-pressed", "true")
    expect(pane.locator(".image-preview img")).to_be_visible()
    entry("malformed-preview.png").click()
    expect(pane.locator(".message")).to_have_text(
        "画像を表示できません。ファイルの内容または画像形式を確認してください。"
    )
    entry("handoff.md").click()
    expect(code).to_have_attribute("aria-pressed", "true")
    expect(pane.locator("pre.code")).to_contain_text("# Continue reading")
    expect(pane.locator("iframe")).to_have_count(0)
    preview.click()
    expect(frame.get_by_role("heading", name="Continue reading", exact=True)).to_be_visible()


def check_escaped_image_after_code_view(page, entry, fetched, picture, reference, source):
    start = len(fetched)
    entry("figures.md").click()
    frame = page.frame_locator("iframe.document-preview")
    inline = frame.get_by_alt_text("Reference", exact=True)
    sized = frame.get_by_alt_text("Author’s box", exact=True)

    def expect_picture():
        data = "data:image/png;base64," + b64encode(picture.read_bytes()).decode()
        for image in (inline, sized):
            expect(image).to_have_attribute("src", data)
            assert image.evaluate("async img => { await img.decode(); return img.naturalWidth; }") == 1

    expect_picture()
    widths = []
    for width in (1100, 780):
        page.set_viewport_size({"width": width, "height": 730})
        box = sized.bounding_box()
        assert abs(box["width"] / box["height"] - 1.5) < 0.01
        widths.append(box["width"])
    assert 0 < widths[1] < widths[0] < 1200
    page.get_by_role("button", name="コード", exact=True).press("Enter")
    assert page.locator("#content pre.code").text_content() == source
    picture.write_bytes(pixel((244, 146, 30)))
    page.get_by_role("button", name="プレビュー", exact=True).press("Enter")
    expect_picture()
    assert fetched[start:] == [reference, reference]


def check_preview_scroll_after_deletion(browser, build, home, env):
    with TemporaryDirectory(prefix="preview-deletion-", dir=home) as temporary:
        root = Path(temporary)
        original = root / "original.md"
        next_file = root / "next.md"
        body = "".join(f"Paragraph {i}.\n\n" for i in range(1, 141))
        original.write_text(f"# Original view\n\n{body}", encoding="utf-8")
        next_file.write_text(f"# Next view\n\n{body}", encoding="utf-8")
        for args in (("init", "-q"), ("add", original.name, next_file.name), ("commit", "-qm", "original")):
            subprocess.run(
                ["git", "-C", str(root), "-c", "user.name=Miru", "-c", "user.email=miru@example.test", *args],
                env=env, check=True, capture_output=True,
            )

        with foreground(build, env, target=str(root)) as url:
            page = browser.new_page(viewport={"width": 950, "height": 380})
            held = []
            endpoint = url + "/api"
            pause_git = True

            def delay_git(route):
                if pause_git and (route.request.post_data_json or {}).get("op") == "tree-git":
                    held.append(route)
                else:
                    route.continue_()

            page.route(endpoint, delay_git)
            try:
                page.goto(url)
                tree = page.get_by_role("navigation", name="ファイルツリー")
                current = tree.get_by_role("button", name=re.compile(r"^original\.md(?:$| ·)"))
                current.click()
                preview = page.frame_locator("iframe.document-preview")
                old_heading = preview.get_by_role("heading", name="Original view", exact=True)
                old_heading.hover()
                page.mouse.wheel(0, 800)
                scroller = preview.locator("html")
                expect(scroller).not_to_have_js_property("scrollTop", 0)
                position = scroller.evaluate("element => element.scrollTop")
                assert len(held) == 1
                original.unlink()
                pause_git = False
                held.pop().continue_()

                # The file has disappeared, but this reading snapshot stays put
                # until the reader explicitly asks to see the removal.
                expect(current).to_have_attribute("aria-label", re.compile("削除済み"))
                expect(scroller).to_have_js_property("scrollTop", position)
                expect(old_heading).to_have_text("Original view")
                diff = page.get_by_role("button", name="差分", exact=True)
                expect(diff).to_have_attribute("aria-pressed", "false")
                diff.click()
                expect(page.locator(".diff-side .removed").first).to_contain_text("# Original view")
                expect(page.locator("iframe.document-preview")).to_have_count(0)
                assert page.locator(".diff-side").evaluate_all(
                    "elements => elements.every(element => element.scrollTop === 0)"
                )

                tree.get_by_role("button", name=next_file.name, exact=True).click()
                expect(preview.get_by_role("heading", name="Next view", exact=True)).to_be_in_viewport()
                expect(scroller).to_have_js_property("scrollTop", 0)
                expect(page.locator(".diff-side")).to_have_count(0)
            finally:
                page.close()


def check_preview_resources(browser, build, home, env):
    with TemporaryDirectory(dir=home) as temporary:
        root = Path(temporary)
        colors = {"left": (255, 0, 0), "right": (0, 0, 255)}
        images = {}
        for name, color in colors.items():
            folder = root / name
            folder.mkdir()
            source = f"# {name}\n\n![{name}](cover.png)"
            if name == "left":
                source += "\n\n![same image again](cover.png)"
            (folder / "notes.md").write_text(source)
            images[name] = pixel(color)
            (folder / "cover.png").write_bytes(images[name])
        (root / "images.md").write_text(
            "# Before\n\n![Exact size](exact.png)\n\n![Oversized](large.png)"
            "\n\n![Missing](missing.png)\n\n![Empty](empty.png)\n\n# After"
        )
        (root / "exact.png").write_bytes(pixel((0, 255, 0), MAX_FILE_BYTES))
        (root / "large.png").write_bytes(pixel((0, 255, 0), MAX_FILE_BYTES + 1))
        (root / "empty.png").touch()
        (root / "empty.md").touch()
        copy_source = 'const one = 1;\r\n\tconst 名 = "青🪐";  \r\n// e\u0301'
        (root / "read-me.ts").write_bytes(copy_source.encode("utf-8"))
        (root / "fences.md").write_bytes((
            '# 資料\r\n\r\n~~~js\r\nconst city = "東京🐈";\r\n~~~\r\n'
            '\r\n~~~sql\r\nselect 1;\r\n~~~\r\n\r\n## 末尾\r\n'
        ).encode("utf-8"))
        (root / "theme-diagram.md").write_text(
            "# Current picture\n\n~~~mermaid\nflowchart LR\n  A[準備] --> B[完了]\n~~~\n"
            "\n![Companion](theme-pixel.png)\n",
            encoding="utf-8",
        )
        (root / "theme-pixel.png").write_bytes(pixel((0, 122, 245)))
        (root / "handoff.md").write_text(
            '<DeTaIlS OpEn><SuMmArY>Report &amp; notes</SuMmArY>Press <kbd>Alt</kbd>.'
            '<img src="theme-pixel.png" alt="Readable" title="A &amp; B" width="3" height="2">'
            '<img src="malformed-preview.png" alt="Unavailable figure"></DeTaIlS>\n'
            '\n# Continue reading\n',
            encoding="utf-8",
        )
        (root / "malformed-preview.png").write_bytes(b"truncated picture")
        # One URL decode must distinguish a literal %20 in a filename from a real space.
        picture = root / "図 日本 # %20.PNG"
        reference = quote(picture.name, safe="") + "?v=1#thumbnail"
        figures = (
            "# Figures\n\n![Reference][figure]\n\n"
            f'<img src="{reference}" alt="Author’s box" width="1200" height="800">\n\n'
            f"[figure]: {reference}\n"
        )
        picture.write_bytes(pixel((17, 116, 49)))
        (root / "figures.md").write_text(figures, encoding="utf-8")
        (root / "retry.md").write_text("# Recovered\n", encoding="utf-8")
        (root / "utf16.md").write_bytes("# not UTF-8".encode("utf-16"))
        (root / "exact.txt").write_bytes(b"x" * MAX_FILE_BYTES)
        (root / "large.txt").write_bytes(b"x" * (MAX_FILE_BYTES + 1))

        with foreground(build, env, target=str(root)) as url:
            page = browser.new_page()
            fetched = []
            remote = []

            def observe(request):
                address = urlsplit(request.url)
                if address.scheme in {"http", "https"} and address.netloc != urlsplit(url).netloc:
                    remote.append(request.url)
                if request.url == url + "/api" and request.method == "POST":
                    body = request.post_data_json
                    if body.get("op") == "resource":
                        fetched.append(body["reference"])

            page.on("request", observe)
            try:
                page.goto(url)
                tree = page.get_by_role("navigation", name="ファイルツリー")

                def entry(name):
                    return tree.get_by_role("button", name=name, exact=True)

                frame = page.frame_locator("iframe.document-preview")

                entry("left").click()
                notes = entry("notes.md")
                expect(notes).to_have_count(1)
                notes.first.click()
                expect(frame.get_by_role("heading", name="left", exact=True)).to_be_visible()
                expect(frame.locator("img")).to_have_count(2)
                for image in frame.locator("img").all():
                    expect(image).to_have_attribute("src", "data:image/png;base64," + b64encode(images["left"]).decode())
                assert fetched == ["cover.png"], fetched

                entry("right").click()
                expect(notes).to_have_count(2)
                notes.last.click()
                expect(frame.get_by_role("heading", name="right", exact=True)).to_be_visible()
                expect(frame.get_by_alt_text("right")).to_have_attribute(
                    "src", "data:image/png;base64," + b64encode(images["right"]).decode()
                )
                assert fetched == ["cover.png", "cover.png"], fetched

                entry("images.md").click()
                expect(frame.get_by_role("heading", name="After", exact=True)).to_be_visible()
                expect(frame.get_by_role("heading", name="Before", exact=True)).to_be_visible()
                assert frame.get_by_alt_text("Exact size").evaluate("(img) => img.decode().then(() => img.naturalWidth)") == 1
                for name in ("Oversized", "Missing", "Empty"):
                    expect(frame.get_by_text(name + "（読み込めません）", exact=True)).to_be_visible()
                assert fetched[2:] == ["exact.png", "large.png", "missing.png", "empty.png"], fetched

                entry("utf16.md").click()
                expect(page.locator("#content")).to_contain_text("バイナリまたはUTF-8以外のテキストは表示できません。")
                expect(page.locator("iframe.document-preview")).to_have_count(0)
                expect(page.locator("#content")).not_to_contain_text("not UTF-8")
                entry("large.txt").click()
                expect(page.locator("#content")).to_contain_text("上限 2 MiB")
                expect(page.locator("#content pre")).to_have_count(0)
                entry("exact.txt").click()
                expect(page.locator("#content pre")).to_have_count(1)
                assert page.locator("#content pre").text_content().count("x") == MAX_FILE_BYTES
                check_optional_fence_highlighting(page, entry)
                check_preview_status(page, url, entry)
                check_preview_read_permission_recovery(page, entry, root / "retry.md")
                check_diagram_theme_during_image_read(page, url, entry)
                check_preview_for_resolved_modes(page, entry)
                check_source_copy_after_highlight_timeout(page, url, entry, copy_source)
                check_selected_text_while_highlight_arrives(page, entry, copy_source)
                check_escaped_image_after_code_view(page, entry, fetched, picture, reference, figures)
                assert not remote, remote
            finally:
                page.close()
    check_preview_scroll_after_deletion(browser, build, home, env)
