# Markdown の適合試験データ

CommonMark 0.31.2 と GitHub Flavored Markdown 0.29-gfm の仕様書は [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) で提供されている。CommonMark 仕様書の著者は John MacFarlane。GitHub の GFM 仕様書は CommonMark を基にしている。

| 取得元                                                                    | SHA-256                                                          |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [CommonMark 0.31.2 の JSON](https://spec.commonmark.org/0.31.2/spec.json) | d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20 |
| [GFM 0.29-gfm の公開 HTML](https://github.github.com/gfm/)                | b153d814fdfc8624bb6da7449162c1cd707a637f7d1c1b636eb44b9cf63fa220 |

GFM のデータには、公開仕様の番号付き例を収録し、タブを表す記号は実際のタブに戻している。タグのフィルターや自動リンクが CommonMark の例に影響する場合は、[補足例](gfm-extension-interactions.json)を使う。[適合試験](../conformance.test.ts)では、GFM の拡張を使う場合と使わない場合をそれぞれ確認できる。これらのデータはソースのテストに使い、実行時の配布物には含めない。

## 文字データと試験データの生成

取得した仕様ファイルを `commonmark.json` と `gfm.html`、[文字データの原本](../../src/data/SOURCES.md)を `entities.json` と `CaseFolding.txt` として、すべて同じディレクトリに置く。リポジトリのルートで次を実行する。

```sh
node scripts/generate-markdown-data.ts <原本のディレクトリ>
```

スクリプトは4ファイルの SHA-256 を照合し、実行時の文字データと適合試験データの JSON を更新する。
