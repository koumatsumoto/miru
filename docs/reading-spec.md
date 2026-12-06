# Miruの振る舞いを読む

閲覧仕様の正本はテストコードです。例の入力と期待値を一緒に読みます。
対応しない入力をどう扱うかも、成功例と同じ場所にあります。

| 知りたいこと                                   | テスト                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ライブラリをつないだ言語選択・原文区間         | [言語登録](../tests/highlight-dispatch.test.ts)・[原文位置](../tests/reading-pipeline.test.ts)・[ライブラリの独立利用](../tests/library-consumer.test.ts)                                                                                                   |
| 実画面での色付け・原文への退避                 | [原文と DOM](../tests/token-dom.test.ts)・[プレビューと原文の切替](../tests/browser-node/preview.test.mjs)                                                                                                                                                  |
| JavaScript / TypeScript / JSX の字句           | [式・文・宣言](../packages/highlight/test/expressions.test.ts)                                                                                                                                                                                              |
| Python / YAML 固有の字句                       | [Python](../packages/highlight/test/python.test.ts)・[YAML](../packages/highlight/test/yaml.test.ts)                                                                                                                                                        |
| C#のリテラル・補間・指令                       | [C#の字句](../packages/highlight/test/csharp.test.ts)                                                                                                                                                                                                       |
| 設定ファイル・Git規則・dotenv                  | [設定形式](../packages/highlight/test/configuration.test.ts)                                                                                                                                                                                                |
| Shell・SQLite・CSV/TSV の原文                  | [Shell](../packages/highlight/test/shell.test.ts)・[SQLite](../packages/highlight/test/sql.test.ts)・[CSV/TSV](../packages/highlight/test/delimited.test.ts)                                                                                                |
| HTML / XML / CSS の原文の色付け                | [マークアップ](../packages/highlight/test/markup-source-highlighting.test.ts)                                                                                                                                                                               |
| Markdownの構造、フェンスと元の区間             | [文書構造](../packages/markdown/test/document-reading-behavior.test.ts)・[原文位置](../packages/markdown/test/ranges.test.ts)・[フェンス](../packages/highlight-markdown/test/markdown.test.ts)                                                             |
| Mermaidの構文・配置・画像化                    | [図の共通契約](../packages/diagram/test/diagram-behavior.test.ts)・[図種ごとの構文と配置](../packages/diagram/test/)                                                                                                                                        |
| 改行を残す差分とGitの表示                      | [行差分](../packages/diff/test/line-comparison.test.ts)・[Gitからの取得](../tests/git.test.ts)・[差分の画面](../tests/diff-view.test.ts)                                                                                                                    |
| コードの行指定・範囲選択・コピー               | [行指定・範囲コピーと再表示](../tests/browser-node/ranges.test.mjs)                                                                                                                                                                                         |
| ファイルの表示モードと差分の切り替え           | [表示モード](../tests/browser-node/preview.test.mjs)・[差分表示の移動](../tests/browser-node/search-diff.test.mjs)                                                                                                                                          |
| 左右ペインの見出し・スクロール                 | [長いファイル名と閲覧ペインのスクロール](../tests/browser-node/navigation.test.mjs)                                                                                                                                                                         |
| Explorer の表示・操作と読み取り範囲            | [ツリーの段階読み込み](../tests/tree-progressive.test.ts)・[管理フォルダと Git の無視対象](../tests/browser-node/search-diff.test.mjs)・[ファイル操作](../tests/viewer-operations.test.ts)・[追加と削除](../tests/browser-node/explorer-mutations.test.mjs) |
| ファイル名・全文検索の切替、読み取り範囲と結果 | [ツリーの検索](../tests/tree-search.test.ts)・[サーバーの全文検索](../tests/content-search.test.ts)・[検索の実画面](../tests/browser-node/search-diff.test.mjs)                                                                                             |

Explorer の作成・削除を HTTP と実ファイルで確認する場合は[操作テスト](../tests/server-entry-mutations.test.ts)を参照します。

Explorer の一括展開を打ち切った際の結果と再試行は、[ワークスペース](../tests/workspace.test.ts)と[ツリーの検索](../tests/tree-search.test.ts)を参照します。

CommonMark/GFM の公開仕様例と拡張による違いは[適合テスト](../packages/markdown/test/conformance.test.ts)で確認できます。
文字データの原典チェックサムと GFM 仕様例の抽出は[生成テスト](../tests/generate-markdown-data.test.ts)で確認できます。

設計意図と責務は [アーキテクチャ](architecture.md)、操作は [README](../README.md) を参照します。

振る舞いを変えるときは、利用者に見える結果をテストの名前と期待値に置きます。
実装手順を公開結果の代わりに固定せず、同じ約束を文書の別表に複製しません。

実行手順とブラウザー試験の前提は [README の検証手順](../README.md#development-and-verification) を参照します。
