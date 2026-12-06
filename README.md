# Miru

Miru は、パソコンのブラウザーで**手元のファイルを素早く安全に読む**ためのツールです。エディターや Git リポジトリがなくても、ファイルやフォルダを開けます。差分表示は、変更を確かめたいときに使います。

閲覧中の外部通信と実行時の npm 依存はありません。Markdown、構文の色付け、差分、図の表示は端末内で処理します。明示的な `miru update` と、利用者が起動した外部アプリは対象外です。

<a id="quick-start-browser-viewer"></a>

## はじめる

Node.js **24.11 以降の 24 系、または 26 以降**と npm が必要です。差分確認や GitHub からの更新には、PATH に Git が必要です。スマートフォンのブラウザーはサポートしていません。

ソースを取得したら、リポジトリの直下で一度ビルドします。配布ファイルから入れる場合は[配布と削除](#distribution)を参照してください。

```sh
npm ci --include=dev --include=optional --ignore-scripts
npm run build
```

**WSL・Linux・macOS** では、ビルドしたリポジトリで `npm link` を実行すると `miru` が使えます。システムサービスは入りません。リンクを作らない場合は、実際のビルド先を指定して `node /path/to/miru/dist/cli.mjs` を使います。

```sh
npm link
miru .               # 今いるフォルダを開く
miru notes.md        # ファイルを開く
miru diff            # 今いるフォルダの変更を確認する
miru server          # 常駐サーバーを起動する（任意）
miru status          # 常駐状態を確認する
miru stop            # 常駐を停止する
```

最初の `miru <path>` でサーバーが起動します。既定のアドレスは `http://127.0.0.1:41783/`。同じアドレスでも閲覧場所はタブごとに独立し、ターミナルを閉じても、ログアウトや WSL の停止までは使えます。ポートを変更するときは停止してから `MIRU_PORT`（1024–65535）を指定します。既に動いているポートを別の端末で使うときは未指定にします。

**ネイティブ Windows** は PowerShell で手元の Windows ファイルを開きます。WSL 内のファイルは WSL から Linux パスで開けます。Windows 側へコピーする必要はありません。

```powershell
node .\dist\cli.mjs --foreground 'C:\Projects\My notes\README.md'
```

`--foreground` は Ctrl+C で終了します。ブラウザーが開かないときは `MIRU_NO_OPEN=1`（旧名 `EV_NO_OPEN=1` も可）で表示されたアドレスを開きます。常駐の起動リンクは一度限りなので共有しないでください。アドレスは書き換えず、前面起動では `localhost`、常駐では `127.0.0.1` を使います。コマンド名と同名のファイルは `miru -- update` のように区別します。

<a id="viewing"></a>
<a id="find-a-file"></a>

## ファイルを探す

`miru` はホーム、`miru .` は現在のフォルダを開きます。ツリーでファイルを選ぶだけでは、閲覧範囲の起点（以下、トップ）は変わりません。フォルダの行末ボタンでトップを移動し、↑で親へ戻れます。左の絞り込みはツリーの表示だけを変えます。既定では `.git` を隠し、`node_modules` は表示します。

ヘッダー検索は現在のトップから探します。2文字以上入力し、↓で候補へ移動、Escapeで検索語を消します。フォルダの候補はそのフォルダを、ファイルの候補はその親をトップにして開きます。

- **ファイル名**：入力中に名前・相対パスを検索します。本文は読みません。シンボリックリンクと `.git` は対象外です。親からは依存フォルダの中を探さず、そのフォルダをトップにすれば名前検索できます。
- **全文**：選んだときだけ本文を読み、候補から該当行を開きます。検索語を変えると **ファイル名** に戻ります。通常のフォルダでは Git は不要ですが、Git 作業ツリーの全文検索には必要です。無視設定で除外された未追跡ファイル、依存フォルダ、シンボリックリンク、バイナリ、`.env`・`.dev.vars` 系は検索しません。

全文検索に索引はありません。512 KiB を超えるファイルは読み飛ばします。途中までの結果が出たら絞り込んでください。名前検索は最大100件・30,000項目・約1.8秒、全文検索は最大150行・10,000項目・64 MiBで、約2秒を過ぎると新たな読み取りを始めません。

<a id="read-and-share-lines"></a>

## 原文を読む・行を共有する

読める形式に応じて **プレビュー**・**コード**・**差分** が使えます。Markdown はプレビューとコード、ラスター画像はプレビューで読めます。HTML や SVG を含む UTF-8 のテキストは原文を表示します。本文と個々のプレビュー資源の上限は 2 MiB。対応していない構文や上限を超える色付けでは、原文をそのまま表示します。

行番号をクリックすると1行、ドラッグまたは Shift+クリックで範囲を選べます。行番号を右クリックし、**行のパスをコピー** で位置を、**行の内容をコピー** で改行や空白を含む原文を取得します。

```sh
miru src/example.ts:42
miru 'notes/meeting memo.txt:42-48'
```

コピーされるパスは **閲覧トップからの相対パス** です。たとえば `miru src` の画面で `example.ts:42` をコピーしたら、`src` を作業ディレクトリにして開きます。別の人や AI に渡すときもトップを添えると、同名ファイルを取り違えません。1文字の名前は `./a:42` としてコピーします。POSIX で `name:42` という実ファイルを開くなら `miru -- 'name:42'` とします。

Markdown プレビューは表やタスク一覧に対応します。リンクは無効で、生の HTML は `details`・`summary`・`br`・`kbd` とトップ内のラスター画像に限定します。画像は同じものの再掲も含め、1文書40箇所まで表示します。プレビューできないときも、読み込めた原文は **コード** で確認できます。構文ごとの対応と退避動作は[テストの案内](https://github.com/koumatsumoto/miru/blob/main/docs/reading-spec.md)にまとめています。

<a id="offline-diagrams"></a>

### Mermaid の図

フローチャート、シーケンス図、ER 図、クラス図、状態図、円グラフ、タイムラインの閲覧に対応します。スタイル、リンク、設定は適用しません。描画対象は1文書につき先頭の8個までで、描けない場合は記法を原文で読めます。

````markdown
```mermaid
flowchart LR
  A[開始] --> B[確認]
```
````

<a id="review-changes"></a>

### 差分を確認する

`miru diff` は現在のフォルダ以下の変更だけを開きます。Windows のビルド済みチェックアウトでは `node .\dist\cli.mjs --foreground diff` を使えます。

**unstaged** はインデックスから作業ツリー、**staged** は HEAD からインデックスの比較です。削除されたファイルも Git の差分で読めます。通常の一覧を優先し、Git の状態が取得できない場合でもファイルは読めます。選んだステージを読めなければ、読める別のステージを使います。未追跡のファイルやトップの外から移動したファイルは追加として表示し、トップ外の原文は読みません。Miru はステージ・コミットを行わず、元の改行も書き換えません。

差分から原文へ戻ると、外部で保存された変更も読み直します。同じファイルのコードに戻ると元の位置・選択範囲が復元されます。読み直せないときは、読める差分と理由を表示します。

<a id="file-actions-and-settings"></a>

### ファイル操作と設定

ツリーや見出しを右クリックするか、Shift+F10 でメニューを開きます。パスのコピー、ファイルマネージャーで表示、作成・削除ができます。フォルダの削除は確認が必要です。対象はフォルダ自体を含め最大10万項目とし、内部のシンボリックリンクはたどりません。トップや Git の管理情報を含むフォルダは保護されます。

**ファイルを編集** は Windows／WSL で Notepad、macOS で TextEdit に引き渡します。ネイティブ Linux ではパスをコピーしてエディターで開きます。Linux でファイルマネージャーを利用するには `gdbus` と `FileManager1` 対応のデスクトップ環境が必要です。HTML と PDF は **既定のアプリで開く** から明示的に渡せます。Miru 自体は PDF の本文を読みません。

仕切りはドラッグまたは矢印キーで動かせます。テーマは左下の設定で変え、閲覧中のファイルとは別の `~/.miru/settings.json` に保存します。右下にバージョンと、取得できる場合はビルドの識別子が出ます。外部で保存した変更は、同じファイルを選び直すか、ブラウザーを再読み込みすると反映されます。

<a id="security-boundary"></a>

## 安全に使う

Miru は端末内でのみ使い、外部へ公開したりリバースプロキシの背後に置いたりしないでください。サーバー側で認証と閲覧範囲を確認しますが、同じ OS 権限で動くほかのソフトウェアからの保護を目的とはしていません。Markdown は隔離フレームで表示し、HTML は原文として扱います。

閲覧中に Git のリモートデータを取得したり、外部の差分ツールや Git LFS などのフィルターを実行したりしません。フィルターが必要なら理由を示して Git 状態の取得を見送ります。サブモジュールの中を読むときは、そのフォルダを明示的に開きます。[設計上の境界](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md#5-閲覧時の通信安全性性能)も参照してください。

<a id="update-a-linked-checkout"></a>

## 更新する

WSL・Linux・macOS のリンク版は、どのディレクトリからでも `miru update` で更新できます。対象は `npm link` した公式チェックアウトです。自分が所有し、他の利用者が書き込めず、未変更の `main` と公式 HTTPS または SSH の `origin` が必要です。Git と npm は PATH に置きます。

公式版は一時作業ツリーでロック済みの依存を使い、インストールスクリプトなしでビルドします。失敗しても旧サーバーを使えます。成功したら既存のタブを再読み込みしてください。ブランチの切替、reset、stash、競合する無視対象の上書きは行いません。

- ローカルの作業ツリーをビルドし直すだけなら `miru update --local`。取得・依存のインストールはしません。ロックファイル変更後は依存を更新してから使います。
- 世代の切り替えに失敗したら、報告された権限を直して再実行します。Git を reset しないでください。古いロックが残った場合は、更新やビルドが動いていないことを確認してから `.cache/miru-builds/update.lock` だけを削除し、ビルド先のディレクトリと `active.json` は残します。
- ネイティブ Windows は `miru update` に対応していません。ソース版はチェックアウトを更新してビルドし直し、再起動します。配布版は[新しい tarball に入れ替えます](#distribution)。

<details>
<summary>PDF.js／Mermaid Tiny を含む旧リンク版からの移行（一度だけ）</summary>

公式チェックアウトの未変更の `main` で、新しいランチャーをビルドしてから世代を切り替えます。以前の版でビューごとに別ポートを使っていた場合は、移行後に `miru <path>` で固定アドレスを開きます。

```sh
git pull --ff-only origin main
npm ci --include=dev --include=optional --ignore-scripts
npm run build
node ./dist/cli.mjs update --local
```

次回からは `miru update` を使います。配布版の移行は[入れ替え手順](#distribution)に従います。

</details>

<a id="distribution"></a>

## 配布と削除

`npm pack` は `prepack` でビルドして tarball を作ります。設定で `ignore-scripts=true` にしている場合は `npm run prepack && npm pack` を使います。インストールには出力されたファイル名を指定してください。

```sh
npm install --global --offline --no-update-notifier --engine-strict ./koumatsumoto-miru-0.1.0.tgz
```

配布版は Windows でも `miru --foreground <path>` で開けます。`EBADENGINE` が出たら対応する Node.js に切り替えます。配布版の入れ替え・削除の前は、前面を Ctrl+C、常駐を `miru stop` で終了させます。削除は `npm uninstall --global @koumatsumoto/miru`。ソースと保存した設定は残ります。

<details>
<summary>旧コマンド <code>ev</code> の npm リンクが残っている場合</summary>

旧チェックアウトを更新する前に停止し、グローバルリンクをアンインストールしてください。更新済みで POSIX の古いリンクだけが残った場合は、Miru を指していることを条件に解除します。

```sh
old="$(npm prefix --global)/bin/ev"
if [ -L "$old" ] && [ "$(readlink "$old")" = "../lib/node_modules/@koumatsumoto/miru/dist/cli.mjs" ]; then
  unlink "$old"
fi
```

新しいチェックアウトをビルドして `npm link` をやり直します。

</details>

<a id="development-and-verification"></a>

## 開発と検証

設計は[アーキテクチャ](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md)、画面は[デザイン](https://github.com/koumatsumoto/miru/blob/main/docs/design-system.md)、振る舞いは[テスト](https://github.com/koumatsumoto/miru/blob/main/docs/reading-spec.md)、変更時の手順は[開発ガイド](https://github.com/koumatsumoto/miru/blob/main/AGENTS.md)を参照します。

```sh
npm run dev                       # 変更時にビルド。Miru自体は起動しない
npm run check                     # 型、Lint、整形、単体テスト、ビルド
npm run test:pack                 # オフライン導入、起動、アンインストール
npm audit --include=dev --audit-level=low  # 開発依存の監査（閲覧とは別）
npx playwright install chromium  # 初回のみ。既存Chromiumは CHROMIUM_PATH で指定可
npm run build && npm run test:browser
```

常駐サーバーの検証は、WSL・Linux・macOS で `npm run build && node scripts/daemon-smoke.mjs` を実行します。Playwright は開発専用です。CI は Linux で Chromium と常駐、ネイティブ Windows でローカル API・Git・Explorer、Node 24.11.0 で配布ファイルを検証します。実機のウィンドウ起動を代替するものではありません。

<a id="manual-wslwindows-acceptance-still-required"></a>

WSL 実機では日本語のファイル名と本文、Windows ブラウザーの起動、ターミナルを閉じたあとの再読み込み、更新後も個別のタブを確かめます。ネイティブ Windows 実機では空白を含むパスに `:2-3` を付けて開き、該当行を確認します。どちらも Explorer と HTML／PDF の外部起動は別途確認します。

<a id="license"></a>

## ライセンス

Miru のオリジナルコードは [0BSD](LICENSE) です。個人・商用を問わず、コピー、改変、再配布にクレジットやライセンス表記は不要です。

第三者の[文字データ](https://github.com/koumatsumoto/miru/blob/main/packages/markdown/src/data/SOURCES.md)と[仕様のテスト資料](https://github.com/koumatsumoto/miru/blob/main/packages/markdown/test/spec/SOURCES.md)には、それぞれのライセンスと帰属表示が適用されます。配布版に同梱するデータの帰属表示は `dist/THIRD_PARTY_LICENSES.txt` にあります。
