# Runtime Markdown character tables

- [WHATWG named character references](https://html.spec.whatwg.org/entities.json)
  SHA-256 d741d877ac77c4194c4ad526b5b4a19aef8dfe411ab840a466891cdbb9f362e6.
  Only names with semicolons and their character values are retained.
  The HTML Standard is maintained by the WHATWG under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Unicode 17.0.0 CaseFolding](https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt)
  SHA-256 ff8d8fefbf123574205085d6714c36149eb946d717a0c585c27f0f4ef58c4183.
  The table retains common and full mappings. See the accompanying Unicode license.

To regenerate, save the sources as `entities.json` and `CaseFolding.txt`. Put
these and the two [conformance inputs](https://github.com/koumatsumoto/miru/blob/main/packages/markdown/test/spec/SOURCES.md)
in one directory.
The generator verifies all four SHA-256 hashes when you run
`node scripts/generate-markdown-data.ts <source-directory>`: it updates
both the runtime and conformance JSON files.
