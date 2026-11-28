# Markdown conformance fixtures

The CommonMark 0.31.2 and GitHub Flavored Markdown 0.29-gfm specifications are
licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
CommonMark specification by John MacFarlane. GitHub's formal GFM specification
is based on CommonMark. The GFM fixtures extract the numbered published examples
and restore the visible tab marker to a literal tab. These fixtures ship with the
source tests.

| Source                                                                 | SHA-256                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [CommonMark 0.31.2 JSON](https://spec.commonmark.org/0.31.2/spec.json) | d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20 |
| [GFM 0.29-gfm published HTML](https://github.github.com/gfm/)          | b153d814fdfc8624bb6da7449162c1cd707a637f7d1c1b636eb44b9cf63fa220 |

Run `python3 scripts/generate-markdown-data.py <source-directory>` with these
files saved as `commonmark.json` and `gfm.html`, and the runtime tables' source
files described in [the data notice](../../src/data/SOURCES.md).
