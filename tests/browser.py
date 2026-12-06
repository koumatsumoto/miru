"""Real Chromium offline/sandbox smoke tests. Requires Python Playwright and Chromium.
Run after npm run build. No browser install/download occurs in this script.
"""
from contextlib import ExitStack
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import threading
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

from browser_foreground import chromium_executable, foreground, save_smoke_failure
from browser_code_location import check_code_location
from browser_code_range import check_code_ranges
from browser_content_search import check_content_search
from browser_dependency_folders import check_dependency_folders
from browser_diff_navigation import check_diff_navigation
from browser_file_modes import check_file_modes
from browser_ignored_folders import check_ignored_folders
from browser_navigation_menus import check_navigation_menus
from browser_preview_resources import check_preview_resources
from browser_settings_navigation import check_settings_during_navigation
from browser_tree_navigation import check_tree_navigation
from browser_viewer_header_controls import check_viewer_header_controls
from browser_viewer_scrollbars import check_viewer_scrollbars
from browser_fixtures import (
    build_workspace, folder_top_button, FLOW_DIAGRAM, FLOW_ALTERNATE, SEQUENCE_DIAGRAM, ER_DIAGRAM, PIE_DIAGRAM,
    STATE_DIAGRAM, TIMELINE_DIAGRAM, CLASS_DIAGRAM,
    UNSUPPORTED_DIAGRAM, MALFORMED_DIAGRAM, LIMIT_DIAGRAM, DIFF_WORKTREE,
    PYTHON_SOURCE, YAML_SOURCE, INCOMPLETE_PYTHON_SOURCE, LANGUAGE_FENCES, MARKDOWN_RETRY_SOURCE,
    CSV_SOURCE, TSV_SOURCE, WIDE_TSV_SOURCE, HTML_SOURCE, SVG_FENCE_SOURCE,
    CSHARP_SOURCE, EXTENDED_FENCES, EXTENDED_SOURCES,
)

ROOT = Path(__file__).resolve().parents[1]
(ROOT / ".cache").mkdir(exist_ok=True)
FAILURE_IMAGE = ROOT / ".cache" / "miru-browser-failure.png"
FAILURE_IMAGE.unlink(missing_ok=True)


def text_contrast_on(surface, text_selector):
    """Read pixels in sRGB, including browser-resolved color-mix selection surfaces."""
    return surface.evaluate("""(surface, selector) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const pixel = canvas.getContext('2d', {willReadFrequently: true});
        function luminance(color) {
          pixel.clearRect(0, 0, 1, 1);
          pixel.fillStyle = color;
          pixel.fillRect(0, 0, 1, 1);
          const rgb = [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        }
        const text = luminance(getComputedStyle(surface.querySelector(selector)).color);
        const background = luminance(getComputedStyle(surface).backgroundColor);
        return (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
    }""", text_selector)


def retry_startup(page):
    page.locator("#folder-name").press("Shift+F10")
    page.get_by_role("menuitem", name="再試行", exact=True).press("Enter")


def check_japanese_markdown_typography(page, choose):
    choose("japanese-typography.md")
    frame = page.frame_locator("iframe.document-preview")
    expect(frame.locator("html")).to_have_attribute("lang", "ja")
    expect(frame.locator("p")).to_have_css("font-family", re.compile(r'^"Noto Sans JP", "Noto Sans CJK JP",'))
    expect(frame.locator("p")).to_have_css("font-size", "15px")
    expect(frame.locator("p")).to_have_css("line-height", "26.25px")
    expect(frame.locator("p")).to_have_css("letter-spacing", "-0.15px")
    expect(frame.locator("p > code")).to_have_css("white-space", "pre-wrap")
    expect(frame.locator("p > code")).to_have_css("letter-spacing", "normal")
    expect(frame.locator("h1")).to_have_css("letter-spacing", "normal")
    for level, size in enumerate((25, 21, 18, 16, 15, 14), start=1):
        expect(frame.locator(f"h{level}")).to_have_css("font-size", f"{size}px")
    assert frame.locator("h1").evaluate("""heading => {
      const range = heading.ownerDocument.createRange();
      range.selectNodeContents(heading);
      return range.getClientRects().length > 1;
    }""")
    highlighted = frame.locator("pre.syntax-highlighted")
    plain = frame.locator("pre:not(.syntax-highlighted)")
    expect(highlighted.locator(".token-keyword")).to_have_text("const")
    comment = highlighted.locator(".token-comment")
    expect(comment).to_have_text("// 続き")
    expect(comment).to_have_css("font-style", "normal")
    expect(highlighted.locator("code")).to_have_css(
        "font-family", re.compile(r'^ui-monospace, .*"Noto Sans JP", "Noto Sans CJK JP",')
    )
    expected = 'const value = "' + "日本語abc" * 50 + '";\n  // 続き\n'
    for block in (highlighted, plain):
        expect(block.locator("code")).to_have_css("font-size", "12.5px")
        expect(block.locator("code")).to_have_css("line-height", "18.75px")
        expect(block.locator("code")).to_have_css("letter-spacing", "normal")
        assert block.evaluate("node => node.scrollWidth > node.clientWidth")
        assert block.text_content() == expected
    assert frame.locator("html").evaluate("node => node.scrollWidth === node.clientWidth")
    assert highlighted.evaluate("node => getComputedStyle(node).backgroundColor") == plain.evaluate(
        "node => getComputedStyle(node).backgroundColor"
    )


def add_explorer_entry(page, row, name, directory=False):
    row.press("Shift+F10")
    page.once("dialog", lambda dialog: dialog.accept(name))
    page.get_by_role("menuitem", name="フォルダを追加" if directory else "ファイルを追加", exact=True).press("Enter")


def check_settings_recovery(browser, url, home):
    probe = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme="light")
    endpoint = url + "/api"
    initial_state = True
    original_read = []
    preference_reads = 0
    diagnostic = "Folder unavailable: " + "nested/path/" * 60 + " Retry from the folder menu."

    def gate(route):
        nonlocal initial_state, preference_reads
        op = (route.request.post_data_json or {}).get("op")
        if op == "state" and initial_state:
            initial_state = False
            route.fulfill(status=500, json={"error": diagnostic})
        elif op == "preferences":
            preference_reads += 1
            if preference_reads == 1:
                # Snapshot the old, real response before the test saves the new theme.
                original_read.append((route, route.fetch()))
                probe.locator("body").evaluate("el => el.dataset.initialPreferenceCaptured = 'true'")
            else:
                route.continue_()
        else:
            route.continue_()

    try:
        probe.route(endpoint, gate)
        probe.goto(url, wait_until="domcontentloaded")
        status = probe.get_by_role("status").filter(has_text=diagnostic)
        expect(status).to_have_text(diagnostic)
        assert status.evaluate("el => el.scrollWidth > el.clientWidth"), "fixture must truncate"
        probe.locator("#settings-toggle").focus()
        probe.keyboard.press("Tab")
        expect(status).to_be_focused()
        expect(status).to_have_css("white-space", "normal")
        wrapped = status.evaluate("""el => {
          const { font, overflowWrap } = getComputedStyle(el);
          return {
            scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
            font, overflowWrap,
          };
        }""")
        assert wrapped["scrollWidth"] <= wrapped["clientWidth"], wrapped
        probe.locator("#folder-name").focus()
        expect(status).to_have_css("white-space", "nowrap")
        status.hover()
        expect(status).to_have_css("white-space", "normal")
        probe.mouse.move(0, 0)
        expect(probe.locator("body")).to_have_attribute("data-initial-preference-captured", "true")
        retry_startup(probe)
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        expect(probe.locator("#folder-name")).to_have_text(home.name)
        toggle = probe.get_by_role("button", name="設定", exact=True)
        toggle.press("Enter")
        expect(probe.locator("#settings-title")).to_be_focused()
        dark = probe.get_by_role("radio", name="ダーク")
        dark.check()
        expect(probe.locator("html")).to_have_attribute("data-theme", "dark")
        assert json.loads((home / ".miru" / "settings.json").read_text())["theme"] == "dark"

        assert preference_reads == 2 and len(original_read) == 1
        old_route, old_response = original_read[0]
        assert old_response.json()["theme"] == "light"
        with probe.expect_response(lambda response: (response.request.post_data_json or {}).get("op") == "preferences") as restored:
            old_route.fulfill(response=old_response)
        assert restored.value.json()["theme"] == "light"
        probe.evaluate("async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }")
        expect(probe.locator("html")).to_have_attribute("data-theme", "dark")
        expect(dark).to_be_checked()
        dark.press("Escape")
        expect(toggle).to_be_focused()
        expect(probe.locator("#settings-panel")).to_be_hidden()

        toggle.press("Enter")
        probe.get_by_role("radio", name="ライト").check()
        expect(probe.locator("html")).to_have_attribute("data-theme", "light")
    finally:
        probe.close()


def check_theme_restore_retry(browser, url, home):
    probe = browser.new_page(color_scheme="light")
    operations = []

    def fail_first_preference(route):
        op = (route.request.post_data_json or {}).get("op")
        operations.append(op)
        if op == "preferences" and operations.count(op) == 1:
            route.fulfill(status=503, json={"error": "theme temporarily unavailable"})
        else:
            route.continue_()

    try:
        probe.route(url + "/api", fail_first_preference)
        probe.goto(url)
        expect(probe.locator("#folder-name")).to_have_text(home.name)
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        expect(probe.locator("html")).to_have_attribute("data-theme", "light")
        expect(probe.locator("#theme-message")).to_have_text("theme temporarily unavailable")
        toggle = probe.get_by_role("button", name="設定", exact=True)
        toggle.press("Enter")
        expect(probe.locator("#settings-title")).to_be_focused()
        expect(probe.get_by_role("radio", name="ダーク")).to_be_checked()
        expect(probe.locator("html")).to_have_attribute("data-theme", "dark")
        expect(probe.locator("#theme-message")).to_be_empty()
        assert operations.count("preferences") == 2
        assert "set-theme" not in operations
    finally:
        probe.close()


def check_python_tokens(code):
    expect(code.locator(".token-keyword").filter(has_text=re.compile("^(def|return)$"))).to_have_text(["def", "return"])
    expect(code.locator(".token-comment").filter(has_text="あいさつ")).to_have_text("# あいさつ")
    expect(code.locator(".token-string").filter(has_text="🐈").first).to_contain_text("🐈")


def check_yaml_tokens(code, *, tokyo_line_prefixes=("name: ",)):
    expect(code.locator(".token-property").filter(has_text=re.compile("^(name|enabled|retries)$"))).to_have_text(["name", "enabled", "retries"])
    expect(code.locator(".token-number").filter(has_text=re.compile("^3$"))).to_have_text("3")
    strings = code.locator(".token-string").filter(has_text="東京")
    expect(strings).to_have_text(['"東京 🐈"'] * len(tokyo_line_prefixes))
    # Only the first mixed sample is a registered Python fence. Equal text in
    # later plain fences must not stand in for that sample or the YAML value.
    assert strings.evaluate_all("""(spans, prefixes) => spans.every((span, i) => {
        const pre = span.closest("pre");
        const before = document.createRange();
        before.selectNodeContents(pre);
        before.setEndBefore(span);
        const start = pre.textContent.indexOf(prefixes[i] + span.textContent);
        return start >= 0 && before.toString().length === start + prefixes[i].length;
    })""", list(tokyo_line_prefixes))
    expect(code.locator(".token-comment").filter(has_text="設定")).to_have_text("# 設定")


def check_extended_highlighting(page, choose, fixture):
    code = page.locator("#content pre.syntax-highlighted")
    for filename, source in EXTENDED_SOURCES.items():
        choose(filename)
        expect(code).to_be_visible()
        assert code.text_content() == source, filename
        expect(code.locator("img, iframe, h2, script, style")).to_have_count(0)
        if filename in ("Ledger.CS", "script.csx"):
            row = page.locator("#tree .tree-entry").filter(has=page.get_by_text(filename, exact=True))
            expect(row.locator(".tree-icon-code")).to_have_count(1)
        if filename == "Ledger.CS":
            expect(code.locator(".token-keyword").filter(has_text=re.compile("^class$"))).to_have_count(1)
            expect(code.locator(".token-string")).to_have_text('"<tag>東京 🐈</tag>"')
            expect(code.locator("tag")).to_have_count(0)
        if filename == "script.csx":
            expect(code.locator(".token-keyword").filter(has_text=re.compile("^return$"))).to_have_count(1)
            expect(code.locator(".token-comment")).to_have_text("// 覚え書き 🐈")
        if filename == r"notes\.env.sample.json":
            expect(code.locator(".token-property")).to_have_text('"example"')
            expect(code.locator(".token-literal")).to_have_text("true")
        if filename == ".env.sample":
            assert page.evaluate("""() => !JSON.stringify([
                {...localStorage}, {...sessionStorage}, location.href
            ]).includes('KEEP_IN_MEMORY')""")
        if filename == "source.htm":
            expect(page.locator("[data-mode=preview]")).to_be_hidden()
            expect(page.locator("#external")).to_be_visible()
        if filename == "table.csv":
            assert code.locator(".token-delimiter").all_text_contents() == [",,", ",", ","]
        if filename == "table.tsv":
            tabs = code.locator(".token-delimiter")
            assert tabs.all_text_contents() == ["\t", "\t", "\t"]
            expect(tabs.first).to_have_css("border-bottom-style", "solid")
            assert tabs.first.evaluate("tab => tab.getBoundingClientRect().width > 0")

    choose("source.svg")
    expect(page.locator("[data-mode=preview]")).to_be_hidden()
    expect(code.locator(".token-tag").first).to_be_visible()
    assert code.text_content() == fixture.svg_source
    expect(page.locator("#content img, #content iframe, #content svg, #content script")).to_have_count(0)
    expect(page.locator("#external")).to_be_hidden()

    choose("extended-fences.md")
    page.locator("[data-mode=preview]").click()
    frame = page.frame_locator("iframe.document-preview")
    blocks = frame.locator("pre.syntax-highlighted")
    expect(blocks).to_have_count(5)
    assert blocks.all_text_contents() == [CSV_SOURCE, TSV_SOURCE, HTML_SOURCE, SVG_FENCE_SOURCE, CSHARP_SOURCE]
    assert blocks.first.locator(".token-delimiter").all_text_contents() == [",,", ",", ","]
    assert blocks.nth(1).locator(".token-delimiter").all_text_contents() == ["\t", "\t", "\t"]
    expect(blocks.nth(1).locator(".token-delimiter").first).to_have_css("border-bottom-style", "solid")
    expect(blocks.nth(4).locator(".token-keyword").filter(has_text=re.compile("^class$"))).to_have_count(1)
    expect(blocks.nth(4).locator("tag")).to_have_count(0)
    for index in (2, 3):
        expect(blocks.nth(index).locator(".token-tag").first).to_be_visible()
    expect(frame.locator("img, svg, h2, script")).to_have_count(0)
    expect(frame.locator("body")).to_contain_text("SVG の原文（読み込めません）")

    page.locator("[data-mode=code]").click()
    expect(code).to_be_visible()
    assert code.text_content() == EXTENDED_FENCES
    expect(code.locator(".token-keyword").filter(has_text=re.compile("^class$"))).to_have_count(1)
    assert code.locator(".token-delimiter").all_text_contents() == [",,", ",", ",", "\t", "\t", "\t"]
    expect(code.locator(".token-tag").first).to_be_visible()
    expect(code.locator("h2, img, svg, script")).to_have_count(0)

    choose("wide-table.tsv")
    plain = page.locator("#content pre.code")
    expect(plain).to_be_visible()
    assert plain.text_content() == WIDE_TSV_SOURCE
    expect(plain.locator("span")).to_have_count(0)


def check_markdown_worker_recovery(page, choose):
    choose("preview-recovery.md")
    frame = page.frame_locator("iframe.document-preview")
    heading = frame.get_by_role("heading", name="作業途中 資料 v2", level=1, exact=True)
    subheading = frame.get_by_role("heading", name="再開 🐈", level=2, exact=True)
    expect(heading).to_be_visible()
    expect(subheading).to_be_visible()
    preview = page.locator("[data-mode=preview]")
    code = page.locator("[data-mode=code]")
    pane = page.locator("#content")
    raw = pane.locator("pre.code")
    code.press("Enter")
    expect(raw).to_be_visible()
    expected = re.sub(r"\r(?!\n)", "\n", MARKDOWN_RETRY_SOURCE)
    assert raw.evaluate("node => node.textContent") == expected

    page.evaluate("""() => {
        const original = Worker.prototype.postMessage;
        const restore = () => { Worker.prototype.postMessage = original; };
        window.restorePreviewWorker = restore;
        Worker.prototype.postMessage = function(message, ...args) {
            if (message.op !== 'parse') return original.call(this, message, ...args);
            restore();
            queueMicrotask(() => this.dispatchEvent(new ErrorEvent('error', {
                message: 'preview worker stopped', cancelable: true,
            })));
        };
    }""")
    try:
        preview.press("Enter")
        expect(pane.locator(".message")).to_have_text(
            "Markdown のプレビューを表示できません。原文を表示します。"
        )
        expect(preview).to_be_focused()
        expect(preview).to_have_attribute("aria-pressed", "true")
        assert raw.evaluate("node => node.textContent") == expected

        code.press("Enter")
        expect(code).to_be_focused()
        expect(raw).to_be_visible()
        assert raw.evaluate("node => node.textContent") == expected
        preview.press("Space")
        expect(heading).to_be_visible()
        expect(subheading).to_be_visible()
        expect(preview).to_be_focused()
        expect(pane.locator(".message")).to_have_count(0)
    finally:
        page.evaluate("window.restorePreviewWorker(); delete window.restorePreviewWorker")


