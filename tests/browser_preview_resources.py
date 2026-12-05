"""Exercise local preview budgets and same-name images through the bundled viewer."""

from base64 import b64encode
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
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
                check_preview_status(page, url, entry)
                assert not remote, remote
            finally:
                page.close()
