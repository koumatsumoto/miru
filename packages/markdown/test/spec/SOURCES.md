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

The full-dialect test runs every example with the same GFM options as Miru.
The eight entries in [gfm-extension-interactions.json](gfm-extension-interactions.json)
record exact outputs for core examples affected by the extensions. In examples
140, 141, 142, 145 and 147, tag filtering escapes the opening angle bracket of
`script` or `style` tags. Miru displays those tags as text. In examples 617,
620 and 621, extended autolinks recognize a bare URL or email address. Miru
displays the label without navigation. The tests also check each of these
examples against its published output with only the affected extension disabled.
For mandatory examples 617, 620 and 621, acceptance requires both exact
comparisons. The published HTML verifies the core autolink rule with that one
extension disabled. The separately recorded HTML verifies how the extension
changes the same input with Miru's full GFM settings. All other mandatory
examples must match the published HTML under the full dialect.
