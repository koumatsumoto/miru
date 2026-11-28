#!/usr/bin/env python3
"""Generate Markdown tables and conformance fixtures from locally downloaded sources."""
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys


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
    files = ["commonmark.json", "gfm.html", "entities.json", "CaseFolding.txt"]
    contents = {file: (directory / file).read_bytes() for file in files}
    commonmark = json.loads(contents["commonmark.json"])
    gfm = GfmExamples()
    gfm.feed(contents["gfm.html"].decode())
    assert [item["example"] for item in commonmark] == list(range(1, 653))
    assert [item["example"] for item in gfm.records] == list(range(1, 678))
    assert all(set(item) == {"example", "section", "markdown", "html"} for item in gfm.records)
    for name, examples in [("commonmark", commonmark), ("gfm", gfm.records)]:
        (root / "test/spec" / (name + ".json")).write_text(
            json.dumps(examples, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )

    entities = {name[1:-1]: v["characters"] for name, v in json.loads(contents["entities.json"]).items()
                if name.endswith(";")}
    folds = {}
    for line in contents["CaseFolding.txt"].decode().splitlines():
        fields = line.partition("#")[0].strip().split(";")
        if len(fields) >= 3 and fields[1].strip() in {"C", "F"}:
            folds[chr(int(fields[0], 16))] = "".join(chr(int(cp, 16)) for cp in fields[2].split())
    for name, data in [("entities", entities), ("folds", folds)]:
        (root / "src/data" / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=True, indent=2) + "\n", encoding="utf-8"
        )
    for name, value in contents.items():
        print(hashlib.sha256(value).hexdigest(), name)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
