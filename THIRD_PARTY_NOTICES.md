# Third-party notices

Miru bundles jsdiff (BSD-3-Clause) and Mermaid Tiny (MIT). Mermaid Tiny 12.3.0
includes Marked 16.3.0 (MIT), DOMPurify 3.4.17 (Apache-2.0 or MPL-2.0), and
lodash-es 4.18.1 (MIT). DOMPurify's distributed code also embeds a Babel
regenerator-runtime helper (MIT). Their licenses are in `dist/THIRD_PARTY_LICENSES.txt`.
See the [Mermaid 12.3.0 lockfile](https://github.com/mermaid-js/mermaid/blob/mermaid%4012.3.0/pnpm-lock.yaml),
the [Lodash 4.18.1 license](https://github.com/lodash/lodash/blob/4.18.1/LICENSE),
and the [Babel helpers 7.29.10 license](https://github.com/babel/babel/blob/v7.29.10/packages/babel-helpers/LICENSE).

The Markdown parser uses character data from the WHATWG HTML Standard and Unicode.
Their provenance, license information, and the full licenses for the bundled
npm packages are included in `dist/THIRD_PARTY_LICENSES.txt`.
The CommonMark and GFM conformance fixtures carry their attribution in the
[source tests](packages/markdown/test/spec/SOURCES.md).
