#!/usr/bin/env python3
"""Generate Markdown tables and conformance fixtures from locally downloaded sources."""
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys


# The exact upstream snapshots cited in the runtime and conformance SOURCES.md files.
SOURCE_SHA256 = {
    "commonmark.json": "d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20",
    "gfm.html": "b153d814fdfc8624bb6da7449162c1cd707a637f7d1c1b636eb44b9cf63fa220",
    "entities.json": "d741d877ac77c4194c4ad526b5b4a19aef8dfe411ab840a466891cdbb9f362e6",
    "CaseFolding.txt": "ff8d8fefbf123574205085d6714c36149eb946d717a0c585c27f0f4ef58c4183",
}


def read_sources(directory):
    contents = {}
    for name, expected in SOURCE_SHA256.items():
        data = (directory / name).read_bytes()
        actual = hashlib.sha256(data).hexdigest()
        if actual != expected:
            raise ValueError(f"{name}: expected SHA-256 {expected}, got {actual}")
        contents[name] = data
    return contents


class GfmExamples(HTMLParser):
    def __init__(self):
        super().__init__()
        self.heading = self.heading_tag = self.title = ""
        self.field = None
        self.depth = 0
        self.records = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if re.fullmatch(r"h[1-6]", tag):
            self.heading_tag, self.title = tag, ""
        if tag == "div":
            if self.depth:
                self.depth += 1
            elif attributes.get("class") == "example":
                self.depth = 1
                number = int(attributes["id"].removeprefix("example-"))
                self.records.append({"example": number, "section": self.heading})
        if self.depth and tag == "code":
            self.field = {"language-markdown": "markdown", "language-html": "html"}.get(
                attributes.get("class")
            )
            if self.field:
                self.records[-1][self.field] = ""

    def handle_data(self, text):
        if self.heading_tag:
            self.title += text
        if self.field:
            self.records[-1][self.field] += text.replace("→", "\t")

    def handle_endtag(self, tag):
        if tag == self.heading_tag:
            self.heading = re.sub(r"^[\d.]+\s*", "", " ".join(self.title.split()))
            self.heading_tag = ""
        if tag == "code":
            self.field = None
        if tag == "div" and self.depth:
            self.depth -= 1


def main(directory):
    root = Path(__file__).resolve().parents[1] / "packages" / "markdown"
    contents = read_sources(directory)
    commonmark = json.loads(contents["commonmark.json"])
    gfm = GfmExamples()
    gfm.feed(contents["gfm.html"].decode())
    if [item["example"] for item in commonmark] != list(range(1, 653)):
        raise ValueError("Expected CommonMark examples 1 through 652 in commonmark.json.")
    if [item["example"] for item in gfm.records] != list(range(1, 678)):
        raise ValueError("Expected GFM examples 1 through 677 in gfm.html.")
    if not all(set(item) == {"example", "section", "markdown", "html"} for item in gfm.records):
        raise ValueError("GFM examples must contain example, section, markdown, and html.")

    entities = {name[1:-1]: v["characters"] for name, v in json.loads(contents["entities.json"]).items()
                if name.endswith(";")}
    folds = {}
    for line in contents["CaseFolding.txt"].decode().splitlines():
        fields = line.partition("#")[0].strip().split(";")
        if len(fields) >= 3 and fields[1].strip() in {"C", "F"}:
            folds[chr(int(fields[0], 16))] = "".join(chr(int(cp, 16)) for cp in fields[2].split())

    datasets = (
        ("test/spec/commonmark.json", commonmark, False),
        ("test/spec/gfm.json", gfm.records, False),
        ("src/data/entities.json", entities, True),
        ("src/data/folds.json", folds, True),
    )
    # Encode every output before replacing any of the pinned files.
    outputs = [
        (root / name, (json.dumps(data, ensure_ascii=ascii_only, indent=2) + "\n").encode("utf-8"))
        for name, data, ascii_only in datasets
    ]
    for file, payload in outputs:
        file.write_bytes(payload)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: generate-markdown-data.py <source-directory>")
    main(Path(sys.argv[1]))
