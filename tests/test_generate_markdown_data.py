"""Offline checks for the maintainer's Markdown regeneration script."""
import hashlib
import re
import subprocess
import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


root = Path(__file__).resolve().parents[1]
spec = spec_from_file_location("generator", root / "scripts/generate-markdown-data.py")
generator = module_from_spec(spec)
spec.loader.exec_module(generator)


class MarkdownSourceTests(unittest.TestCase):
    def test_all_four_source_hashes_match_the_documented_snapshots(self):
        for directory, snapshots in [
            ("src/data", {
                "entities.json": "https://html.spec.whatwg.org/entities.json",
                "CaseFolding.txt": "https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt",
            }),
            ("test/spec", {
                "commonmark.json": "https://spec.commonmark.org/0.31.2/spec.json",
                "gfm.html": "https://github.github.com/gfm/",
            }),
        ]:
            source = (root / "packages/markdown" / directory / "SOURCES.md").read_text(encoding="utf-8")
            for name, url in snapshots.items():
                with self.subTest(name=name):
                    # A digest belongs to its own linked entry, not just the same document.
                    link = re.escape("](" + url + ")")
                    separator = r"(?:\s*\|\s*|\s+SHA-256\s+)"
                    self.assertRegex(source, link + separator + generator.SOURCE_SHA256[name] + r"\b")
        self.assertEqual(len(generator.SOURCE_SHA256), 4)

    def test_cli_requires_one_local_input_directory_before_reading_sources(self):
        for args in ([], ["missing-input", "unexpected-output"]):
            with self.subTest(args=args):
                result = subprocess.run(
                    [sys.executable, generator.__file__, *args], capture_output=True, text=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr.strip(), "Usage: generate-markdown-data.py <source-directory>")

    def test_valid_bytes_are_returned_and_any_mismatch_stops_before_generation(self):
        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            sources = {name: name.encode() + b"\r\n" for name in generator.SOURCE_SHA256}
            hashes = {name: hashlib.sha256(data).hexdigest() for name, data in sources.items()}
            for name, data in sources.items():
                (directory / name).write_bytes(data)
            with patch.dict(generator.SOURCE_SHA256, hashes, clear=True):
                self.assertEqual(generator.read_sources(directory), sources)
                for name, data in sources.items():
                    with self.subTest(name=name):
                        (directory / name).write_bytes(data.replace(b"\r\n", b"\n"))
                        with self.assertRaisesRegex(ValueError, f"{name}: expected SHA-256"):
                            generator.main(directory)
                        (directory / name).write_bytes(data)


if __name__ == "__main__":
    unittest.main()