def check_pending_highlight(page, choose):
    # Keep a real highlight request pending until the normal file switch cancels it.
    page.evaluate("""() => {
        const {postMessage, terminate} = Worker.prototype;
        const held = window.heldHighlight = {worker: null};
        Worker.prototype.postMessage = function(message, ...args) {
            if (message.op === 'highlight' && message.blocks[0]?.hint.filename === 'table.tsv' && !held.worker) {
                held.worker = this;
                document.documentElement.dataset.heldHighlight = 'pending';
                return;
            }
            return postMessage.call(this, message, ...args);
        };
        Worker.prototype.terminate = function() {
            if (this === held.worker) document.documentElement.dataset.heldHighlight = 'terminated';
            return terminate.call(this);
        };
        held.restore = () => {
            delete document.documentElement.dataset.heldHighlight;
            Object.assign(Worker.prototype, {postMessage, terminate});
        };
    }""")
    try:
        choose("table.tsv")
        expect(page.locator("html")).to_have_attribute("data-held-highlight", "pending")
        expect(page.locator("#content pre.code")).to_have_text(TSV_SOURCE)
        expect(page.locator("#content")).not_to_have_attribute("aria-busy", "true")
        choose("table.csv")
        new_code = page.locator("#content pre.syntax-highlighted")
        expect(new_code.locator(".token-delimiter").first).to_be_visible()
        assert new_code.text_content() == CSV_SOURCE
        expect(page.locator("html")).to_have_attribute("data-held-highlight", "terminated")
    finally:
        page.evaluate("window.heldHighlight.restore(); delete window.heldHighlight")


def check_mermaid_previews(page, choose, settings_action, url, requested_paths):
    def read_png(figure):
        image = figure.locator("img")
        expect(image).to_have_attribute("src", re.compile("^data:image/png;base64,iVBORw0KGgo"))
        assert image.evaluate("""async image => {
          await image.decode();
          if (image.naturalWidth < 32 || image.naturalHeight < 32) return false;
          const sample = image.ownerDocument.createElement('canvas');
          sample.width = sample.height = 64;
          const context = sample.getContext('2d', {willReadFrequently: true});
          context.drawImage(image, 0, 0, 64, 64);
          const pixels = context.getImageData(0, 0, 64, 64).data;
          const colors = new Set();
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3]) colors.add(pixels.slice(i, i + 3).join(','));
            if (colors.size > 1) return true;
          }
          return false;
        }"""), "A diagram must contain visible pixels, not just a blank PNG"
        return image.get_attribute("src")

    choose("cr-diagrams.md")
    cr_diagrams = page.frame_locator("iframe.document-preview")
    expect(cr_diagrams.locator(".mermaid-figure")).to_have_count(1)
    expect(cr_diagrams.locator(".mermaid-error")).to_contain_text("200行")
    assert cr_diagrams.locator(".mermaid-figure pre").text_content() == "flowchart LR\r  A --> B\r"
    read_png(cr_diagrams.locator(".mermaid-figure"))

    diagram_api_operations = []

    def record_diagram_resource(request):
        if request.url == url + "/api" and request.method == "POST":
            op = (request.post_data_json or {}).get("op")
            if op is not None:
                diagram_api_operations.append(op)

    page.on("request", record_diagram_resource)
    choose("diagrams.md")
    diagrams = page.frame_locator("iframe.document-preview")
    figures = diagrams.locator(".mermaid-figure")
    expect(figures).to_have_count(8)
    expect(diagrams.locator(".mermaid-error")).to_have_count(0)
    expect(diagrams.get_by_role("heading", name="図の後に読むメモ")).to_be_visible()
    expect(diagrams.locator("script, svg, canvas, iframe")).to_have_count(0)

    for index, source in enumerate((FLOW_DIAGRAM, SEQUENCE_DIAGRAM, FLOW_ALTERNATE, ER_DIAGRAM, PIE_DIAGRAM, STATE_DIAGRAM, TIMELINE_DIAGRAM, CLASS_DIAGRAM)):
        assert figures.nth(index).locator("pre").text_content() == source
    expect(figures.nth(3).locator("img")).to_have_attribute("alt", re.compile("^ER図"))
    expect(figures.nth(4).locator("img")).to_have_attribute("alt", re.compile("^円グラフ"))
    expect(figures.nth(5).locator("img")).to_have_attribute("alt", re.compile("^状態図"))
    expect(figures.nth(6).locator("img")).to_have_attribute("alt", re.compile("^タイムライン"))
    expect(figures.nth(7).locator("img")).to_have_attribute("alt", re.compile("^クラス図"))
    # Use real sequential navigation from the skip link rather than focusing the
    # summary implicitly through Locator.press(). The iframe has no scripts.
    summary = figures.first.locator("summary")
    skip = page.get_by_role("link", name="ファイルの内容へ移動", exact=True)
    content = page.get_by_role("region", name="ファイルの内容", exact=True)
    skip.focus()
    page.keyboard.press("Enter")
    expect(content).to_be_focused()
    page.keyboard.press("Tab")
    expect(summary).to_be_focused()
    expect(summary).to_have_text("Mermaidソース")
    expect(figures.first.locator("details[open]")).to_have_count(0)
    page.keyboard.press("Enter")
    expect(figures.first.locator("details[open] pre")).to_be_visible()
    expect(summary).to_be_focused()
    page.keyboard.press("Space")
    expect(figures.first.locator("details[open]")).to_have_count(0)
    expect(summary).to_be_focused()
    page.keyboard.press("Tab")
    expect(figures.nth(1).locator("summary")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(summary).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(content).to_be_focused()
    light = [read_png(figure) for figure in figures.all()]
    assert light[0] != light[2], "Changing just one Japanese node label must change the drawing"
    page.screenshot(path=str(ROOT / ".cache" / "miru-mermaid-light.png"))
    settings_action("#theme")
    expect(diagrams.locator("html")).to_have_attribute("data-theme", "dark")
    expect(figures).to_have_count(8)
    dark = [read_png(figure) for figure in figures.all()]
    assert all(before != after for before, after in zip(light, dark))
    page.screenshot(path=str(ROOT / ".cache" / "miru-mermaid-dark.png"))
    settings_action("#theme")
    expect(diagrams.locator("html")).to_have_attribute("data-theme", "light")
    expect(figures).to_have_count(8)
    assert [read_png(figure) for figure in figures.all()] == light

    choose("diagrams-rejected.md")
    rejected = page.frame_locator("iframe.document-preview")
    errors = rejected.locator(".mermaid-error")
    expect(errors).to_have_count(3)
    for index in (0, 1):
        expect(errors.nth(index)).to_contain_text(re.compile("対応|構文"))
    expect(errors.last).to_contain_text("大きすぎます")
    originals = rejected.locator("pre").all_text_contents()
    assert UNSUPPORTED_DIAGRAM in originals and MALFORMED_DIAGRAM in originals
    expect(rejected.locator(".mermaid-figure")).to_have_count(1)
    read_png(rejected.locator(".mermaid-figure"))
    page.remove_listener("request", record_diagram_resource)
    assert "read" in diagram_api_operations, "Diagram test must observe the file read"
    assert not set(diagram_api_operations) & {"resource", "external"}, "Mermaid must not request resources"

    choose("diagram-limit.md")
    limit = page.frame_locator("iframe.document-preview")
    expect(limit.locator(".mermaid-figure")).to_have_count(8)
    expect(limit.locator(".mermaid-error")).to_contain_text("8個まで")
    assert limit.locator("pre").last.text_content() == LIMIT_DIAGRAM

    # Keep the real local raster request pending until the selection changes.
    # Observe the browser cancelling the intercepted request before our handler yields it.
    held_images = []

    def is_local_image(request):
        body = request.post_data_json or {}
        return (
            request.url == url + "/api"
            and body.get("op") == "resource"
            and body.get("reference") == "pixel.png"
        )

    def delay_image(route):
        if is_local_image(route.request):
            held_images.append(route)
        else:
            route.continue_()

    page.route(url + "/api", delay_image)
    try:
        choose("one-diagram.md")
        expect(page.locator("#content .loading-skeleton")).to_be_visible()
        assert len(held_images) == 1
        with page.expect_event("requestfailed", predicate=is_local_image) as cancelled:
            choose("test.txt")
        assert cancelled.value == held_images[0].request
        assert re.search(r"abort|cancel", cancelled.value.failure or "", re.IGNORECASE)
        expect(page.locator("#file-name")).to_have_text("test.txt")
        expect(page.locator("#content")).to_contain_text("unstaged")
        expect(page.locator("#content iframe")).to_have_count(0)
    finally:
        page.unroute(url + "/api", delay_image)
        for route in held_images:
            # Yield our interception; do not continue a request the browser already aborted.
            route.fallback()
    choose("one-diagram.md")
    recovered = page.frame_locator("iframe.document-preview")
    read_png(recovered.locator(".mermaid-figure"))
    expect(recovered.get_by_alt_text("確認用の画像")).to_have_attribute(
        "src", re.compile("^data:image/png;base64,"),
    )

    # The same changed Markdown remains a source diff in both Git comparisons.
    choose("diagram-diff.md")
    changed = page.frame_locator("iframe.document-preview")
    expect(changed.locator(".mermaid-figure")).to_have_count(1)
    assert changed.locator(".mermaid-figure pre").text_content() == DIFF_WORKTREE
    page.locator("[data-mode=diff]").click()
    page.locator("#stage").select_option("staged")
    sides = page.locator(".diff-side")
    expect(sides.first.locator(".removed")).to_contain_text("未着手")
    expect(sides.last.locator(".added")).to_contain_text("確認中")
    page.locator("#stage").select_option("unstaged")
    expect(sides.first.locator(".removed")).to_contain_text("確認中")
    expect(sides.last.locator(".added")).to_contain_text("確認済")
    expect(page.locator("iframe")).to_have_count(0)
    assert "/renderer/mermaid" not in requested_paths


def check_long_file_heading(browser, build, home, env):
    with tempfile.TemporaryDirectory(dir=home) as temporary:
        root = Path(temporary)
        long_name = "W" * 237 + "日本語.html"
        folders = ["shared-platform-service-" * 9, "週次予実検討資料" * 10, "短い"]
        for folder in folders:
            (root / folder).mkdir()
            (root / folder / "notes.txt").write_text("source")
        for name in (long_name, "short.html"):
            (root / name).write_text("<p>readable source</p>", encoding="utf-8")
        with foreground(build, env, root, long_name) as origin:
            page = browser.new_page(viewport={"width": 900, "height": 650})
            try:
                page.goto(origin)
                tree = page.get_by_role("navigation", name="ファイルツリー")
                heading, content = page.locator("#file-name"), page.locator("#content")
                page.get_by_role("separator", name="サイドナビの幅").press("End")
                source = content.locator("pre.code")
                expect(source).to_have_text("<p>readable source</p>")
                assert content.evaluate("el => el.clientHeight") > 100
                expect(heading).to_have_text(long_name)
                expect(heading).to_have_attribute("title", str(root / long_name))
                expect(heading).to_have_css("text-overflow", "ellipsis")
                assert heading.evaluate("el => el.scrollWidth > el.clientWidth")
                assert long_name in heading.aria_snapshot()

                first_row = tree.locator(".tree-entry").first
                folder_heading = page.locator("#folder-name")
                file_bar = page.locator("#file-bar")

                def check_aligned_headings(bar, title):
                    bar_bounds = bar.bounding_box()
                    row_bounds = first_row.bounding_box()
                    assert abs(bar_bounds["y"] + bar_bounds["height"] - row_bounds["y"]) < 1, (bar_bounds, row_bounds)
                    left, right = folder_heading.bounding_box(), title.bounding_box()
                    assert abs(left["y"] + left["height"] / 2 - right["y"] - right["height"] / 2) < 1

                check_aligned_headings(file_bar, heading)
                for control in ("コード", "既定のアプリで開く"):
                    button = page.get_by_role("button", name=control, exact=True)
                    expect(button).to_be_in_viewport()
                    button.focus()
                    expect(button).to_be_focused()
                settings = page.get_by_role("button", name="設定", exact=True)
                settings.press("Enter")
                settings_heading = page.get_by_role("heading", name="設定")
                expect(settings_heading).to_be_focused()
                check_aligned_headings(page.locator("#settings-panel .viewer-bar"), settings_heading)
                page.keyboard.press("Escape")
                expect(settings).to_be_focused()
                page.set_viewport_size({"width": 1280, "height": 800})
                tree.get_by_text("short.html", exact=True).click()
                expect(heading).to_have_attribute("title", str(root / "short.html"))
                assert heading.evaluate("""el => {
                    const text = document.createRange();
                    text.selectNodeContents(el);
                    return el.scrollWidth <= el.clientWidth &&
                        Math.abs(el.clientWidth - text.getBoundingClientRect().width) < 2;
                }""")
                expect(source).to_be_in_viewport()
                check_aligned_headings(file_bar, heading)

                page.set_viewport_size({"width": 680, "height": 650})
                check_aligned_headings(file_bar, heading)

                page.set_viewport_size({"width": 500, "height": 650})
                modes = page.locator("#file-modes").bounding_box()
                external = page.locator("#external").bounding_box()
                assert external["y"] >= modes["y"] + modes["height"]
                expect(page.locator("#external")).to_be_in_viewport()
                expect(source).to_be_in_viewport()

                page.set_viewport_size({"width": 900, "height": 650})
                page.get_by_role("separator", name="サイドナビの幅").press("Home")
                folder_heading = page.locator("#folder-name")
                for name in folders:
                    row = tree.get_by_role("button", name=name, exact=True)
                    row.hover()
                    expect(row.locator("[title], svg title")).to_have_count(0)
                    assert row.get_attribute("title") is None
                    folder_top_button(row).click()
                    expect(folder_heading).to_have_text(name)
                    expect(folder_heading).to_have_attribute("title", str(root / name))
                    assert name in folder_heading.aria_snapshot()
                    expect(folder_heading).to_have_accessible_description(str(root / name))
                    clipped = folder_heading.evaluate("el => el.scrollWidth > el.clientWidth")
                    assert clipped == (name != "短い")
                    expect(folder_heading).to_have_css("white-space", "nowrap")
                    expect(folder_heading).to_have_css("text-overflow", "ellipsis")
                    expect(tree.get_by_text("notes.txt", exact=True)).to_be_in_viewport()
                    tree.get_by_text("notes.txt", exact=True).click()
                    expect(heading).to_have_text("notes.txt")
                    expect(heading).to_have_attribute("title", str(root / name / "notes.txt"))
                    folder_heading.press("Shift+F10")
                    expect(page.get_by_role("menu", name="フォルダの操作")).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(folder_heading).to_be_focused()
                    page.get_by_role("button", name="親を一段表示", exact=True).click()
                    expect(folder_heading).to_have_text(root.name)
            finally:
                page.close()


def check_filtered_empty_tree(browser, url, home, git_env):
    with tempfile.TemporaryDirectory(dir=home) as metadata, tempfile.TemporaryDirectory(dir=home) as empty:
        (Path(metadata) / ".git").mkdir()
        page = browser.new_page()
        try:
            page.goto(url)

            def open_root(path):
                name = Path(path).name
                row = page.get_by_role("button", name=name, exact=True)
                row.hover()
                folder_top_button(row).click()
                expect(page.locator("#folder-name")).to_have_text(name)

            open_root(metadata)
            listing = page.locator("#tree")
            expect(listing.locator(".tree-empty")).to_have_text("表示する項目はありません")
            page.get_by_role("button", name="絞り込み", exact=True).click()
            page.get_by_role("checkbox", name=".git を除外", exact=True).uncheck()
            expect(listing.get_by_role("button", name=".git", exact=True)).to_be_visible()
            expect(listing.locator(".tree-empty")).to_have_count(0)
            page.locator("#tree-query").press("Escape")
            page.locator("#parent").click()
            open_root(empty)
            expect(listing.locator(".tree-empty")).to_have_text("空のフォルダ")

            root = Path(empty)
            subprocess.run(["git", "init", "-q", str(root)], env=git_env, check=True)
            page.reload(wait_until="domcontentloaded")
            page.get_by_role("button", name="絞り込み", exact=True).click()
            changed = page.locator("#changed-only")
            changed.check()
            expect(listing.locator(".tree-empty")).to_have_text("変更ファイルはありません")
            page.locator("#tree-query").press("Escape")

            if os.name == "posix" and os.geteuid() != 0:
                folder = root / "unreadable-directory"
                folder.mkdir()
                (folder / "untracked-note.md").write_text("A real change.\n", encoding="utf-8")
                folder.chmod(0)
                try:
                    page.reload(wait_until="domcontentloaded")
                    expect(listing.locator(".tree-empty")).to_have_text("確認できた範囲に変更ファイルはありません")
                    expect(page.locator("#status")).to_contain_text("一部確認できませんでした")
                finally:
                    folder.chmod(0o700)
                page.reload(wait_until="domcontentloaded")
                expect(listing.get_by_role("button", name=f"{folder.name} · Gitの変更あり", exact=True)).to_be_visible()

            # When Git is unavailable, the requested filter yields to the ordinary listing.
            (root / "ordinary-note.md").write_text("Still readable.\n", encoding="utf-8")
            (root / ".git").rename(Path(metadata) / "saved-git")
            page.reload(wait_until="domcontentloaded")
            expect(changed).to_be_disabled()
            expect(listing.get_by_role("button", name="ordinary-note.md", exact=True)).to_be_visible()
            expect(listing.locator(".tree-empty")).to_have_count(0)
        finally:
            page.close()


def check_tree_indent_guides(browser, url, home):
    with tempfile.TemporaryDirectory(prefix="indent-guides-", dir=home) as directory:
        root = Path(directory)
        names = [f"level-{depth:02d}" for depth in range(11)]
        deepest = root.joinpath(*names)
        deepest.mkdir(parents=True)
        (deepest / "deep-file.txt").touch()
        page = browser.new_page(viewport={"width": 650, "height": 800})
        try:
            page.goto(url)
            tree = page.locator("#tree")
            root_row = tree.get_by_role("button", name=root.name, exact=True)
            root_row.press("Shift+F10")
            page.get_by_role("menuitem", name="フォルダ内を全て展開").press("Enter")
            leaf = tree.get_by_role("button", name="deep-file.txt", exact=True)
            expect(leaf).to_be_visible()
            leaf.focus()
            branches = tree.locator(".tree-children:visible")
            expect(branches).to_have_count(len(names) + 1)
            for mode in ("none", "active"):
                page.emulate_media(forced_colors=mode)
                root_row.hover()
                guides = branches.evaluate_all("""branches => branches.map(branch => {
                  const style = getComputedStyle(branch, '::before');
                  const chevron = branch.previousElementSibling.querySelector('.tree-chevron')
                    .getBoundingClientRect();
                  const bounds = branch.getBoundingClientRect();
                  return {
                    x: bounds.x + parseFloat(style.insetInlineStart),
                    center: chevron.x + chevron.width / 2,
                    width: parseFloat(style.width),
                    color: style.backgroundColor,
                    overlay: style.zIndex === '1' && style.pointerEvents === 'none',
                  };
                })""")
                assert guides[1]["x"] - guides[0]["x"] == 8
                assert all(abs(line["x"] - line["center"]) < 0.1 for line in guides)
                assert all(line["width"] == 1 and line["overlay"] for line in guides[:2])
                assert all(line["color"] != "rgba(0, 0, 0, 0)" for line in guides)
                assert guides[-1]["x"] == guides[-2]["x"] and guides[-1]["width"] == 0
                page.locator("#folder-name").hover()
                expect(leaf).to_be_focused()
                assert branches.evaluate_all("""branches => branches.every(
                  branch => getComputedStyle(branch, '::before').content === 'none'
                )""")

            indent = leaf.evaluate("""row => {
              const style = getComputedStyle(row);
              return parseFloat(style.paddingInlineStart) - parseFloat(style.getPropertyValue('--tree-pad'));
            }""")
            assert abs(indent - tree.bounding_box()["width"] * 0.38) < 0.1
            assert tree.evaluate("tree => tree.scrollWidth <= tree.clientWidth")
        finally:
            page.close()


def check_expand_all_row_budget(browser, url, home):
    with tempfile.TemporaryDirectory(prefix="expand-budget-", dir=home) as folder:
        root = Path(folder)
        later = root / "open-manually"
        later.mkdir()
        (later / "only-after-click.txt").touch()
        # Exactly 4,000 rows in the first listing, including the unlisted child.
        for i in range(3999):
            (root / f"row-{i:04d}.txt").touch()
        page = browser.new_page()
        try:
            page.goto(url)
            tree = page.locator("#tree")
            initial = tree.get_by_role("button", name=root.name, exact=True)
            initial.press("Shift+F10")
            lists = []

            def record(request):
                if request.url == url + "/api":
                    body = request.post_data_json or {}
                    if body.get("op") in ("list", "list-batch"):
                        lists.extend(body["ids"] if "ids" in body else [body["id"]])

            page.on("request", record)
            page.get_by_role("menuitem", name="フォルダ内を全て展開").press("Enter")
            expect(page.locator("#status")).to_contain_text("表示の上限に達しました。")
            child = tree.get_by_role("button", name=later.name, exact=True)
            expect(child).to_have_attribute("aria-expanded", "false")
            child_id = child.get_attribute("aria-controls").removeprefix("children-")
            assert child_id not in lists
            child.press("Enter")
            expect(tree.get_by_role("button", name="only-after-click.txt", exact=True)).to_be_visible()
            assert lists.count(child_id) == 1
            explorer = page.locator("#explorer")
            expect(explorer).to_have_css("scrollbar-width", "none")
            explorer.hover()
            scroll_top = explorer.evaluate("el => el.scrollTop")
            page.mouse.wheel(0, 240)
            page.wait_for_function("top => document.querySelector('#explorer').scrollTop > top", arg=scroll_top)
        finally:
            page.close()


def check_explorer_file_actions(browser, url, home):
    with tempfile.TemporaryDirectory(dir=home) as directory:
        root = Path(directory)
        nested = root / "nested"
        nested.mkdir()
        original = root / "新しいノート.txt"
        original.write_text("still selected", encoding="utf-8")
        page = browser.new_page()
        operations = []
        page.on("request", lambda request: operations.append((request.post_data_json or {}).get("op"))
                if request.url == url + "/api" else None)
        try:
            page.goto(url)
            page.get_by_role("button", name=root.name, exact=True).hover()
            folder_top_button(page.get_by_role("button", name=root.name, exact=True)).click()
            heading = page.locator("#folder-name")
            tree = page.locator("#tree")
            original_row = tree.get_by_role("button", name=original.name, exact=True)
            original_row.click()
            expect(page.locator("#content")).to_contain_text("still selected")
            nested_row = tree.get_by_role("button", name=nested.name, exact=True)
            expect(nested_row).to_have_attribute("aria-expanded", "false")

            heading.press("Shift+F10")
            menu = page.get_by_role("menu", name="フォルダの操作")
            expect(menu.get_by_role("menuitem")).to_have_text([
                "パスをコピー", "フォルダ内を全て展開", "ファイルマネージャーで開く",
                "ファイルを追加", "フォルダを追加",
            ])
            page.keyboard.press("Escape")
            add_explorer_entry(page, heading, "root-note.txt")
            root_note = root / "root-note.txt"
            root_note_row = tree.get_by_role("button", name=root_note.name, exact=True)
            expect(root_note_row).to_be_visible()
            assert root_note.read_bytes() == b""

            nested_row.press("Shift+F10")
            expect(menu.get_by_role("menuitem")).to_have_text([
                "パスをコピー", "フォルダ内を全て展開", "ファイルマネージャーで開く",
                "ファイルを追加", "フォルダを追加", "フォルダを削除",
            ])
            page.keyboard.press("Escape")
            add_explorer_entry(page, nested_row, "新しいフォルダ", directory=True)
            expect(nested_row).to_have_attribute("aria-expanded", "true")
            created_folder = nested / "新しいフォルダ"
            folder_row = tree.get_by_role("button", name=created_folder.name, exact=True)
            expect(folder_row).to_be_visible()
            assert list(created_folder.iterdir()) == []
            added_file = created_folder / original.name
            add_explorer_entry(page, folder_row, added_file.name)
            added_row = tree.locator(".tree-children .tree-file").and_(
                tree.get_by_role("button", name=added_file.name, exact=True)
            )
            expect(tree.get_by_role("button", name=original.name, exact=True)).to_have_count(2)
            expect(added_row).to_be_visible()
            assert added_file.read_bytes() == b""

            def remove(row, label, path, accept, recursive=False, pointer=False):
                seen = []

                def answer(dialog):
                    seen.append((dialog.type, dialog.message))
                    dialog.accept() if accept else dialog.dismiss()

                if pointer:
                    row.click(button="right")
                else:
                    row.press("Shift+F10")
                page.once("dialog", answer)
                choice = page.get_by_role("menuitem", name=label, exact=True)
                choice.click() if pointer else choice.press("Enter")
                assert len(seen) == 1 and seen[0][0] == "confirm"
                assert f"「{path.relative_to(root)}」" in seen[0][1] and "元に戻せません" in seen[0][1]
                if recursive:
                    assert "中身" in seen[0][1]

            root_note_row.press("Shift+F10")
            expect(page.get_by_role("menu", name="ファイルの操作").get_by_role("menuitem")).to_have_text([
                "パスをコピー", "ファイルマネージャーで開く", "ファイルを編集", "ファイルを削除",
            ])
            page.keyboard.press("Escape")
            before = operations.count("delete-entry")
            remove(added_row, "ファイルを削除", added_file, False, pointer=True)
            expect(added_row).to_be_focused()
            assert added_file.is_file() and original.read_text(encoding="utf-8") == "still selected"
            remove(root_note_row, "ファイルを削除", root_note, False)
            assert operations.count("delete-entry") == before and root_note.exists()
            remove(root_note_row, "ファイルを削除", root_note, True)
            expect(root_note_row).to_have_count(0)
            assert not root_note.exists()
            remove(folder_row, "フォルダを削除", created_folder, True, recursive=True)
            expect(folder_row).to_have_count(0)
            assert not created_folder.exists() and nested.is_dir()
            expect(original_row).to_have_attribute("aria-current", "true")
            expect(page.locator("#content")).to_contain_text("still selected")
        finally:
            page.close()


def check_folder_retry_notice(browser, url, home):
    with tempfile.TemporaryDirectory(dir=home) as directory:
        root = Path(directory)
        for name in ("first", "other", "healthy", "pending", "moved"):
            (root / name).mkdir()
            (root / name / f"{name}.txt").write_text(name, encoding="utf-8")
        page = browser.new_page()
        try:
            page.goto(url)
            page.get_by_role("button", name=root.name, exact=True).hover()
            folder_top_button(page.get_by_role("button", name=root.name, exact=True)).click()
            tree = page.locator("#tree")
            status = page.locator("#status")
            first = tree.get_by_role("button", name="first", exact=True)
            other = tree.get_by_role("button", name="other", exact=True)
            expect(first).to_be_visible()
            error = "この項目を読み込めません。"
            decisions = []
            held = []

            def control(route):
                if (route.request.post_data_json or {}).get("op") != "list" or not decisions:
                    return route.continue_()
                if decisions.pop(0) == "hold":
                    held.append(route)
                else:
                    route.fulfill(status=422, json={"error": error})

            page.route(url + "/api", control)

            def deny(row):
                decisions.append("deny")
                with page.expect_response(lambda r: r.url == url + "/api" and r.status == 422):
                    row.press("Enter")
                expect(row).to_have_attribute("aria-expanded", "false")
                expect(status).to_have_text(error)

            deny(first)
            deny(first)
            tree.get_by_role("button", name="healthy", exact=True).press("Enter")
            expect(tree.get_by_role("button", name="healthy.txt", exact=True)).to_be_visible()
            expect(status).to_have_text(error)
            # A delayed successful retry must not clear a newer, even identical sibling error.
            decisions.append("hold")
            with page.expect_request(lambda q: q.url == url + "/api" and q.post_data_json.get("op") == "list"):
                first.press("Enter")
            deny(other)
            assert len(held) == 1
            held.pop().continue_()
            expect(tree.get_by_role("button", name="first.txt", exact=True)).to_be_visible()
            expect(status).to_have_text(error)
            # A slow failure from a folder moved outside Miru must not replace the
            # newer sibling's diagnostic, or prevent its successful retry clearing it.
            decisions.append("hold")
            moved = tree.get_by_role("button", name="moved", exact=True)
            with page.expect_request(lambda q: q.url == url + "/api" and q.post_data_json.get("op") == "list"):
                moved.press("Enter")
            deny(other)
            (root / "moved").rename(root / "renamed")
            stale = held.pop()
            with page.expect_response(lambda response: response.request == stale.request) as failure:
                stale.continue_()
            assert failure.value.status == 400
            assert failure.value.json()["error"] != error
            expect(status).to_have_text(error)

            other.press("Enter")
            expect(tree.get_by_role("button", name="other.txt", exact=True)).to_be_visible()
            expect(status).to_be_empty()

            # Sibling operations above leave a live list alone; replacing the tree cancels it.
            decisions.append("hold")
            with page.expect_request(lambda q: q.url == url + "/api" and q.post_data_json.get("op") == "list"):
                tree.get_by_role("button", name="pending", exact=True).press("Enter")
            request = held[0].request
            healthy_top = folder_top_button(tree.get_by_role("button", name="healthy", exact=True))
            with page.expect_event("requestfailed", predicate=lambda q: q == request):
                healthy_top.press("Enter")
            assert re.search(r"abort|cancel", request.failure or "", re.IGNORECASE)
            expect(tree.get_by_role("button", name="healthy.txt", exact=True)).to_be_visible()
            expect(tree.get_by_role("button", name="pending.txt", exact=True)).to_have_count(0)
        finally:
            for route in held:
                route.fallback()
            page.close()


def check_directory_display_order(browser, build, home, git_env):
    with tempfile.TemporaryDirectory(dir=home) as temporary:
        folder = Path(temporary).resolve()
        files = ["a.txt", "ä.txt", "z.txt"]
        (folder / "zzz-folder").mkdir()
        server_order = ["zzz-folder", *files]
        browser_order = ["zzz-folder", "a.txt", "z.txt", "ä.txt"]
        for name in files:
            (folder / name).write_text(name, encoding="utf-8")
        for args in (["init", "--quiet"], ["add", "--", *files]):
            subprocess.run(["git", "-C", str(folder), *args], env=git_env, check=True)

        # Force a different collation in the real server and browser without
        # replaying, intercepting or reordering the browser's API responses.
        with foreground(build, {**git_env, "LC_ALL": "C"}, target=str(folder)) as origin:
            page = browser.new_page(locale="sv-SE")
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))

            def is_current_listing(response):
                if response.url != origin + "/api":
                    return False
                body = response.request.post_data_json or {}
                return body.get("op") == "list" and (body.get("context") or {}).get("root") == str(folder)

            def expect_listing(response, order):
                assert response.ok, response.status
                assert [entry["name"] for entry in response.json()["entries"]] == order

            try:
                with page.expect_response(is_current_listing) as listing:
                    page.goto(origin)
                expect_listing(listing.value, server_order)
                labels = page.locator("#tree .tree-label")
                expect(labels).to_have_text(browser_order)
                (folder / "ä.txt").unlink()
                with page.expect_response(is_current_listing) as listing:
                    page.reload(wait_until="domcontentloaded")
                expect_listing(listing.value, ["zzz-folder", "a.txt", "z.txt"])
                deleted = page.locator("#tree .tree-entry.deleted .tree-label")
                expect(deleted).to_have_text("ä.txt")
                expect(labels).to_have_text(browser_order)
                deleted_row = page.get_by_role("button", name="ä.txt · 削除済み · Gitの変更あり", exact=True)
                assert deleted_row.get_attribute("title") is None
                deleted.click()
                heading = page.locator("#file-name")
                expect(heading).to_have_text("ä.txt")
                expect(heading).to_have_attribute("title", str(folder / "ä.txt"))
                expect(page.locator("[data-mode=diff]")).to_have_attribute("aria-pressed", "true")
                page.reload(wait_until="domcontentloaded")
                expect(heading).to_have_text("ä.txt")
                expect(heading).to_have_attribute("title", str(folder / "ä.txt"))
                expect(labels).to_have_text(browser_order)
                expect(page.locator(".diff-side .removed")).to_contain_text("ä.txt")
                assert not errors, errors
            finally:
                page.close()


