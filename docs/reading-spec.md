# Miru の閲覧テスト索引

振る舞いの正本はテストコードです。知りたい操作から、入力と期待する結果を確認できます。

## ファイルを探して読む

- **ツリーを開く・移動する：** [段階読み込み](../tests/tree-progressive.test.ts)、[一括展開の打ち切りと再試行](../tests/workspace.test.ts)、[ツリーの絞り込み](../tests/tree-search.test.ts)、[ペイン・テーマとキーボード操作](../tests/browser-node/navigation.test.mjs)。
- **ファイル名・本文から開く：** [ヘッダーの検索](../tests/header-search.test.ts)、[全文検索の範囲](../tests/content-search.test.ts)、[切り替え・依存フォルダと無視対象・該当行への移動](../tests/browser-node/search.test.mjs)。
- **原文と表示を切り替える：** [再試行と切り替え](../tests/file-pane.test.ts)、[原文と DOM](../tests/token-dom.test.ts)、[表示モード・プレビュー資源・読めない場合の表示](../tests/browser-node/preview.test.mjs)、[行指定・範囲コピーと再表示](../tests/browser-node/ranges.test.mjs)。
- **作成・削除する：** [実画面](../tests/browser-node/explorer-mutations.test.mjs)、[アプリの操作](../tests/viewer-operations.test.ts)、[HTTP と実ファイル](../tests/server-entry-mutations.test.ts)。

## 内容の表示を調べる

- **ソースの色付け：** [言語選択](../tests/highlight-dispatch.test.ts)、[原文位置](../tests/reading-pipeline.test.ts)、[ライブラリの独立利用](../tests/library-consumer.test.ts)。
  - [JavaScript／TypeScript／JSX](../packages/highlight/test/expressions.test.ts)、[Python](../packages/highlight/test/python.test.ts)、[YAML](../packages/highlight/test/yaml.test.ts)、[C#](../packages/highlight/test/csharp.test.ts)
  - [設定・Git の規則・dotenv](../packages/highlight/test/configuration.test.ts)、[Shell](../packages/highlight/test/shell.test.ts)、[SQLite](../packages/highlight/test/sql.test.ts)、[CSV／TSV](../packages/highlight/test/delimited.test.ts)、[HTML／XML／CSS](../packages/highlight/test/markup-source-highlighting.test.ts)
- **Markdown を読む：** [文書構造](../packages/markdown/test/document-reading-behavior.test.ts)、[原文位置](../packages/markdown/test/ranges.test.ts)、[コードフェンス](../packages/highlight-markdown/test/markdown.test.ts)、[CommonMark／GFM の適合](../packages/markdown/test/conformance.test.ts)、[文字データと仕様例の生成](../tests/generate-markdown-data.test.ts)。
- **Mermaid を表示する：** [図の共通契約](../packages/diagram/test/diagram-behavior.test.ts)、[図種ごとの構文・配置・描画](../packages/diagram/test/)。
- **変更を確認する：** [原文と改行を残す行比較](../packages/diff/test/line-comparison.test.ts)、[Git からの取得](../tests/git.test.ts)、[差分の表示](../tests/diff-view.test.ts)、[実画面のステージ切替・削除・復元](../tests/browser-node/diff.test.mjs)。

## 起動・隔離・配布を確かめる

- **起動・復元・終了：** [CLI の行指定とモード](../tests/cli-arguments.test.ts)、[ブラウザーの復元と終了](../tests/browser-node/runtime.test.mjs)、[終了時の書き込み](../tests/foreground-file-change-shutdown.test.ts)、[常駐とタブの継続](../tests/acceptance/daemon-smoke.mjs)。
- **読み取りの境界：** [HTTP・認証・タブ間分離・原文の扱い](../tests/server.test.ts)、[読み取り中の保存と上限](../tests/bounded-read.test.ts)、[プレビューの資源と隔離](../tests/browser-node/preview.test.mjs)。
- **配布・更新：** [配布物のオフライン導入と削除](../tests/acceptance/pack-smoke.mjs)、[起動に必要な配信ファイル](../tests/viewer-bundle.test.ts)、[世代の切り替えと復旧](../tests/local-update.test.ts)、[上流からの更新](../tests/upstream-update.test.ts)。

テストの実行方法と実機での確認項目は[開発ガイド](../AGENTS.md#検証する)にまとめています。