def check_filesystem_first_tree(browser, url, folder):
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, color_scheme="light")
    probe = context.new_page()
    endpoint = url + "/api"
    held_git = []
    held_filter = []
    held_navigation = []
    requests = []
    pause_git = False
    pause_filter = None
    pause_navigation = False
    fail_state_operation = None
    recreate_saved_file = False

    def body(request):
        return request.post_data_json or {}

    def scoped(request, op):
        payload = body(request)
        return (
            request.url == endpoint and payload.get("op") == op
            and (payload.get("context") or {}).get("root") == str(folder)
        )

    def gate(route):
        request = route.request
        if pause_navigation and scoped(request, "parent"):
            held_navigation.append(route)
        elif fail_state_operation and scoped(request, fail_state_operation):
            route.fulfill(status=500, json={"error": "requested folder operation failed"})
        elif recreate_saved_file and scoped(request, "state"):
            saved_file = folder / "test.txt"
            original = saved_file.read_bytes()
            saved_file.unlink()
            try:
                response = route.fetch()
                restored = response.json()
                assert restored["selected"] is None
                assert restored["pendingSelection"] == body(request)["context"]["selected"]
            finally:
                saved_file.write_bytes(original)
            route.fulfill(response=response)
        elif pause_git and scoped(request, "tree-git"):
            held_git.append(route)
        elif pause_filter and scoped(request, "list") and body(request).get(pause_filter):
            held_filter.append(route)
        else:
            route.continue_()

    probe.on("request", lambda request: requests.append(body(request)) if request.url == endpoint else None)
    probe.route(endpoint, gate)
    try:
        probe.goto(url)
        folder_top_button(probe.get_by_role("button", name="workspace", exact=True)).press("Enter")
        expect(probe.locator("#folder-name")).to_have_text("workspace")
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        # Use startup with the real restorable workspace, not a mocked state or list.
        requests.clear()
        pause_git = True
        with probe.expect_request(lambda request: scoped(request, "tree-git")):
            probe.reload(wait_until="domcontentloaded")
        root_rows = [item for item in requests if item.get("op") == "list"]
        assert len(root_rows) == 1 and root_rows[0].get("phase") == "plain"
        root_id = root_rows[0]["id"]
        assert next(item["ids"] for item in requests if item.get("op") == "tree-git") == [root_id]
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        row = probe.locator("#tree .tree-entry").filter(has=probe.locator(".tree-label", has_text=re.compile("^test\\.txt$")))
        expect(row.locator(".change-dot")).to_have_count(0)
        row.click()
        expect(probe.locator("#content")).to_contain_text("unstaged")
        expect(row).to_have_attribute("aria-current", "true")
        expect(row).to_be_focused()
        row.evaluate("(element) => { window.plainTreeSelected = element; }")
        read_count = sum(item.get("op") == "read" for item in requests)
        # A failed state request keeps the selected file and returns focus to the initiating control.
        heading = probe.locator("#folder-name")
        parent = probe.get_by_role("button", name="親を一段表示", exact=True)
        child = probe.get_by_role("button", name="nested", exact=True)
        for fail_state_operation, trigger in (("parent", parent), ("top", folder_top_button(child))):
            trigger.press("Enter")
            expect(probe.locator("#status")).to_have_text("requested folder operation failed")
            expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
            expect(heading).to_have_text("workspace")
            expect(row).to_have_attribute("aria-current", "true")
            expect(trigger).to_be_focused()
        fail_state_operation = None
        row.focus()
        pause_git = False
        held_git.pop().continue_()
        expect(row.locator(".change-dot")).to_be_visible()
        expect(row).to_have_attribute("aria-current", "true")
        expect(row).to_be_focused()
        assert row.evaluate("(element) => element === window.plainTreeSelected")
        assert sum(item.get("op") == "read" for item in requests) == read_count

        # If Git catches up with a file deleted after the ordinary listing,
        # a keyboard menu built for the live file must not offer stale actions.
        pause_git = True
        with probe.expect_request(lambda request: scoped(request, "tree-git")):
            probe.reload(wait_until="domcontentloaded")
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        readme = probe.locator("#tree .tree-entry").filter(
            has=probe.locator(".tree-label", has_text=re.compile(r"^readme\.md$"))
        )
        file_menu = probe.get_by_role("menu", name="ファイルの操作")
        readme.press("Shift+F10")
        expect(file_menu.get_by_role("menuitem", name="ファイルを編集")).to_be_visible()
        readme.evaluate("(element) => { window.menuRowBeforeGit = element; }")
        readme_path = folder / "readme.md"
        original_readme = readme_path.read_bytes()
        selected_path = folder / "test.txt"
        original_selected = selected_path.read_bytes()
        expect(probe.locator("#content")).not_to_have_attribute("aria-busy", "true")
        diffs_before = sum(item.get("op") == "diff" for item in requests)
        try:
            readme_path.unlink()
            selected_path.unlink()
            pause_git = False
            held_git.pop().continue_()
            expect(readme).to_have_attribute("aria-label", re.compile("削除済み"))
            expect(probe.locator("#context-menu")).to_be_hidden()
            expect(readme).to_be_focused()
            assert readme.evaluate("(element) => element === window.menuRowBeforeGit")
            expect(row).to_have_attribute("aria-current", "true")
            expect(row).to_have_attribute("aria-label", re.compile("削除済み"))
            # Confirmed deletion disables unavailable views, not the existing pane.
            expect(probe.locator("[data-mode=preview]")).to_be_disabled()
            expect(probe.locator("[data-mode=code]")).to_be_disabled()
            diff = probe.locator("[data-mode=diff]")
            expect(diff).to_be_enabled()
            expect(diff).to_have_attribute("aria-pressed", "false")
            expect(probe.locator("#diff-options")).to_be_hidden()
            expect(probe.locator("#content")).to_contain_text("unstaged")
            assert sum(item.get("op") == "diff" for item in requests) == diffs_before
            readme.press("Shift+F10")
            expect(file_menu.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
            expect(file_menu.get_by_role("menuitem", name="ファイルを編集")).to_have_count(0)
            expect(file_menu.get_by_role("menuitem", name="ファイルマネージャーで開く")).to_have_count(0)
            probe.keyboard.press("Escape")
            expect(readme).to_be_focused()
        finally:
            readme_path.write_bytes(original_readme)
            selected_path.write_bytes(original_selected)

        # A volume root has no parent, but still offers its other folder actions.
        def no_parent(route):
            if not scoped(route.request, "state"):
                route.fallback()
                return
            response = route.fetch()
            state = response.json()
            state["root"]["canParent"] = False
            route.fulfill(response=response, json=state)

        probe.route(endpoint, no_parent)
        try:
            probe.reload(wait_until="domcontentloaded")
            expect(parent).to_be_disabled()
            expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
            heading.press("Shift+F10")
            menu = probe.get_by_role("menu", name="フォルダの操作")
            expect(menu.get_by_role("menuitem", name="親を一段表示")).to_have_count(0)
            expect(menu.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
            probe.keyboard.press("Escape")
            expect(heading).to_be_focused()
            expect(row).to_have_attribute("aria-current", "true")
        finally:
            probe.unroute(endpoint, no_parent)
        probe.reload(wait_until="domcontentloaded")
        expect(parent).to_be_enabled()
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        heading.press("Shift+F10")
        expect(menu.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
        probe.keyboard.press("Escape")

        # Fire the latest input's real debounce while navigation is held, then fail navigation.
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        probe.evaluate("""() => {
          const input = document.querySelector("#tree-query");
          const set = window.setTimeout;
          window.setTimeout = callback => {
            window.runFixtureTreeDebounce = callback;
            return 0;
          };
          try {
            input.value = "test.txt";
            input.dispatchEvent(new InputEvent("input", {bubbles: true}));
          } finally {
            window.setTimeout = set;
          }
        }""")
        pause_navigation = True
        with probe.expect_request(lambda request: scoped(request, "parent")):
            parent.press("Enter")
        expect(probe.locator("body")).to_have_attribute("aria-busy", "true")
        probe.evaluate("window.runFixtureTreeDebounce()")
        pause_navigation = False
        with probe.expect_request(lambda request: scoped(request, "tree-search") and body(request).get("query") == "test.txt"):
            held_navigation.pop().fulfill(status=500, json={"error": "navigation failed before tree search"})
        expect(probe.locator("#tree")).not_to_contain_text("readme.md")
        with probe.expect_request(lambda request: scoped(request, "read")):
            row.click()
        expect(probe.locator("#content")).to_contain_text("unstaged")
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        probe.locator("#tree-query").fill("")
        probe.locator("#tree-query").press("Escape")
        expect(probe.locator("#tree")).to_contain_text("readme.md")
        expect(row.locator(".change-dot")).to_be_visible()

        # An unmatched filter does not mean the real directory is empty.
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        query = probe.locator("#tree-query")
        empty = probe.locator("#tree .tree-empty")
        query.fill("このツリーに存在しない名前")
        expect(empty).to_have_text("一致する項目はありません")
        expect(probe.locator("#status")).to_have_text("一致する項目はありません")
        expect(query).to_be_focused()

        def truncate_empty_search(route):
            if not scoped(route.request, "tree-search"):
                route.fallback()
                return
            response = route.fetch()
            results = response.json()
            assert not results["entries"]
            results["truncated"] = True
            route.fulfill(response=response, json=results)

        probe.route(endpoint, truncate_empty_search)
        try:
            query.fill("このツリーに存在しない別の名前")
            expect(empty).to_have_text("検索は途中までです")
            expect(probe.locator("#status")).to_have_text("すべての検索結果を確認できませんでした。")
            expect(query).to_be_focused()
        finally:
            probe.unroute(endpoint, truncate_empty_search)
        query.fill("")
        expect(probe.locator("#tree")).to_contain_text("readme.md")
        query.press("Escape")

        # Later expansion asks only for the child. A partial Git reply keeps its filesystem rows.
        nested = probe.locator("#tree .tree-entry").filter(has=probe.locator(".tree-label", has_text=re.compile("^nested$")))
        pause_git = True
        with probe.expect_request(lambda request: scoped(request, "tree-git")) as child_git:
            nested.click()
        child_id = next(item["id"] for item in reversed(requests) if item.get("op") == "list")
        assert child_id != root_id and body(child_git.value)["ids"] == [child_id]
        expect(probe.locator("#tree")).to_contain_text("child.txt")
        pause_git = False
        held = held_git.pop()
        actual = held.fetch()
        partial = actual.json()
        assert set(partial["folders"]) == {child_id}
        partial["folders"][child_id] = {"limited": True}
        held.fulfill(response=actual, json=partial)
        expect(probe.locator("#status")).to_contain_text("Gitの変更をすべて確認できませんでした")
        expect(probe.locator("#tree")).to_contain_text("child.txt")
        nested.click()
        expect(nested).to_have_attribute("aria-expanded", "false")

        # The saved file is missing while State is obtained but exists before the ordinary list.
        probe.locator("[data-mode=diff]").click()
        probe.locator("#stage").select_option("staged")
        expect(probe.locator(".diff-side").last).to_contain_text("staged")
        for click_before_git in (False, True):
            pause_git = recreate_saved_file = True
            with probe.expect_request(lambda request: scoped(request, "tree-git")):
                probe.reload(wait_until="domcontentloaded")
            recreate_saved_file = False
            expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
            expect(row).not_to_have_attribute("aria-current", "true")
            if click_before_git:
                row.click()
                expect(probe.locator(".diff-side").last).to_contain_text("staged")
                probe.locator("[data-mode=code]").click()
                expect(probe.locator("#content")).to_contain_text("unstaged")
            pause_git = False
            held_git.pop().continue_()
            expect(row.locator(".change-dot")).to_be_visible()
            expect(row).to_have_attribute("aria-current", "true")
            if click_before_git:
                expect(probe.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
                expect(probe.locator("#content")).to_contain_text("unstaged")
            else:
                expect(probe.locator("[data-mode=diff]")).to_have_attribute("aria-pressed", "true")
                expect(probe.locator("#stage")).to_have_value("staged")
                expect(probe.locator(".diff-side").last).to_contain_text("staged")

        # Hold a completed, real overlay before delivery: even a reply that wins the
        # network race must not decorate the replacement tree.
        stale_message = "obsolete overlay must stay out of the current tree"
        probe.evaluate("""message => {
          const original = window.fetch;
          window.fetch = async (url, init) => {
            if (url !== "/api" || JSON.parse(init.body).op !== "tree-git") return original(url, init);
            window.fetch = original;
            const result = await (await original(url, init)).json();
            init.signal.addEventListener("abort", () => document.body.dataset.overlay = "cancelled", {once:true});
            document.body.dataset.overlay = "pending";
            return new Promise(resolve => window.releaseOverlay = () =>
              resolve(Response.json({...result, gitMessage: message})));
          };
        }""", stale_message)
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        probe.locator("#exclude-git").uncheck()
        expect(probe.locator("body")).to_have_attribute("data-overlay", "pending")
        if probe.locator("#tree-filters").is_visible():
            probe.locator("#tree-query").press("Escape")
        for control, forbidden in [("changedOnly", "readme.md"), ("excludeIgnored", "ignored.skip")]:
            probe.get_by_role("button", name="絞り込み", exact=True).click()
            selector = "#changed-only" if control == "changedOnly" else "#exclude-ignored"
            toggle = probe.locator(selector)
            probe.evaluate("""() => {
              window.appearedTreeRows = [];
              window.treeRowObserver?.disconnect();
              window.treeRowObserver = new MutationObserver(records => {
                for (const record of records) for (const added of record.addedNodes) {
                  if (!(added instanceof Element)) continue;
                  if (added.matches(".tree-label")) window.appearedTreeRows.push(added.textContent);
                  for (const label of added.querySelectorAll(".tree-label"))
                    window.appearedTreeRows.push(label.textContent);
                }
              });
              window.treeRowObserver.observe(document.querySelector("#tree"), {childList:true,subtree:true});
            }""")
            pause_filter = control
            with probe.expect_request(lambda request: scoped(request, "list") and body(request).get(control)):
                toggle.check()
            expect(probe.locator("#tree .tree-entry")).to_have_count(0)
            assert "phase" not in body(held_filter[0].request)
            pause_filter = None
            held_filter.pop().continue_()
            expect(probe.locator("#tree")).to_contain_text("test.txt")
            expect(probe.locator("#tree")).not_to_contain_text(forbidden)

            if control == "changedOnly":
                expect(probe.locator("body")).to_have_attribute("data-overlay", "cancelled")
                probe.evaluate("window.releaseOverlay()")
                probe.evaluate("async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }")
                expect(probe.locator("#status")).not_to_contain_text(stale_message)
            assert forbidden not in probe.evaluate("window.appearedTreeRows")
            probe.evaluate("window.treeRowObserver.disconnect()")
            toggle.uncheck()
            expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
            # A focus transition may close the popover. Normalize its state for the next mode.
            if probe.locator("#tree-filters").is_visible():
                probe.locator("#tree-query").press("Escape")

        # Once Git confirms a missing saved file was not deleted from Git,
        # later renders must not retransmit that discarded selection.
        removed = folder / "discarded.txt"
        removed.write_text("temporary selection", encoding="utf-8")
        try:
            probe.reload(wait_until="domcontentloaded")
            probe.get_by_role("button", name=re.compile(r"^discarded\.txt")).click()
            expect(probe.locator("#content")).to_contain_text("temporary selection")
        finally:
            removed.unlink()
        with probe.expect_response(lambda response: scoped(response.request, "tree-git")) as git:
            probe.reload(wait_until="domcontentloaded")
        assert isinstance(body(git.value.request)["context"]["selected"], str)
        assert git.value.json()["git"] == "ready"
        assert git.value.json()["selected"] is None
        expect(probe.locator("#file-bar")).to_be_hidden()
        expect(probe.locator("#file-name")).to_have_attribute("title", "")
        expect(row.locator(".change-dot")).to_be_visible()
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        with probe.expect_request(lambda request: scoped(request, "tree-search")) as search:
            probe.locator("#tree-query").fill("test.txt")
        assert body(search.value)["context"]["selected"] is None
        expect(row).not_to_have_attribute("aria-current", "true")

        # A pending debounce must not read the intermediate Japanese conversion text.
        query = probe.locator("#tree-query")
        filter_queries = []

        def record_filter(request):
            if scoped(request, "tree-search"):
                filter_queries.append(body(request)["query"])

        probe.on("request", record_filter)
        try:
            query.evaluate("""async el => {
              el.value = "prefix";
              el.dispatchEvent(new InputEvent("input"));
              el.dispatchEvent(new CompositionEvent("compositionstart"));
              el.value = "prefixにほん";
              el.dispatchEvent(new InputEvent("input", {isComposing: true}));
              await new Promise(resolve => setTimeout(resolve, 300));
            }""")
            assert filter_queries == []
            query.evaluate("""el => {
              el.value = "child.txt";
              el.dispatchEvent(new CompositionEvent("compositionend"));
            }""")
            expect(probe.locator("#tree")).to_contain_text("nested/child.txt")
            assert filter_queries == ["child.txt"]
        finally:
            probe.remove_listener("request", record_filter)

        # Conversion also cancels a search that has already reached the transport.
        probe.evaluate("""() => {
          const original = window.fetch;
          window.fetch = (url, init) => {
            if (url !== "/api" || JSON.parse(init.body).op !== "tree-search") return original(url, init);
            window.fetch = original;
            document.body.dataset.filterSearch = "pending";
            return new Promise((_, reject) => init.signal.addEventListener("abort", () => {
              document.body.dataset.filterSearch = "cancelled"; reject(init.signal.reason);
            }, {once: true}));
          };
        }""")
        query.fill("first pending")
        expect(probe.locator("body")).to_have_attribute("data-filter-search", "pending")
        query.dispatch_event("compositionstart")
        expect(probe.locator("body")).to_have_attribute("data-filter-search", "cancelled")
        query.evaluate("""el => {
          el.value = "test.txt";
          el.dispatchEvent(new CompositionEvent("compositionend"));
        }""")
        expect(probe.locator("#tree")).to_contain_text("test.txt")

        # A slow ordinary listing after clearing the query must not hold the next filter.
        pause_filter = "phase"
        with probe.expect_request(lambda request: scoped(request, "list") and body(request).get("phase") == "plain"):
            query.fill("")
        try:
            query.fill("child.txt")
            expect(probe.locator("#tree")).to_contain_text("nested/child.txt")
            expect(probe.locator("#tree")).not_to_contain_text("test.txt")
            expect(query).to_be_focused()
        finally:
            pause_filter = None
            held_filter.pop().continue_()
        query.fill("")
        expect(probe.locator("#tree")).to_contain_text("readme.md")

        # Hold an already completed reply independently of transport cancellation.
        probe.evaluate("""() => {
          const original = window.fetch;
          window.fetch = async (url, init) => {
            if (url !== "/api" || JSON.parse(init.body).op !== "tree-search") return original(url, init);
            window.fetch = original;
            const value = await (await original(url, init)).json();
            document.body.dataset.previousFilter = "pending";
            init.signal.addEventListener("abort", () => document.body.dataset.previousFilter = "cancelled", {once: true});
            return new Promise(resolve => window.releasePreviousFilter = () => resolve(Response.json(value)));
          };
        }""")
        query.fill("readme")
        expect(probe.locator("body")).to_have_attribute("data-previous-filter", "pending")
        probe.locator("#parent").click()
        expect(probe.locator("#folder-name")).to_have_text(folder.parent.name)
        expect(probe.locator("body")).to_have_attribute("aria-busy", "false")
        probe.get_by_role("button", name="絞り込み", exact=True).click()
        expect(query).to_have_value("")
        query.fill("child.txt")
        # Don't release the previous top's response until the latest result is visible.
        child_path = f"{folder.name}/nested/child.txt"
        expect(probe.locator("#tree")).to_contain_text(child_path)
        expect(probe.locator("body")).to_have_attribute("data-previous-filter", "cancelled")
        probe.evaluate("window.releasePreviousFilter()")
        probe.evaluate("async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }")
        expect(probe.locator("#tree")).to_contain_text(child_path)
        expect(probe.locator("#tree")).not_to_contain_text("readme.md")
    finally:
        context.close()


def check_pending_diff(page, choose):
    # Hold only this diff's dispatch. Selection cancels an active request
    # without waiting for the Worker's normal deadline or mocking the clock.
    choose("test.txt")
    page.locator("[data-mode=code]").click()
    expect(page.locator("#content pre.code")).to_have_text("unstaged")
    page.evaluate("""() => {
      const {postMessage, terminate} = Worker.prototype;
      const held = window.heldDiffProbe = {worker: null, terminated: false, pendingAtSwitch: false};
      Worker.prototype.postMessage = function(message, ...args) {
        if (message?.op === 'diff' && !held.worker) {
          held.worker = this;
          document.documentElement.dataset.heldDiff = 'pending';
          return;
        }
        return postMessage.call(this, message, ...args);
      };
      Worker.prototype.terminate = function() {
        if (this === held.worker) held.terminated = true;
        return terminate.call(this);
      };
      const checkSwitch = event => {
        if (event.target.closest('.tree-entry')?.querySelector('.tree-label')?.textContent === 'sample.tsx')
          held.pendingAtSwitch = !!held.worker && !held.terminated;
      };
      document.addEventListener('click', checkSwitch, true);
      held.restore = () => {
        document.removeEventListener('click', checkSwitch, true);
        delete document.documentElement.dataset.heldDiff;
        Object.assign(Worker.prototype, {postMessage, terminate});
      };
    }""")
    try:
        page.locator("[data-mode=diff]").click()
        expect(page.locator("html")).to_have_attribute("data-held-diff", "pending")
        choose("sample.tsx")
        expect(page.locator("#content pre.syntax-highlighted")).to_contain_text("const identity")
        assert page.evaluate("window.heldDiffProbe.pendingAtSwitch && window.heldDiffProbe.terminated")
        expect(page.locator("#content .diff-grid")).to_have_count(0)
    finally:
        page.evaluate("window.heldDiffProbe.restore(); delete window.heldDiffProbe")


requests = []
class Receiver(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append((self.command, self.path))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"untrusted")
    do_POST = do_GET
    do_OPTIONS = do_GET
    do_HEAD = do_GET
    do_PUT = do_GET
    do_PATCH = do_GET
    do_DELETE = do_GET
    def log_message(self, *_args):
        pass

with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as receiver, \
        ExitStack() as resources, tempfile.TemporaryDirectory(prefix="ev-browser-") as temp:
    threading.Thread(target=receiver.serve_forever, daemon=True).start()
    resources.callback(receiver.shutdown)
    external = f"http://127.0.0.1:{receiver.server_port}"
    home = Path(temp) / "home"
    home.mkdir(mode=0o700)
    # Fixture setup and viewer share a disposable Git context, even when the
    # test command was launched by Git with a repository or index in its env.
    env = {
        **{key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")},
        "HOME": str(home), "EV_NO_OPEN": "1",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_COUNT": "0",
    }
    fixture = build_workspace(home, external, env)
    folder = fixture.folder
    # The separate daemon smoke covers default detachment and update. Keep these
    # long-running Playwright checks scoped to the child this test owns.
    # Use the build under test even if this checkout has an activated local generation.
    build = Path(temp) / "viewer-build"
    shutil.copytree(ROOT / "dist", build)
    with foreground(build, env) as url:
        with sync_playwright() as playwright, ExitStack() as diagnostics:
            browser = playwright.chromium.launch(executable_path=chromium_executable(os.environ), headless=True, args=["--no-sandbox"])
            page = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme="light")
            diagnostics.push(lambda kind, _error, _trace:
                             save_smoke_failure(kind, page, url, home, FAILURE_IMAGE))
            page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
            def check_copied_path(row, expected):
                row.click(button="right")
                page.get_by_role("menuitem", name="パスをコピー", exact=True).click()
                expect(page.locator("#status")).to_have_text("パスをコピーしました。")
                assert page.evaluate("navigator.clipboard.readText()") == str(expected.resolve())
            errors = []
            unexpected_requests = []
            sockets = []
            requested_paths = []
            top_requests = []
            allowed_origin = urlsplit(url)
            page.on("pageerror", lambda error: errors.append(str(error)))
            def observe_request(request):
                target = urlsplit(request.url)
                requested_paths.append(target.path)
                if request.url == url + "/api" and (request.post_data_json or {}).get("op") == "top":
                    top_requests.append(request)
                if target.scheme in ("http", "https") and (target.scheme, target.netloc) != (allowed_origin.scheme, allowed_origin.netloc):
                    unexpected_requests.append((request.method, request.url))
            page.context.on("request", observe_request)
            page.on("websocket", lambda socket: sockets.append(socket.url))
            settings = page.get_by_role("button", name="設定", exact=True)
            panel = page.locator("#settings-panel")
            def settings_action(_selector):
                def bar_layout(bar):
                    return bar.evaluate("""el => {
                      const rect = el.getBoundingClientRect();
                      const title = el.querySelector('.viewer-title').getBoundingClientRect();
                      const css = getComputedStyle(el);
                      return [rect.x, rect.y, rect.width, rect.height, title.x,
                              css.borderBottomWidth, css.borderBottomStyle, css.borderBottomColor];
                    }""")
                file_bar = page.locator("#file-bar")
                file_layout = bar_layout(file_bar)
                settings.click()
                expect(panel).to_be_visible()
                expect(file_bar).to_be_hidden()
                assert bar_layout(panel.locator(".viewer-bar")) == file_layout
                assert panel.locator(".settings-content").bounding_box()["y"] >= file_layout[1] + file_layout[3]
                previous = page.locator("html").get_attribute("data-theme")
                next_theme = "dark" if previous == "light" else "light"
                panel.locator(f'input[value="{next_theme}"]').check()
                expect(page.locator("html")).to_have_attribute("data-theme", next_theme)
                assert json.loads((home / ".miru" / "settings.json").read_text())["theme"] == next_theme
                settings.click()
                expect(panel).to_be_hidden()
            def check_css_only_theme_change(painted, property_name):
                expect(painted).to_be_visible()
                original = painted.element_handle()
                assert original is not None
                css = "(node, property) => getComputedStyle(node).getPropertyValue(property)"
                initial = original.evaluate(css, property_name)
                file_operations = []
                def collect(request):
                    if request.url == url + "/api":
                        operation = request.post_data_json.get("op")
                        if operation in ("read", "diff", "resource"):
                            file_operations.append(operation)
                page.on("request", collect)
                try:
                    settings_action("#theme")
                    assert painted.evaluate("(node, original) => node === original", original)
                    assert original.evaluate(css, property_name) != initial
                    settings_action("#theme")
                    assert painted.evaluate("(node, original) => node === original", original)
                    assert original.evaluate(css, property_name) == initial
                    assert not file_operations, file_operations
                finally:
                    page.remove_listener("request", collect)
                    original.dispose()

            # The heading menu can retry a failed bootstrap.
            page.route(url + "/api", lambda route: route.fulfill(status=503, content_type="application/json", body='{"error":"synthetic initial state unavailable"}'))
            page.goto(url)
            expect(page.locator("#status")).to_contain_text("synthetic initial state unavailable")
            expect(page.locator("header [data-view], #search-form button[type=submit]")).to_have_count(0)
            expect(page.locator("[data-mode=diff]")).to_be_disabled()
            expect(page.locator("#file-bar")).to_be_hidden()
            expect(page.locator("#content")).to_be_empty()
            page.unroute(url + "/api")
            expect(panel).to_be_hidden()
            expect(page.locator("header #settings-toggle")).to_have_count(0)
            expect(page.get_by_role("button", name="最新に同期", exact=True)).to_have_count(0)
            expect(page.locator("#parent svg")).to_have_attribute("aria-hidden", "true")
            expect(page.locator("#tree-filter-toggle svg")).to_have_attribute("aria-hidden", "true")
            def glyph_center_y(button_id):
                return page.locator(f"#{button_id} path").evaluate("""path => {
                  const box = path.getBBox();
                  const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2);
                  return center.matrixTransform(path.getScreenCTM()).y;
                }""")
            assert abs(glyph_center_y("parent") - glyph_center_y("tree-filter-toggle")) < 0.1
            expect(page.locator("footer #version-value")).to_be_visible()
            gear = settings.bounding_box()
            parent_button = page.locator("#parent").bounding_box()
            assert gear["x"] == 10
            assert gear["width"] == parent_button["width"]
            version_rect = page.locator("footer #version-value").bounding_box()
            assert abs(1440 - version_rect["x"] - version_rect["width"]) <= 10
            assert version_rect["y"] >= 970
            retry_startup(page)
            expect(page.locator("#folder-name")).to_have_text(home.name)
            expect(page.locator(".launcher")).to_have_count(0)
            expect(page).to_have_title("Miru")
            expect(page.locator("header #query")).to_be_visible()
            expect(page.locator("#results")).to_be_hidden()
            icon = page.locator("link[rel=icon]").get_attribute("href")
            assert icon.startswith("/assets/") and icon.endswith(".svg")
            icon_response = page.request.get(url + icon)
            assert icon_response.ok and icon_response.headers["content-type"] == "image/svg+xml"
            brand = page.locator("header .brand")
            assert brand.locator("img").evaluate("image => image.complete && image.naturalWidth > 0")
            assert brand.get_attribute("title") is None
            assert brand.evaluate("node => node.tagName") != "BUTTON"
            brand.click()
            expect(page.locator("#folder-name")).to_have_text(home.name)
            expect(page.get_by_text("閲覧専用 · ローカル", exact=True)).to_have_count(0)
            for selector in ["header .brand", "#settings-toggle"]:
                button = page.locator(selector)
                page.mouse.move(0, 300)
                style = button.evaluate("el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]")
                button.hover()
                assert button.evaluate("el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]") == style
            settings.press("Enter")
            expect(settings).to_have_attribute("aria-expanded", "true")
            expect(panel.locator("#version-value")).to_have_count(0)
            version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
            expect(page.locator("footer #version-value")).to_have_text(
                re.compile(rf"^v{re.escape(version)}(?: · [a-f0-9]{{8,64}})?$")
            )
            expect(page.locator("#settings-title")).to_be_focused()
            expect(page.locator(".viewer #settings-panel")).to_be_visible()
            expect(page.locator("#file-pane")).to_be_hidden()
            expect(panel.locator("#refresh")).to_have_count(0)
            page.keyboard.press("Escape")
            expect(settings).to_be_focused()
            expect(panel).to_be_hidden()
            settings.click()
            page.locator("#query").click()
            expect(panel).to_be_visible()
            page.get_by_role("button", name="設定を閉じる").click()
            expect(panel).to_be_hidden()
            page.set_viewport_size({"width": 360, "height": 780})
            assert page.locator("header").evaluate("header => header.scrollWidth <= header.clientWidth")
            expect(page.locator("header #query")).to_be_visible()
            def check_explorer_control_alignment():
                sidebar_bounds = page.locator("#explorer").bounding_box()
                sidebar_width = page.locator("#explorer").evaluate("(sidebar) => sidebar.clientWidth")
                heading_bounds = page.locator(".folder-heading").bounding_box()
                folder_bounds = page.locator("#folder-name").bounding_box()
                parent_bounds = page.locator("#parent").bounding_box()
                filter_bounds = page.locator("#tree-filter-toggle").bounding_box()
                workspace_row = page.get_by_role("button", name="workspace", exact=True)
                chevron_bounds = workspace_row.locator(".tree-chevron").bounding_box()
                top_bounds = folder_top_button(workspace_row).bounding_box()

                def center_x(bounds):
                    return bounds["x"] + bounds["width"] / 2

                assert center_x(parent_bounds) == center_x(chevron_bounds) == sidebar_bounds["x"] + 20
                assert center_x(filter_bounds) == center_x(top_bounds) == sidebar_bounds["x"] + sidebar_width - 20
                assert heading_bounds["height"] == 48
                for bounds in (parent_bounds, filter_bounds):
                    assert bounds["width"] == bounds["height"] == 28
                assert top_bounds["width"] == top_bounds["height"] == 24
                centers = [bounds["y"] + bounds["height"] / 2 for bounds in (parent_bounds, folder_bounds, filter_bounds)]
                assert max(centers) - min(centers) < 1

            for width in [360, 1440]:
                page.set_viewport_size({"width": width, "height": 800})
                search_bounds = page.locator("#query").bounding_box()
                assert abs(search_bounds["x"] + search_bounds["width"] / 2 - width / 2) < 2
                assert search_bounds["x"] >= 15 and search_bounds["x"] + search_bounds["width"] <= width - 15
                folder_heading = page.locator("#folder-name")
                expect(folder_heading).to_have_text(home.name)
                expect(folder_heading).to_have_attribute("title", str(home.resolve()))
                expect(folder_heading).to_have_accessible_description(str(home.resolve()))
                expect(page.locator("#location")).to_be_hidden()
                expect(folder_heading).to_have_css("text-overflow", "ellipsis")
                expect(folder_heading).to_have_css("white-space", "nowrap")
                check_explorer_control_alignment()
                if width == 1440:
                    assert search_bounds["width"] == 460
                    expect(page.locator("#query")).to_have_css("background-color", "rgb(246, 248, 250)")
                    expect(page.locator("#query")).to_have_css("border-top-color", "rgb(209, 217, 224)")
            page.set_viewport_size({"width": 1440, "height": 1000})
            expect(page.locator("#content")).to_have_attribute("tabindex", "0")
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(page.locator("#file-bar")).to_be_hidden()
            expect(page.locator("#content")).to_be_empty()
            splitter = page.get_by_role("separator", name="サイドナビの幅")
            sidebar = page.locator("#explorer")
            def check_footer_alignment():
                side = sidebar.bounding_box()
                footer_side = page.locator("footer #settings").bounding_box()
                assert side["x"] + side["width"] == footer_side["x"] + footer_side["width"]
                query_bounds = page.locator("#query").bounding_box()
                view_width = page.locator("header").bounding_box()["width"]
                assert abs(query_bounds["x"] + query_bounds["width"] / 2 - view_width / 2) < 2
                expect(page.locator("footer #settings")).to_have_css("border-right-width", "1px")
            expect(sidebar).to_have_css("width", "300px")
            check_footer_alignment()
            page.emulate_media(reduced_motion="reduce")
            page.mouse.move(0, 300)
            page.locator("#content").press("Shift+Tab")
            expect(splitter).to_be_focused()
            for forced_colors in ["none", "active"]:
                page.emulate_media(forced_colors=forced_colors)
                expect(splitter).to_have_css("outline-style", "none")
                assert splitter.evaluate("""el => {
                  const line = getComputedStyle(el, '::before');
                  return [line.opacity, line.left, line.width];
                }""") == ["1", "0px", "2px"]
            page.emulate_media(forced_colors="none")
            page.keyboard.press("Tab")
            page.emulate_media(reduced_motion="no-preference")
            splitter.hover()
            page.wait_for_function("""() => getComputedStyle(
              document.querySelector('#explorer-resize'), '::before').opacity === '0.38'""")
            assert splitter.evaluate("el => getComputedStyle(el, '::before').transitionDuration") == "0.16s"
            page.emulate_media(reduced_motion="reduce")
            assert splitter.evaluate("el => getComputedStyle(el, '::before').transitionDuration") == "0s"
            page.mouse.move(0, 300)
            assert splitter.evaluate("el => getComputedStyle(el, '::before').opacity") == "0"
            page.emulate_media(reduced_motion="no-preference")
            edge = splitter.bounding_box()
            x = edge["x"] + edge["width"] / 2
            y = edge["y"] + edge["height"] / 2
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 178, y, steps=5)
            page.mouse.up()
            expect(sidebar).to_have_css("width", "478px")
            check_footer_alignment()
            expect(splitter).to_have_attribute("aria-valuenow", "478")
            page.reload()
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(sidebar).to_have_css("width", "478px")
            page.set_viewport_size({"width": 760, "height": 800})
            expect(sidebar).to_have_css("width", "440px")
            # Focusing the divider and pressing against the temporary maximum do not resize it.
            splitter.click()
            expect(splitter).to_be_focused()
            assert page.evaluate("localStorage.getItem('miru.explorer-width')") == "478"
            splitter.press("ArrowRight")
            expect(sidebar).to_have_css("width", "440px")
            assert page.evaluate("localStorage.getItem('miru.explorer-width')") == "478"
            page.set_viewport_size({"width": 360, "height": 800})
            expect(sidebar).to_have_css("width", "210px")
            check_footer_alignment()
            expect(splitter).to_be_hidden()
            page.set_viewport_size({"width": 1440, "height": 1000})
            expect(sidebar).to_have_css("width", "478px")
            splitter.focus()
            splitter.press("End")
            expect(sidebar).to_have_css("width", "864px")
            splitter.press("Home")
            splitter.press("ArrowLeft")
            expect(sidebar).to_have_css("width", "200px")
            check_explorer_control_alignment()
            check_footer_alignment()
            page.reload()
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(sidebar).to_have_css("width", "200px")
            page.get_by_role("button", name="絞り込み", exact=True).click()
            filter_bounds = page.locator("#tree-filters").bounding_box()
            assert filter_bounds["x"] >= 0 and filter_bounds["x"] + filter_bounds["width"] <= 200
            page.locator("#tree-query").press("Escape")
            # Leave the default-width fixture for the separate tree/menu checks.
            edge = splitter.bounding_box()
            x = edge["x"] + edge["width"] / 2
            y = edge["y"] + edge["height"] / 2
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 100, y, steps=4)
            page.mouse.up()
            expect(sidebar).to_have_css("width", "300px")
            page.get_by_role("link", name="ファイルの内容へ移動", exact=True).focus()
            page.keyboard.press("Enter")
            expect(page.locator("#content")).to_be_focused()
            workspace_row = page.get_by_role("button", name="workspace", exact=True)
            top_requests.clear()
            workspace_row.dblclick(delay=15)
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(page.locator("#folder-name")).to_have_text(home.name)
            folder_top_button(workspace_row).click()
            expect(page.locator("#folder-name")).to_have_text("workspace")
            assert len(top_requests) == 1
            expect(page.locator("#folder-name")).to_be_focused()
            expect(page.locator("#file-bar")).to_be_hidden()
            expect(page.locator("#content")).to_be_empty()
            expect(page.locator("aside #repo")).to_have_count(0)
            expect(page.locator("aside")).not_to_contain_text("件の変更（表示範囲内）")
            check_long_file_heading(browser, build, home, env)
            check_filtered_empty_tree(browser, url, home, env)
            check_tree_indent_guides(browser, url, home)
            check_expand_all_row_budget(browser, url, home)
            check_explorer_file_actions(browser, url, home)
            check_folder_retry_notice(browser, url, home)
            check_directory_display_order(browser, build, home, env)
            check_filesystem_first_tree(browser, url, folder)
            check_tree_navigation(browser, url, home, env)
            check_dependency_folders(browser, url, home)
            check_ignored_folders(browser, url, home, env)
            check_diff_navigation(browser, url, home, env)
            check_viewer_header_controls(browser, build, home, env)
            check_viewer_scrollbars(browser, build, home, env)
            check_file_modes(browser, url)
            expect(page.locator("#tree")).to_contain_text("node_modules")
            git_row = page.locator("#tree .tree-label").filter(has_text=re.compile(r"^\.git$"))
            expect(git_row).to_have_count(0)
            expect(page.locator("#tree")).to_contain_text(".gitignore")
            filter_toggle = page.get_by_role("button", name="絞り込み", exact=True)
            filter_panel = page.locator("#tree-filters")
            expect(filter_panel).to_be_hidden()
            page.emulate_media(reduced_motion="reduce")
            filter_toggle.click()
            expect(filter_panel).to_have_css("animation-name", "none")
            filter_toggle.click()
            page.emulate_media(reduced_motion="no-preference")
            filter_toggle.click()
            expect(filter_panel).to_have_css("animation-name", "filter-popover-in")
            expect(filter_toggle).to_have_attribute("aria-expanded", "true")
            folder_query = filter_panel.get_by_role("searchbox")
            expect(folder_query).to_be_focused()
            expect(filter_panel).to_have_css("font-size", "12px")
            git_filter = page.get_by_role("checkbox", name=".git を除外", exact=True)
            expect(git_filter).to_be_checked()
            git_filter.uncheck()
            expect(git_row).to_be_visible()
            folder_query.fill(".git/config")
            expect(page.locator("#tree")).to_contain_text(".git/config")
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("excludeGit") is True):
                git_filter.check()
            expect(page.locator("#tree")).not_to_contain_text(".git/config")
            folder_query.fill("")
            expect(page.locator("#tree")).to_contain_text("node_modules")
            expect(git_row).to_have_count(0)
            ignore_filter = page.get_by_role("checkbox", name="無視ファイルを除外")
            changes_filter = page.get_by_role("checkbox", name="変更ファイルのみ")
            expect(ignore_filter).not_to_be_checked()
            expect(changes_filter).not_to_be_checked()
            ignore_filter.check()
            expect(page.locator("#tree")).not_to_contain_text("ignored.skip")
            expect(page.locator("#tree")).not_to_contain_text("ignored-cache")
            expect(page.locator("#tree")).not_to_contain_text("ignored-deep")
            expect(filter_toggle).to_have_attribute("data-active", "")
            assert folder_query.bounding_box()["y"] < ignore_filter.bounding_box()["y"] < changes_filter.bounding_box()["y"]
            expect(page.locator("#tree")).to_contain_text("tracked.skip")
            # A saved ignore preference must be switchable even if the first list fails.
            def fail_ignored_list(route):
                body = route.request.post_data_json
                if body.get("op") == "list" and body.get("excludeIgnored"):
                    route.fulfill(status=400, content_type="application/json", body='{"error":"ignore list unavailable"}')
                else:
                    route.continue_()
            page.route(url + "/api", fail_ignored_list)
            page.reload()
            expect(page.locator("#status")).to_have_text("ignore list unavailable")
            filter_toggle.click()
            expect(ignore_filter).to_be_enabled()
            expect(ignore_filter).to_be_checked()
            ignore_filter.uncheck()
            expect(page.locator("#tree")).to_contain_text("ignored.skip")
            expect(page.locator("#status")).to_be_empty()
            page.unroute(url + "/api", fail_ignored_list)
            ignore_filter.check()
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(ignore_filter).to_be_checked()
            expect(page.locator("#tree")).not_to_contain_text("ignored.skip")
            folder_query.press("Escape")

            # The root and children must agree if the viewed folder stops being a Git repo.
            metadata = folder / ".git"
            moved_metadata = home / "saved-git-dir"
            metadata.rename(moved_metadata)
            nested_row = page.locator("#tree .tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^nested$"))
            )
            try:
                nested_row.click()
                expect(page.locator("#tree")).to_contain_text("child.txt")
                expect(page.locator("#tree")).to_contain_text("ignored.skip")
                filter_toggle.click()
                expect(ignore_filter).to_be_disabled()
                expect(ignore_filter).not_to_be_checked()
                folder_query.press("Escape")
            finally:
                moved_metadata.rename(metadata)
            deep_row = page.locator("#tree .tree-entry").filter(
                has=page.locator(".tree-label", has_text=re.compile("^deep$"))
            )
            deep_row.click()
            expect(page.locator("#tree")).to_contain_text("deep-preview.txt")
            expect(page.locator("#tree")).not_to_contain_text("ignored.skip")
            deep_row.click()
            nested_row.click()
            filter_toggle.click()
            expect(ignore_filter).to_be_checked()
            changes_filter.check()
            expect(page.locator("#tree")).to_contain_text("test.txt")
            expect(page.locator("#tree")).to_contain_text("nested")
            expect(page.locator("#tree")).not_to_contain_text("readme.md")
            folder_query.press("Escape")
            def git_config(*args):
                subprocess.run(["git", "-C", str(folder), "config", *args], env=env, check=True)
            git_config("filter.browser-test.clean", "unused")
            try:
                page.locator("#tree .tree-entry").filter(
                    has=page.locator(".tree-label", has_text=re.compile("^nested$"))
                ).click()
                expect(page.locator("#status")).to_contain_text("外部Gitフィルター")
                expect(page.locator("#tree")).to_contain_text("readme.md")
                filter_toggle.click()
                expect(changes_filter).to_be_disabled()
                expect(changes_filter).not_to_be_checked()
            finally:
                git_config("--remove-section", "filter.browser-test")
            page.reload(wait_until="domcontentloaded")
            expect(page.locator("#tree")).not_to_contain_text("readme.md")
            filter_toggle.click()
            expect(changes_filter).to_be_checked()
            folder_query.press("Escape")
            expect(nested_row).to_have_attribute("aria-expanded", "true")
            nested_row.click()
            filter_toggle.click()
            folder_query.fill("modified-leaf")
            expect(page.locator("#tree")).to_contain_text("nested/deep/modified-leaf.txt")
            expect(page.locator("#tree")).not_to_contain_text("test.txt")
            filter_toggle.click()
            check_copied_path(
                page.locator("#tree .tree-entry").filter(has_text="nested/deep/modified-leaf.txt"),
                folder / "nested" / "deep" / "modified-leaf.txt",
            )
            filter_toggle.click()
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("query") == "readme"):
                folder_query.fill("readme")
            expect(page.locator("#tree .tree-entry")).to_have_count(0)
            expect(page.locator("#tree")).not_to_contain_text("この範囲に変更はありません")
            changes_filter.uncheck()
            expect(page.locator("#tree")).to_contain_text("readme.md")
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("query") == "cached.txt"):
                folder_query.fill("cached.txt")
            expect(page.locator("#tree .tree-entry")).to_have_count(0)
            ignore_filter.uncheck()
            expect(page.locator("#tree")).to_contain_text("ignored-cache/cached.txt")
            folder_query.fill("")
            expect(page.locator("#tree")).to_contain_text("node_modules")
            page.evaluate("""() => {
              const tree = document.querySelector("#tree");
              window.staleTreeResult = false;
              new MutationObserver(() => {
                if (tree.textContent.includes("cached.txt")) window.staleTreeResult = true;
              }).observe(tree, {childList: true, subtree: true});
            }""")
            held_queries = []
            def delay_first_tree_query(route):
                body = route.request.post_data_json
                if body.get("op") == "tree-search" and body.get("query") == "cached.txt":
                    held_queries.append(route)
                else:
                    route.continue_()
            page.route(url + "/api", delay_first_tree_query)
            with page.expect_request(lambda request: request.url == url + "/api" and request.post_data_json.get("query") == "cached.txt"):
                folder_query.fill("cached.txt")
            expect(page.locator("#tree .tree-entry")).to_have_count(0)
            folder_query.fill("readme")
            held_queries[0].continue_()
            expect(page.locator("#tree")).to_contain_text("readme.md")
            expect(page.locator("#tree")).not_to_contain_text("cached.txt")
            assert not page.evaluate("window.staleTreeResult"), "Obsolete tree search was rendered"
            page.unroute(url + "/api", delay_first_tree_query)
            folder_query.fill("")
            expect(page.locator("#tree")).to_contain_text("node_modules")
            folder_query.press("Escape")
            expect(filter_panel).to_be_hidden()
            expect(filter_toggle).to_be_focused()
            # Backtab may move through the trigger, then out of the entire filter group.
            filter_toggle.press("Enter")
            expect(folder_query).to_be_focused()
            page.keyboard.press("Shift+Tab")
            expect(filter_toggle).to_be_focused()
            expect(filter_panel).to_be_visible()
            page.keyboard.press("Shift+Tab")
            expect(page.locator("#folder-name")).to_be_focused()
            expect(filter_panel).to_be_hidden()
            expect(filter_toggle).to_have_attribute("aria-expanded", "false")
            expect(page.locator("#tree")).to_contain_text("ignored.skip")
            expect(page.locator("#tree")).to_contain_text("readme.md")
            expect(page.locator("#tree .tree-group:has(> .tree-file) > .tree-children")).to_have_count(0)
            def choose(name):
                page.locator("#tree .tree-entry").filter(has=page.locator("span", has_text=re.compile(f"^{re.escape(name)}$"))).click()
            assert not any("/assets/reading-worker-" in path for path in requested_paths)
            choose("page.html")
            expect(page.locator("#content pre.code")).to_contain_text("<h1>Isolated HTML</h1>")
            expect(page.locator("#content pre.syntax-highlighted .token-tag").first).to_be_visible()
            expect(page.locator("#content iframe, #content img, #content script")).to_have_count(0)
            expect(page.locator("#external")).to_be_visible()
            expect(page.locator("[data-mode=preview]")).to_be_hidden()
            assert any("/assets/reading-worker-" in path for path in requested_paths)
            html_reads = []
            html_opens = []
            def keep_html_loading(route):
                payload = route.request.post_data_json
                if payload.get("op") == "read":
                    html_reads.append(route)
                elif payload.get("op") == "external":
                    html_opens.append(payload)
                    route.fulfill(status=200, content_type="application/json", body='{"ok":true}')
                else:
                    route.continue_()
            page.route(url + "/api", keep_html_loading)
            page.reload()
            expect(page.locator("#content .loading-skeleton")).to_be_visible()
            expect(page.locator("#external")).to_be_enabled()
            page.locator("#external").press("Enter")
            expect(page.locator("#status")).to_have_text("既定のアプリに開くよう依頼しました。")
            assert [item["expectedKind"] for item in html_opens] == ["html"]
            html_reads.pop().continue_()
            page.unroute(url + "/api", keep_html_loading)
            expect(page.locator("#content pre.code")).to_contain_text("<h1>Isolated HTML</h1>")
            choose("hostile.html")
            expect(page.locator("#content pre.code")).to_contain_text("Hostile fixture")
            expect(page.locator("#content iframe, #content script, #content a")).to_have_count(0)
            choose("large.html")
            expect(page.locator("#content .message")).to_have_text("大きすぎるため表示できません（上限 2 MiB）。")
            expect(page.locator("#external")).to_be_visible()
            check_japanese_markdown_typography(page, choose)
            choose("sized-images.md")
            sized = page.frame_locator("iframe.document-preview")
            expect(page.locator("iframe.document-preview")).to_have_attribute("sandbox", "")
            expect(sized.get_by_alt_text("wide")).to_have_count(1)
            saved_viewport = page.viewport_size
            try:
                for viewport_width in (900, 1200):
                    page.set_viewport_size({"width": viewport_width, "height": 650})
                    dimensions = sized.locator("img").evaluate_all("""async images => {
                      await Promise.all(images.map(img => img.decode()));
                      return images.map(img => {
                        const {width, height} = img.getBoundingClientRect();
                        return [width, height];
                      });
                    }""")
                    (width, height), square, flat, zero = dimensions
                    assert 0 < width < 1600 and abs(width - 2 * height) < 1
                    assert square == [80, 80] and flat == [80, 20] and zero == [80, 0]
            finally:
                page.set_viewport_size(saved_viewport)
            choose("allowed.MDOWN")
            frame = page.frame_locator("iframe.document-preview")
            expect(page.locator("iframe.document-preview")).to_have_attribute("sandbox", "")
            expect(frame.locator("details > summary")).to_have_text("Summary")
            expect(frame.locator("details[open] strong")).to_have_text("Inside the details")
            summary = frame.locator("summary")
            # Focus crosses into an opaque, scriptless document. Both searches
            # must dismiss without moving focus back or discarding the query.
            for field, search_popup, trigger in (
                (folder_query, filter_panel, filter_toggle),
                (page.locator("#query"), page.locator("#search-panel"), None),
            ):
                if trigger:
                    trigger.click()
                field.fill("allowed")
                expect(search_popup).to_be_visible()
                summary.click()
                expect(search_popup).to_be_hidden()
                expect(summary).to_be_focused()
                if trigger:
                    expect(search_popup.get_by_role("searchbox", include_hidden=True)).to_have_value("allowed")
                    expect(trigger).to_have_attribute("aria-expanded", "false")
                    trigger.click()
                expect(field).to_have_value("allowed")
                field.fill("")
                field.press("Escape")
            summary.press("Enter")
            expect(frame.locator("details[open]")).to_have_count(0)
            frame.locator("summary").press("Space")
            expect(frame.locator("details[open] kbd")).to_have_text("Esc")
            expect(frame.locator("img")).to_have_attribute("width", "64")
            expect(frame.locator("img")).to_have_attribute("src", re.compile("^data:image/png;base64,"))
            expect(frame.locator("img")).not_to_have_attribute("srcset", re.compile(".+"))
            expect(frame.locator("body")).to_contain_text("<span>Readable as source</span>")
            expect(frame.locator("body")).to_contain_text("Outside（読み込めません）")
            expect(frame.locator("a[href], script, iframe")).to_have_count(0)
            assert frame.locator("code").evaluate("node => node.textContent") == 'const kitty = "🐈";\r\n'
            expect(frame.locator("blockquote pre code")).to_have_css("letter-spacing", "normal")
            assert frame.locator("body").evaluate("node => { try { return parent.document.body ? 'read' : 'empty'; } catch { return 'blocked'; } }") == "blocked"
            assert frame.locator("body").evaluate("(node, origin) => fetch(origin + '/api', {method:'POST'}).then(response => response.status).catch(() => 'blocked')", url) == "blocked"
            assert page.locator("meta[name=ev-session]").get_attribute("content") not in page.locator("iframe.document-preview").get_attribute("srcdoc")
            assert page.evaluate("window.pwned") is None
            # Changing the theme during the first source read must not start another read.
            initial_theme = page.locator("html").get_attribute("data-theme")
            assert initial_theme in ("light", "dark")
            next_theme = "dark" if initial_theme == "light" else "light"
            pending_markdown_reads = []
            def hold_first_markdown_read(route):
                if route.request.post_data_json.get("op") == "read":
                    pending_markdown_reads.append(route)
                    if len(pending_markdown_reads) == 1:
                        return
                route.continue_()
            page.route(url + "/api", hold_first_markdown_read)
            try:
                choose("readme.md")
                expect(page.locator("#content .loading-skeleton")).to_be_visible()
                settings_action("#theme")
                assert len(pending_markdown_reads) == 1
                pending_markdown_reads[0].continue_()
                pending_document = page.frame_locator("iframe.document-preview")
                expect(pending_document.locator("h1")).to_have_text("Safe Markdown")
                expect(pending_document.locator("html")).to_have_attribute("data-theme", next_theme)
                assert len(pending_markdown_reads) == 1
            finally:
                page.unroute(url + "/api", hold_first_markdown_read)
            settings_action("#theme")
            expect(pending_document.locator("html")).to_have_attribute("data-theme", initial_theme)
            held_reads = []
            def hold_preview_read(route):
                if route.request.post_data_json.get("op") == "read":
                    held_reads.append(route)
                else:
                    route.continue_()
            page.route(url + "/api", hold_preview_read)
            page.reload()
            preview = page.locator("#content")
            skeleton = preview.locator(".loading-skeleton")
            expect(preview).to_have_attribute("aria-busy", "true")
            expect(skeleton).to_be_visible()
            expect(skeleton).to_have_attribute("aria-hidden", "true")
            expect(skeleton).to_have_css("animation-name", "none")
            expect(preview).to_have_text("")
            held_reads.pop().continue_()
            page.unroute(url + "/api", hold_preview_read)
            md = page.frame_locator("iframe.document-preview")
            expect(md.locator("h1")).to_have_text("Safe Markdown")
            expect(skeleton).to_have_count(0)
            expect(preview).not_to_have_attribute("aria-busy", "true")
            expect(md.locator("table")).to_contain_text("GFM")
            # Explicit alignment applies to both rows; an unmarked column keeps the browser default.
            assert md.locator("table tr").evaluate_all(
                "rows => rows.map(row => Array.from(row.cells, cell => getComputedStyle(cell).textAlign))"
            ) == [["left", "center", "right", "center"], ["left", "center", "right", "start"]]
            expect(md.locator("td details[open]")).to_contain_text("Ready")
            md.locator("td summary").press("Enter")
            expect(md.locator("td details")).not_to_have_attribute("open", "")
            md.locator("td summary").press("Space")
            expect(md.locator("td details[open]")).to_contain_text("Ready")
            expect(md.locator(".task-check")).to_have_count(2)
            expect(md.get_by_role("list")).to_have_count(1)
            expect(md.get_by_role("listitem")).to_have_count(3)
            expect(md.get_by_role("img", name="完了", exact=True)).to_have_count(1)
            expect(md.get_by_role("img", name="未完了", exact=True)).to_have_count(1)
            assert md.locator("ul > li").evaluate_all(
                "items => items.map(item => getComputedStyle(item).listStyleType)"
            ) == ["none", "none", "disc"]
            expect(md.locator("input")).to_have_count(0)
            expect(md.locator("pre code")).to_contain_text("const readOnly")
            fenced_code = md.locator("pre.syntax-highlighted")
            expect(fenced_code.locator(".token-keyword")).to_have_text("const")
            assert text_contrast_on(fenced_code, ".token-keyword") >= 4.5
            assert any("/assets/reading-worker-" in path for path in requested_paths)
            assert not any("/assets/typescript-" in path for path in requested_paths)
            assert not any("/assets/json-" in path for path in requested_paths)
            settings_action("#theme")
            expect(page.locator("html")).to_have_attribute("data-theme", "dark")
            expect(page.locator("#query")).to_have_css("background-color", "rgb(21, 27, 35)")
            # A separate browser context has no storage from this tab.
            fresh_settings_page = browser.new_page(color_scheme="light")
            fresh_settings_page.goto(url)
            expect(fresh_settings_page.locator("html")).to_have_attribute("data-theme", "dark")
            fresh_settings_page.close()
            expect(page.frame_locator("iframe.document-preview").locator("body")).to_have_css("color", "rgb(240, 246, 252)")
            expect(fenced_code.locator(".token-keyword")).to_have_css("color", "rgb(249, 117, 131)")
            assert text_contrast_on(fenced_code, ".token-keyword") >= 4.5
            check_theme_restore_retry(browser, url, home)
            settings_action("#theme")
            expect(page.frame_locator("iframe.document-preview").locator("body")).to_have_css("color", "rgb(31, 35, 40)")
            check_settings_recovery(browser, url, home)
            for filename, source in fixture.source_files.items():
                file_row = page.locator("#tree .tree-entry").filter(has=page.get_by_text(filename, exact=True))
                icon_kind = "document" if filename.endswith((".md", ".mdown")) else "code"
                expect(file_row.locator(".tree-icon-" + icon_kind)).to_have_count(1)
                choose(filename)
                highlighted = page.locator("#content pre.syntax-highlighted")
                is_python = filename.endswith((".py", ".pyi", ".pyw"))
                is_yaml = filename.endswith((".yaml", ".yml"))
                if is_python or is_yaml:
                    expect(highlighted).to_be_visible()
                page.locator("[data-mode=code]").click()
                expect(highlighted).to_be_visible()
                assert highlighted.evaluate("element => element.textContent") == source + "\r\n"
                assert highlighted.locator("span").count() > 1
                assert highlighted.locator("script, img").count() == 0
                if filename == "sample.tsx":
                    expect(highlighted.locator(".token-type")).to_have_text(["T", "Option"])
                    expect(highlighted.locator(".token-attribute")).to_have_text("value")
                    expect(highlighted.locator(".token-number")).to_have_text("42")
                if filename == "sample.jsx":
                    expect(highlighted.locator(".token-tag")).to_have_text("Button")
                if is_python:
                    check_python_tokens(highlighted)
                if is_yaml:
                    check_yaml_tokens(highlighted)
            choose("sample.py")
            check_css_only_theme_change(page.locator("#content .token-keyword").first, "color")
            choose("language-fences.md")
            page.locator("[data-mode=preview]").click()
            page.emulate_media(forced_colors="active")
            preview_mode = page.locator("[data-mode=preview]")
            code_mode = page.locator("[data-mode=code]")
            expect(preview_mode).to_have_attribute("aria-pressed", "true")
            page.locator("#content").focus()
            expect(preview_mode).to_have_css("outline-width", "1px")
            expect(code_mode).to_have_css("outline-style", "none")
            code_mode.press("Shift+Tab")
            expect(preview_mode).to_be_focused()
            expect(preview_mode).to_have_css("outline-width", "2px")
            page.emulate_media(forced_colors="none")
            language_fences = page.frame_locator("iframe.document-preview")
            expect(language_fences.locator("h1")).to_have_text("Python と YAML")
            fences = language_fences.locator("pre")
            expect(fences).to_have_count(6)
            mixed_display = 'text = "東京 🐈"\nenabled = True\r\n# 覚え書き\n'
            assert fences.all_text_contents() == [
                PYTHON_SOURCE + "\r\n", INCOMPLETE_PYTHON_SOURCE + "\r\n", YAML_SOURCE + "\r\n",
                mixed_display, mixed_display, mixed_display,
            ]
            check_python_tokens(fences.first)
            check_yaml_tokens(fences.nth(2))
            expect(fences.nth(3).locator(".token-literal")).to_have_text("True")
            expect(fences.nth(4).locator("span")).to_have_count(0)
            expect(fences.nth(5).locator("span")).to_have_count(0)
            page.locator("[data-mode=code]").click()
            raw_fences = page.locator("#content pre.syntax-highlighted")
            expect(raw_fences).to_be_visible()
            assert raw_fences.text_content() == re.sub(r"\r(?!\n)", "\n", LANGUAGE_FENCES)
            check_python_tokens(raw_fences)
            check_yaml_tokens(raw_fences, tokyo_line_prefixes=("name: ", "text = "))
            check_extended_highlighting(page, choose, fixture)
            check_pending_highlight(page, choose)
            for filename in ("sample.unknown", "go", "md", "svg"):
                row = page.locator("#tree .tree-entry").filter(has=page.get_by_text(filename, exact=True))
                expect(row.locator(".tree-icon-file")).to_have_count(1)
                choose(filename)
                plain = page.locator("#content pre.code")
                expect(plain).to_be_visible()
                assert plain.text_content() == PYTHON_SOURCE + "\r\n"
                expect(plain.locator("span")).to_have_count(0)
            choose("reference-index.md")
            page.locator("[data-mode=preview]").click()
            reference_index = page.frame_locator("iframe.document-preview")
            expect(reference_index.locator("h1")).to_have_text("Reference index")
            expect(reference_index.locator("p span")).to_have_text("doc-16999")
            choose("oversized.json")
            expect(page.locator("#content pre.code")).to_be_visible()
            expect(page.locator("#content .syntax-highlighted")).to_have_count(0)
            choose("code-fallback.md")
            fallback = page.frame_locator("iframe.document-preview")
            expect(fallback.locator("pre")).to_have_count(2)
            expect(fallback.locator("pre.syntax-highlighted, pre span, script")).to_have_count(0)
            expect(fallback.locator("pre").first).to_contain_text("<script>parent.pwned = true</script>")
            choose("decorated-depth.md")
            expect(page.locator("#content .message")).to_contain_text("原文を表示")
            expect(page.locator("#content pre")).to_contain_text("const x = 1;")
            check_markdown_worker_recovery(page, choose)
            check_mermaid_previews(page, choose, settings_action, url, requested_paths)
            check_pending_diff(page, choose)
            choose("pixel.png")
            pixel = page.locator(".image-preview img")
            expect(pixel).to_be_visible()
            assert pixel.evaluate("async image => { await image.decode(); return [image.naturalWidth, image.naturalHeight]; }") == [1, 1]
            check_css_only_theme_change(page.locator(".image-preview"), "background-image")
            choose("corrupt-raster.png")
            preview = page.locator("#content")
            expect(preview.locator(".message")).to_have_text(
                "画像を表示できません。ファイルの内容または画像形式を確認してください。"
            )
            expect(preview.locator("img")).to_have_count(0)
            choose("empty-raster.png")
            expect(preview.locator(".message")).to_have_text("画像ファイルが空です。")
            expect(page.locator("[data-mode=preview]")).to_be_hidden()
            expect(preview.locator("img")).to_have_count(0)
            expect(page.locator("[data-mode=code]")).to_be_hidden()
            expect(page.locator("[data-mode=diff]")).to_be_disabled()
            expect(preview.locator("pre.code")).to_have_count(0)
            expect(preview.locator(".code-range-gutter")).to_have_count(0)
            pdf_ops = []
            def intercept_pdf(route):
                payload = route.request.post_data_json
                pdf_ops.append(payload)
                if payload.get("op") == "external":
                    route.fulfill(status=200, content_type="application/json", body='{"ok":true}')
                else:
                    route.continue_()
            page.route(url + "/api", intercept_pdf)
            choose("doc.pdf")
            expect(page.locator("#file-name")).to_have_text("doc.pdf")
            expect(page.locator("#external")).to_be_visible()
            expect(page.locator("[data-mode=preview]")).to_be_hidden()
            expect(page.locator("[data-mode=code]")).to_be_hidden()
            expect(page.locator("#content")).to_be_empty()
            assert not any(op.get("op") in ("read", "external") for op in pdf_ops)
            page.locator("#external").press("Enter")
            expect(page.locator("#status")).to_contain_text("既定のアプリ")
            assert [op.get("expectedKind") for op in pdf_ops if op.get("op") == "external"] == ["pdf"]
            page.unroute(url + "/api", intercept_pdf)
            # A slow HTML opener must not disable another file's opener or
            # announce its failure when the PDF is selected.
            pending_opens = {}
            def delay_external(route):
                payload = route.request.post_data_json
                if payload.get("op") == "external":
                    kind = payload["expectedKind"]
                    assert kind not in pending_opens
                    pending_opens[kind] = route
                else:
                    route.continue_()
            page.route(url + "/api", delay_external)
            opener = page.locator("#external")
            choose("page.html")
            with page.expect_request(lambda request: (request.post_data_json or {}).get("expectedKind") == "html"):
                opener.press("Enter")
            expect(opener).to_be_disabled()
            choose("doc.pdf")
            expect(opener).to_be_enabled()
            choose("page.html")
            expect(opener).to_be_disabled()
            choose("doc.pdf")
            with page.expect_request(lambda request: (request.post_data_json or {}).get("expectedKind") == "pdf"):
                opener.press("Enter")
            expect(opener).to_be_disabled()
            old_error = "The previous file's default application is unavailable."
            with page.expect_response(lambda response: (response.request.post_data_json or {}).get("expectedKind") == "html"):
                pending_opens["html"].fulfill(status=503, json={"error": old_error})
            expect(opener).to_be_disabled()
            expect(page.locator("#status")).not_to_contain_text(old_error)
            pending_opens["pdf"].fulfill(status=200, json={"ok": True})
            expect(opener).to_be_enabled()
            expect(page.locator("#status")).to_have_text("既定のアプリに開くよう依頼しました。")
            assert set(pending_opens) == {"html", "pdf"}
            # A newer search result belongs to the user even when the selected PDF did not change.
            query = page.locator("#query")
            for status_code, search_after_open in [(422, False), (200, True), (422, True)]:
                pending_opens.clear()
                with page.expect_request(lambda request: (request.post_data_json or {}).get("expectedKind") == "pdf"):
                    opener.press("Enter")
                expect(opener).to_be_disabled()
                if search_after_open:
                    query.fill(f"missing-external-notice-{status_code}")
                    expect(page.locator("#search-summary")).to_have_text("0件")
                    expect(page.locator("#status")).to_have_text("0件")
                pending_opens["pdf"].fulfill(
                    status=status_code, json={"ok": True} if status_code == 200 else {"error": old_error},
                )
                expect(opener).to_be_enabled()
                expect(page.locator("#status")).to_have_text("0件" if search_after_open else old_error)
                if search_after_open:
                    expect(query).to_be_focused()
                    query.press("Escape")
            page.unroute(url + "/api", delay_external)
            choose("test.txt")
            selected_row = page.locator("#tree .tree-entry.selected")
            expect(selected_row).to_have_attribute("aria-current", "true")
            expect(selected_row.locator(".change-dot")).to_be_visible()
            selected_row.focus()
            active_selection = selected_row.evaluate("(row) => getComputedStyle(row).backgroundColor")
            page.locator("#content").focus()
            inactive_selection = selected_row.evaluate("(row) => getComputedStyle(row).backgroundColor")
            assert active_selection != inactive_selection
            selected_row.focus()
            assert text_contrast_on(selected_row, ".tree-label") >= 4.5
            settings_action("#theme")
            selected_row.focus()
            assert text_contrast_on(selected_row, ".tree-label") >= 4.5
            settings_action("#theme")
            expect(page.locator("html")).to_have_attribute("data-theme", "light")
            page.locator("#content").focus()
            unchanged_row = page.locator("#tree .tree-entry").filter(has=page.locator(".tree-label", has_text="readme.md"))
            unchanged_row.hover()
            hover_background = unchanged_row.evaluate("(row) => getComputedStyle(row).backgroundColor")
            assert hover_background not in (active_selection, inactive_selection)
            # System colors can erase the painted selection background, not the outline.
            page.emulate_media(forced_colors="active")
            expect(selected_row).to_have_css("outline-style", "dashed")
            expect(unchanged_row).to_have_css("outline-style", "none")
            # Forced colors preserve a visible shape, not just an accessible Git label.
            dot = selected_row.locator(".change-dot")
            expect(dot).to_have_css("background-color", selected_row.evaluate("row => getComputedStyle(row).color"))
            assert dot.evaluate("el => getComputedStyle(el).backgroundColor !== getComputedStyle(el.parentElement).backgroundColor")
            expect(unchanged_row.locator(".change-dot")).to_have_count(0)
            page.keyboard.press("Shift+Tab")
            selected_row.focus()
            expect(selected_row).to_have_css("outline-style", "solid")
            page.locator("#content").focus()
            expect(selected_row).to_have_css("outline-style", "dashed")
            page.emulate_media(forced_colors="none")
            expect(selected_row).to_have_css("outline-style", "none")
            page.get_by_role("button", name="差分", exact=True).click()
            page.locator("#stage").select_option("unstaged")
            expect(page.locator(".diff-side").first).to_contain_text("staged")
            expect(page.locator(".diff-side").last).to_contain_text("unstaged")
            check_css_only_theme_change(page.locator(".diff-side").last.locator(".added").first, "background-color")
            check_css_only_theme_change(page.locator(".diff-side").last.locator(".diff-inline").first, "background-color")
            page.locator("#stage").select_option("staged")
            expect(page.locator(".diff-side").first).to_contain_text("before")
            expect(page.locator(".diff-side").last).to_contain_text("staged")
            expect(page.locator("#tree")).to_contain_text("readme.md")
            page.screenshot(path=str(ROOT / ".cache" / "miru-browser.png"))
            # A long unchanged run stays selectable with aligned numbers and blank lines.
            page.locator("[data-mode=code]").click()
            expect(page.locator("#content pre.code")).to_have_text("unstaged")
            unchanged = "line\r\n\r\n" * 2000
            def large_diff(route):
                route.fulfill(json={"before": unchanged + "old", "after": unchanged + "new", "binary": False})
            page.route(url + "/api", large_diff, times=1)
            page.get_by_role("button", name="差分", exact=True).click()
            left, right = page.locator(".diff-side").first, page.locator(".diff-side").last
            expect(right.locator(".added")).to_contain_text("new")
            for side in (left, right):
                blocks = side.locator(".diff-line")
                expect(blocks).to_have_count(3)
                gutter = blocks.first.locator(".line-number")
                assert gutter.text_content().splitlines() == [str(n) for n in range(1, 4001)]
                # Read the source range after the gutter, regardless of its internal markup.
                source = gutter.evaluate("""gutter => {
                    const range = document.createRange();
                    range.selectNodeContents(gutter.parentElement);
                    range.setStartAfter(gutter);
                    return range.toString();
                }""")
                assert source == unchanged.replace("\r\n", "\n")[:-1]
                row_height = blocks.last.bounding_box()["height"]
                assert abs(blocks.first.bounding_box()["height"] - 4000 * row_height) < 1
            assert abs(left.locator(".removed").bounding_box()["y"] - right.locator(".gap").bounding_box()["y"]) < 1
            folder_button = page.locator("#tree .tree-entry").filter(has=page.locator("span", has_text=re.compile("^nested$")))
            expect(folder_button).to_have_attribute("aria-expanded", "false")
            expect(folder_button).to_have_attribute("aria-controls", re.compile("^children-"))
            expect(folder_button.locator("svg.tree-chevron")).to_be_visible()
            expect(folder_button.locator("svg.tree-icon-folder")).to_have_attribute("aria-hidden", "true")
            folder_shape_closed = folder_button.locator(".tree-icon-folder path").get_attribute("d")
            expect(folder_button).to_have_css("height", "24px")
            expect(folder_button).to_have_css("font-size", "13px")
            root_file = page.locator("#tree .tree-entry").filter(has=page.locator(".tree-label", has_text=re.compile("^test.txt$")))
            expect(root_file.locator(".tree-chevron")).to_have_count(0)
            assert root_file.locator(".tree-label").bounding_box()["x"] == folder_button.locator(".tree-label").bounding_box()["x"]
            before_reveal = page.locator("#file-name").text_content()
            file_actions = []
            delayed_reveals = []
            hold_reveal = False
            def capture_file_action(route):
                body = route.request.post_data_json
                if body.get("op") not in ("reveal", "edit", "open-folder"):
                    route.continue_()
                    return
                file_actions.append(body)
                if hold_reveal and body["op"] == "reveal":
                    delayed_reveals.append(route)
                    return
                route.fulfill(status=200, content_type="application/json", body='{"ok":true}')
            page.route(url + "/api", capture_file_action)
            root_file.focus()
            expect(root_file).to_be_focused()
            page.keyboard.press("Shift+F10")
            reveal = page.get_by_role("menuitem", name="ファイルマネージャーで開く")
            copy = page.get_by_role("menuitem", name="パスをコピー", exact=True)
            expect(copy).to_be_focused()
            expect(page.locator("#context-menu")).to_have_attribute("data-keyboard", "")
            expect(reveal).to_have_css("font-size", "13px")
            expect(reveal).to_have_css("font-weight", "500")
            expect(reveal).to_have_css("line-height", "19.5px")
            expect(reveal).to_have_css("height", "32px")
            expect(copy).not_to_have_css("box-shadow", "none")
            edit = page.get_by_role("menuitem", name="ファイルを編集", exact=True)
            page.keyboard.press("ArrowDown")
            expect(reveal).to_be_focused()
            page.keyboard.press("ArrowDown")
            expect(edit).to_be_focused()
            page.keyboard.press("End")
            expect(page.get_by_role("menuitem", name="ファイルを削除")).to_be_focused()
            page.keyboard.press("Home")
            expect(copy).to_be_focused()
            page.keyboard.press("Escape")
            expect(root_file).to_be_focused()
            root_file.click(button="right")
            expect(page.locator("#context-menu")).not_to_have_attribute("data-keyboard", "")
            expect(reveal).to_have_css("outline-style", "none")
            reveal.click()
            expect(page.locator("#context-menu")).to_be_hidden()
            expect(page.locator("#status")).to_have_text("ファイルの場所を表示しました。")
            expect(page.locator("#file-name")).to_have_text(before_reveal)
            root_file.click(button="right")
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("op") == "edit"):
                edit.click()
            expect(page.locator("#context-menu")).to_be_hidden()
            expect(page.locator("#file-name")).to_have_text(before_reveal)
            assert [action["op"] for action in file_actions] == ["reveal", "edit"]
            assert isinstance(file_actions[0]["id"], str) and file_actions[0]["id"] == file_actions[1]["id"]
            expect(page.locator(".file-bar")).not_to_contain_text("ファイルを編集")
            expect(page.locator(".file-bar")).not_to_contain_text("ファイルマネージャーで開く")
            folder_button.click(button="right")
            expect(page.get_by_role("menuitem", name="フォルダ内を全て展開")).to_be_visible()
            expect(edit).to_have_count(0)
            reveal.click()
            expect(page.locator("#status")).to_have_text("ファイルマネージャーでフォルダを表示しました。")
            expect(page.locator("#file-name")).to_have_text(before_reveal)
            expect(page.locator("#folder-name")).to_have_text("workspace")
            page.locator("#folder-name").click(button="right")
            expect(page.get_by_role("menuitem", name="フォルダを削除")).to_have_count(0)
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("op") == "open-folder"):
                reveal.click()
            expect(page.locator("#context-menu")).to_be_hidden()
            assert [action["op"] for action in file_actions] == ["reveal", "edit", "open-folder", "open-folder"]
            assert len({file_actions[0]["id"], file_actions[2]["id"], file_actions[3]["id"]}) == 3
            # An older clipboard result must not erase the latest action's status.
            page.evaluate("""() => {
                const clipboard = navigator.clipboard;
                const write = clipboard.writeText;
                clipboard.writeText = () => new Promise((_resolve, reject) => {
                    window.rejectPreviousPathCopy = reject;
                });
                window.restorePathWriter = () => { clipboard.writeText = write; };
            }""")
            try:
                root_file.press("Shift+F10")
                page.get_by_role("menuitem", name="パスをコピー", exact=True).press("Enter")
                page.wait_for_function("typeof window.rejectPreviousPathCopy === 'function'")
                expect(root_file).to_be_focused()
                root_file.press("Shift+F10")
                reveal.press("Enter")
                expect(page.locator("#status")).to_have_text("ファイルの場所を表示しました。")
                page.evaluate("""async () => {
                    window.rejectPreviousPathCopy(new Error('test rejection'));
                    await Promise.resolve();
                }""")
                expect(page.locator("#status")).to_have_text("ファイルの場所を表示しました。")
                expect(root_file).to_be_focused()
            finally:
                page.evaluate("window.restorePathWriter()")
            # Conversely a file action started first must not replace a newer copy, even on error.
            hold_reveal = True
            for http_status, payload in ((200, '{"ok":true}'), (422, '{"error":"previous reveal failed"}')):
                root_file.press("Shift+F10")
                with page.expect_request(
                    lambda r: r.url == url + "/api" and r.post_data_json.get("op") == "reveal"
                ):
                    reveal.press("Enter")
                check_copied_path(root_file, folder / "test.txt")
                assert len(delayed_reveals) == 1
                with page.expect_response(
                    lambda r: r.url == url + "/api" and r.request.post_data_json.get("op") == "reveal"
                ) as completed:
                    delayed_reveals.pop().fulfill(status=http_status, content_type="application/json", body=payload)
                assert completed.value.body() == payload.encode("utf-8")
                page.evaluate("() => new Promise(requestAnimationFrame)")
                expect(page.locator("#status")).to_have_text("パスをコピーしました。")
            page.unroute(url + "/api", capture_file_action)
            check_copied_path(root_file, folder / "test.txt")
            check_copied_path(folder_button, folder / "nested")
            folder_heading = page.locator("#folder-name")
            expect(folder_heading).to_have_accessible_description(str(folder))
            expect(folder_heading).to_have_attribute("aria-keyshortcuts", "Shift+F10")
            check_copied_path(folder_heading, folder)
            expect(page.locator("#file-name")).to_have_text(before_reveal)
            folder_button.focus()
            page.keyboard.press("Shift+F10")
            expect(page.get_by_role("menuitem", name="パスをコピー")).to_be_focused()
            page.keyboard.press("Escape")
            expect(page.locator("#context-menu")).to_be_hidden()
            expect(folder_button).to_be_focused()
            folder_button.click()
            child_button = page.locator("#tree .tree-entry").filter(has=page.locator("span", has_text=re.compile("^child.txt$")))
            expect(child_button).to_be_visible()
            expect(folder_button).to_have_attribute("aria-expanded", "true")
            folder_button.click()
            expect(child_button).to_be_hidden()
            expect(folder_button).to_have_attribute("aria-expanded", "false")
            expect(page.locator("#folder-name")).to_have_text("workspace")
            folder_button.click()
            expect(child_button).to_be_visible()
            expect(child_button.locator("svg.tree-icon-document")).to_be_visible()
            assert folder_button.locator(".tree-icon-folder path").get_attribute("d") != folder_shape_closed
            assert child_button.locator(".tree-label").bounding_box()["x"] - folder_button.locator(".tree-label").bounding_box()["x"] == 8
            long_row = page.get_by_role("button", name=fixture.long_name, exact=True)
            assert long_row.get_attribute("title") is None
            expect(folder_button).to_have_accessible_name("nested · Gitの変更あり")
            assert folder_button.get_attribute("title") is None
            expect(long_row).to_have_css("height", "24px")
            assert long_row.locator(".tree-label").evaluate("(label) => label.scrollWidth > label.clientWidth")
            assert page.locator("#tree").evaluate("(tree) => tree.scrollWidth <= tree.clientWidth")
            folder_button.click(button="right")
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("op") == "list-batch") as batch:
                page.get_by_role("menuitem", name="フォルダ内を全て展開").click()
            assert len(batch.value.json()["folders"]) == 2
            expect(page.get_by_role("button", name="sibling-note.txt", exact=True)).to_be_visible()
            deep_file = page.locator("#tree .tree-entry").filter(has=page.locator(".tree-label", has_text=re.compile("^deep-preview.txt$")))
            expect(deep_file).to_be_visible()
            deep_file.click()
            expect(deep_file).to_have_attribute("aria-current", "true")
            expect(page.locator("#folder-name")).to_have_text("workspace")
            shortcut = folder_top_button(folder_button)
            expect(shortcut).to_have_attribute("title", "このフォルダをトップにして表示する")
            folder_dot = folder_button.locator(".change-dot")
            changed_file = page.get_by_role("button", name="modified-leaf.txt · Gitの変更あり", exact=True)
            file_dot = changed_file.locator(".change-dot")
            expect(shortcut).to_have_css("opacity", "0")
            expect(folder_dot).to_be_visible()
            expect(file_dot).to_be_visible()
            label = folder_button.locator(".tree-label")
            label_bounds = label.bounding_box()
            label_color = label.evaluate("(element) => getComputedStyle(element).color")
            dot_bounds = folder_dot.bounding_box()
            file_dot_bounds = file_dot.bounding_box()
            assert dot_bounds["x"] == file_dot_bounds["x"]
            folder_button.hover()
            expect(shortcut).to_have_css("opacity", "1")
            expect(folder_dot).to_be_hidden()
            expect(file_dot).to_be_visible()
            top_bounds = shortcut.bounding_box()
            assert top_bounds["width"] == 24
            for axis, dimension in (("x", "width"), ("y", "height")):
                assert top_bounds[axis] + top_bounds[dimension] / 2 == dot_bounds[axis] + dot_bounds[dimension] / 2
            assert label.bounding_box() == label_bounds
            expect(label).to_have_css("color", label_color)
            expect(folder_button).to_have_accessible_name("nested · Gitの変更あり")
            expect(folder_top_button(deep_file)).to_have_count(0)
            deep_folder = page.get_by_role("button", name=re.compile("^deep(?: ·|$)"))
            deep_folder.hover()
            expect(folder_top_button(deep_folder)).to_have_css("opacity", "1")
            expect(shortcut).to_have_css("opacity", "0")
            expect(folder_dot).to_be_visible()
            page.mouse.move(0, 0)
            folder_button.focus()
            page.keyboard.press("Tab")
            expect(shortcut).to_be_focused()
            expect(shortcut).to_have_css("opacity", "1")
            expect(folder_dot).to_be_hidden()
            assert label.bounding_box() == label_bounds
            page.keyboard.press("Enter")
            expect(page.locator("#folder-name")).to_have_text("nested")
            expect(page.locator("#folder-name")).to_be_focused()
            page.locator("#folder-name").click(button="right")
            page.keyboard.press("Escape")
            expect(page.locator("#context-menu")).to_be_hidden()
            page.get_by_role("button", name="親を一段表示", exact=True).click()
            expect(page.locator("#folder-name")).to_have_text("workspace")
            search = page.get_by_role("searchbox", name="ファイルを検索", exact=True)
            expect(search).to_have_attribute("placeholder", "ファイルを検索")
            search.fill("outside-secret")
            expect(page.locator("#status")).to_have_text("0件")
            expect(page.locator("#results")).to_be_hidden()
            with page.expect_response(lambda r: r.url == url + "/api" and r.request.post_data_json.get("query") == "hidden-search"):
                search.fill("hidden-search")
            expect(page.locator("#status")).to_have_text("0件")
            expect(page.locator("#results")).to_be_hidden()
            # Hold an old request. Only the latest query may populate the popup.
            page.evaluate("""() => {
              window.__miruFetch = window.fetch;
              window.fetch = (...args) => {
                if (args[0] === '/api' && JSON.parse(args[1].body).query === 'readme.md')
                  return new Promise((resolve, reject) => {
                    document.body.dataset.searchBlocked = 'true';
                    window.__releaseSearch = () => { window.__miruFetch(...args).then(resolve, reject); };
                  });
                return window.__miruFetch(...args);
              };
            }""")
            search.fill("readme.md")
            expect(page.locator("body")).to_have_attribute("data-search-blocked", "true")
            search_loading = page.locator("#search-loading")
            expect(search_loading).to_be_visible()
            expect(page.locator("#status")).to_have_text("")
            search.fill("child.txt")
            expect(page.locator("#results")).to_be_hidden()
            expect(search_loading).to_be_hidden()
            page.evaluate("window.__releaseSearch()")
            expect(page.locator("#results .result")).to_have_text(f"· {Path('nested') / 'child.txt'}")
            search.press("ArrowDown")
            expect(page.locator("#results .result")).to_be_focused()
            page.keyboard.press("Escape")
            expect(search).to_be_focused()
            expect(search).to_have_value("")
            expect(page.locator("#results")).to_be_hidden()
            # Clicking away while a request is in flight must not reopen the popup.
            page.evaluate("""() => {
              window.fetch = (url, options) => {
                if (url === '/api' && JSON.parse(options.body).query === 'dismissed-search')
                  return new Promise(resolve => {
                    document.body.dataset.searchBlocked = 'dismissed';
                    window.__releaseSearch = () => resolve({ ok: true, json: async () => ({
                      results: [{ id: 'ignored', displayPath: 'dismissed-search.txt', directory: false }],
                      truncated: false
                    }) });
                  });
                return window.__miruFetch(url, options);
              };
            }""")
            search.fill("dismissed-search")
            expect(page.locator("body")).to_have_attribute("data-search-blocked", "dismissed")
            expect(search_loading).to_be_visible()
            page.locator("#folder-name").click()
            page.evaluate("async () => { window.__releaseSearch(); await new Promise(r => setTimeout(r, 0)); }")
            expect(page.locator("#results")).to_be_hidden()
            expect(search_loading).to_be_hidden()
            expect(page.locator("#results .result")).to_have_count(0)
            expect(search).to_have_value("dismissed-search")
            page.evaluate("window.fetch = window.__miruFetch")
            search.dispatch_event("compositionstart")
            search.fill("child.txt")
            page.wait_for_timeout(300)
            expect(page.locator("#results")).to_be_hidden()
            search.dispatch_event("compositionend")
            expect(page.locator("#results .result")).to_have_count(1)
            page.locator("#folder-name").click()
            expect(page.locator("#results")).to_be_hidden()
            search.click()
            expect(page.locator("#results .result")).to_have_count(1)
            page.locator("#results .result").click()
            expect(page.locator("#folder-name")).to_have_text("nested")
            expect(page.locator("#content")).to_contain_text("child file")
            expect(page.locator("#file-name")).to_have_text("child.txt")
            expect(page.locator("#file-name")).to_have_attribute("title", str(folder / "nested" / "child.txt"))
            expect(page.locator("[data-mode=code]")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("#results")).to_be_hidden()
            search.fill("readme.md")
            expect(page.locator("#status")).to_have_text("0件")
            expect(page.locator("#results")).to_be_hidden()
            search.fill("child.txt")
            expect(page.locator("#results .result")).to_have_text("· child.txt")
            search.press("Escape")
            # Re-read an externally replaced file and reload the tab after an external deletion.
            # An untracked file disappears entirely; tracked deletions can remain in Git's tree.
            edited_file = folder / "nested" / "edited-example.txt"
            edited_row = page.locator("#tree").get_by_role(
                "button", name=re.compile(rf"^{re.escape(edited_file.name)}(?:$| · )")
            )
            edited_file.write_text("first version", encoding="utf-8")
            page.reload(wait_until="domcontentloaded")
            expect(edited_row).to_be_visible()
            search.fill("this-workspace-has-no-such-file")
            expect(page.locator("#status")).to_have_text("0件")
            edited_row.press("Enter")
            expect(page.locator("#search-panel")).to_be_hidden()
            expect(page.locator("#content")).to_contain_text("first version")
            expect(page.locator("#status")).to_be_empty()

            # The selected row can outlive an ordinary local file until it is read again.
            edited_file.unlink()
            edited_row.press("Enter")
            failure = "この項目は見つかりません。ページを再読み込みしてください。"
            expect(page.locator("#content .message")).to_have_text(failure)
            expect(page.locator("#status")).to_have_text(failure)
            expect(edited_row).to_be_focused()

            edited_file.write_text("second version", encoding="utf-8")
            edited_row.press("Enter")
            expect(page.locator("#content")).to_contain_text("second version")
            expect(page.locator("#status")).to_be_empty()
            expect(edited_row).to_be_focused()
            page.reload(wait_until="domcontentloaded")
            expect(page.locator("#content")).to_contain_text("second version")
            expect(edited_row).to_have_attribute("aria-current", "true")
            expect(page.locator("#status")).to_have_text("")
            edited_file.unlink()
            page.reload(wait_until="domcontentloaded")
            expect(page.locator("body")).to_have_attribute("aria-busy", "false")
            expect(edited_row).to_have_count(0)
            expect(page.locator("#file-bar")).to_be_hidden()
            expect(page.locator("#content")).to_be_empty()
            page.locator("#tree").get_by_role("button", name="child.txt", exact=True).click()
            expect(page.locator("#content")).to_contain_text("child file")

            check_code_ranges(browser, url, home)
            check_navigation_menus(browser, build, home, env)
            check_settings_during_navigation(browser, build, home, env)
            check_code_location(browser, build, home, env)
            check_content_search(browser, build, home, env)
            check_preview_resources(browser, build, home, env)

            with foreground(build, env, folder, "diff") as diff_url:
                diff_page = browser.new_page()
                diff_page.goto(diff_url)
                expect(diff_page.locator("#tree")).to_contain_text("test.txt")
                expect(diff_page.locator("#tree")).not_to_contain_text("readme.md")
                diff_page.locator("#tree .tree-entry").filter(has_text="test.txt").click()
                expect(diff_page.locator(".diff-side").last).to_contain_text("unstaged")

                # Opening a clean search result leaves diff browsing and reveals it in the tree.
                diff_page.locator("#query").fill("readme.md")
                diff_page.locator("#results").get_by_role(
                    "button", name="· readme.md", exact=True,
                ).click()
                expect(diff_page.locator("#file-name")).to_have_text("readme.md")
                readme_row = diff_page.locator("#tree").get_by_role("button", name="readme.md", exact=True)
                expect(readme_row).to_have_attribute("aria-current", "true")
                expect(diff_page.locator("#changed-only")).not_to_be_checked()
                diff_page.close()
            expect(page.locator(".launcher")).to_have_count(0)
            # Let Playwright deliver late events before checking the listeners.
            page.wait_for_timeout(250)
            assert not requests, f"Preview leaked external traffic: {requests}"
            assert not unexpected_requests, f"Preview attempted cross-origin HTTP requests: {unexpected_requests}"
            assert not sockets, f"Preview opened WebSockets: {sockets}"
            assert not errors, f"Browser errors: {errors}"
            assert (folder / ".git" / "index").read_bytes() == fixture.index_before
            if os.name != "nt":
                with socket.socket() as port_probe:
                    port_probe.bind(("127.0.0.1", 0))
                    fixed_port = port_probe.getsockname()[1]
                resident_env = {**env, "MIRU_RUNTIME_DIR": str(home / "fixed-run"), "MIRU_PORT": str(fixed_port), "MIRU_NO_OPEN": "1"}
                def resident_command(arg):
                    return subprocess.check_output(["node", str(build / "cli.mjs"), str(arg)], env=resident_env, timeout=12, text=True)
                def tab_link(arg):
                    output = resident_command(arg)
                    return re.search(r"http://(?:localhost|127\.0\.0\.1):\d+/#[^\s]+", output).group(0)
                try:
                    one_url, two_url = tab_link(folder), tab_link(home / "loose")
                    fixed = one_url.split("#", 1)[0]
                    assert urlsplit(fixed).port == fixed_port
                    assert fixed == two_url.split("#", 1)[0]
                    assert re.fullmatch(r"grant=[a-f0-9]{64}", urlsplit(one_url).fragment)
                    assert re.fullmatch(r"grant=[a-f0-9]{64}", urlsplit(two_url).fragment)
                    resident_context = browser.new_context()
                    one = resident_context.new_page()
                    two = resident_context.new_page()
                    one.goto(one_url)
                    two.goto(two_url)
                    expect(one.locator("#folder-name")).to_have_text("workspace")
                    expect(two.locator("#folder-name")).to_have_text("loose")
                    assert one.url == two.url == fixed
                    row = one.locator(".folder-heading").bounding_box()
                    filter_toggle_bounds = one.locator(".folder-heading #tree-filter-toggle").bounding_box()
                    expect(one.locator(".folder-heading #refresh")).to_have_count(0)
                    assert abs(filter_toggle_bounds["x"] + filter_toggle_bounds["width"] - row["x"] - row["width"]) <= 8
                    one.locator("#tree .tree-entry").filter(has_text="test.txt").click()
                    expect(one.locator("#content")).to_contain_text("unstaged")
                    one.get_by_role("button", name="絞り込み", exact=True).click()
                    one.get_by_role("checkbox", name="無視ファイルを除外").check()
                    one.reload()
                    expect(one.locator("#tree")).to_contain_text("test.txt")
                    expect(one.locator("#tree")).not_to_contain_text("ignored.skip")
                    expect(one.locator("#content")).to_contain_text("unstaged")
                    expect(one.get_by_role("button", name="絞り込み", exact=True)).to_have_attribute("data-active", "")
                    one.get_by_role("button", name="絞り込み", exact=True).click()
                    expect(one.get_by_role("checkbox", name="無視ファイルを除外")).to_be_checked()
                    expect(two.locator("#folder-name")).to_have_text("loose")
                    two.get_by_role("button", name="絞り込み", exact=True).click()
                    expect(two.get_by_role("checkbox", name="無視ファイルを除外")).not_to_be_checked()
                    blank = resident_context.new_page()
                    blank.goto(fixed)
                    assert not blank.locator('meta[name="ev-session"]').get_attribute("content")
                    unauthenticated = blank.request.post(fixed + "api", headers={"Origin": fixed.rstrip("/")}, data={"op":"state"})
                    assert unauthenticated.status == 403
                    reused_grant = blank.request.post(fixed + "api", headers={
                        "Origin": fixed.rstrip("/"),
                        "X-EV-Session": re.search(r"(?:#|&)grant=([a-f0-9]{64})(?:&|$)", one_url).group(1),
                    }, data={"op":"connect"})
                    assert reused_grant.status == 403
                    resident_context.close()
                finally:
                    resident_command("stop")
            browser.close()
        print("PASS: real Chromium previews, no external traffic, explicit PDF opening, diffs, tree, file operations, search, context menus, unchanged index")
