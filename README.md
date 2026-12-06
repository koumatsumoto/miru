# Miru

When AI agents write code, people still need to read it, understand what changed,
and decide whether it is right. You do not need an editor just to do that.

Miru is a **local file and Git viewer** for desktop browsers.
Run `miru` to open a folder, read the source, or review a diff. It is built to
make that review quick and keep the viewing process on your machine.

- **Zero external requests while viewing.** Miru's pages contact only its local
  loopback server. No CDN, telemetry, external images, or online service.
  Viewed files stay on your machine.
- **Zero runtime npm dependencies.** Markdown, syntax highlighting, line
  diffs, and basic diagrams use Miru's own code and standard Node/browser APIs.
  Fewer third-party code paths reduce supply-chain exposure and avoid loading
  unnecessary bundles.
- **You choose when to go online.** The explicit `miru update` command fetches
  GitHub and installs locked build dependencies. An external app that you
  choose to open is outside Miru's network policy. Node and Git are still
  needed for the corresponding local operations.

## License

Miru’s original code is [0BSD](LICENSE). Copy and paste it into your own
projects, modify it, or redistribute it for personal or commercial use.
No credit or license notice is required for Miru’s own code.

Third-party [character tables](https://github.com/koumatsumoto/miru/blob/main/packages/markdown/src/data/SOURCES.md) and
[conformance test fixtures](https://github.com/koumatsumoto/miru/blob/main/packages/markdown/test/spec/SOURCES.md)
keep their own licenses and notices.
In a packed installation, see `dist/THIRD_PARTY_LICENSES.txt` for the
bundled runtime data notices.

## Quick start: browser viewer

Miru runs locally and opens in a desktop browser on the same computer.
Smartphone browsers (iOS and Android) are not supported. On Windows, use
native PowerShell for Windows files or WSL to view WSL files and Git repositories
without copying them to Windows.

- Node.js **24.11+ (24.x)** or **26+** and npm. Git on PATH is needed for
  showing changes and diffs, and for the explicit update from GitHub.
- From the cloned repository, install dependencies and build once:

```sh
npm ci --include=dev --include=optional --ignore-scripts
npm run build
```

From a built checkout on native Windows, open a file or directory in PowerShell:

```powershell
node .\dist\cli.mjs --foreground 'C:\Projects\My notes\README.md'
```

The foreground viewer runs until Ctrl+C.
The resident commands below are for WSL, Linux, and macOS.

On WSL, Linux, and macOS, run `npm link` from the built Miru checkout to register
the `miru` command. It links that checkout without installing a system
service. Without a link, run `node /path/to/miru/dist/cli.mjs` instead of `miru`,
using the actual path to your build.

```sh
npm link
miru server          # start the local server in the background (optional)
miru .               # open this folder without occupying the terminal
miru notes.md        # open this file in its own view
miru diff            # show changes under the current folder
miru status          # show whether the resident server is running
miru stop            # stop the resident server
miru update          # fetch official main, build and switch to it
```

On Linux, WSL, and macOS, the first `miru <path>` starts the resident server if needed. Browser tabs use
the same address (`http://127.0.0.1:41783/` by default) but retain their own folder
and selection. If the port is occupied, Miru reports an error rather than silently
changing addresses. With `MIRU_PORT` unset, another terminal reuses the running port.
To choose a different fixed port (1024–65535), run `miru stop` first. The resident process keeps running
after the terminal closes but does not start at login or survive a WSL shutdown.
To open a literal file or folder named like a command, put `--` before the name,
for example `miru -- update` or `miru --foreground -- diff`.

**Updating on WSL/Linux/macOS:** run **`miru update`** from any directory. It
fetches only the official `koumatsumoto/miru` main branch, installs that commit's
locked build dependencies (`npm ci` with dev and optional platform dependencies,
without lifecycle scripts) in a temporary worktree, and builds there. Once the new server starts
successfully, Miru fast-forwards the **linked checkout** and switches servers.
A fetch, install, build, or startup failure leaves the old server and its tabs
running; your existing `dist` and `node_modules` are not replaced. After a
successful switch, reload the same tabs to use the new build. When migrating
from an older build that used a different port for each view, run `miru <path>`
once to open the new fixed address. If that exact build is already running,
another update keeps its tabs and skips the rebuild.
If saving the switch fails _after_ the fast-forward, local main stays advanced
and the old server stays live. Fix the reported permissions and rerun the same
command; there is no need to reset Git.

The launcher updates its source checkout, not your current directory. The
checkout directory must be owned by you and not writable by group or others.
For `miru update`, it must also be on clean `main` with an official HTTPS or SSH
`origin`. Git must be on PATH, and building a new revision also needs npm on PATH.
Miru does not switch branches, reset, stash, or overwrite conflicting
ignored files. If you develop on a feature branch or want to test uncommitted
edits, run **`miru update --local`** instead: it rebuilds the linked working
tree with its installed dependencies, without fetching or installing anything.
Run `npm ci --include=dev --include=optional --ignore-scripts` yourself when changing that local checkout's build dependencies.
The prebuilt npm tarball has no source checkout and cannot self-update.

If an interrupted update reports `update.lock`, first confirm that no update or
its build is still running for that linked checkout. Then remove only
`.cache/miru-builds/update.lock` from the checkout and retry. Leave `active.json`
and the build directories in place.

**One-time migration from a launcher that shipped PDF.js or Mermaid Tiny:**
in the clean linked official checkout on `main`, rebuild the launcher and
explicitly update the local build. The old launcher cannot validate the new
asset format. The same link and browser tabs can use the new generation after
this change. Subsequent updates use `miru update`. For a packed installation,
use the [tarball replacement steps](#distribution).

```sh
git pull --ff-only origin main
npm ci --include=dev --include=optional --ignore-scripts
npm run build
node ./dist/cli.mjs update --local
```

For local development, stay on your current branch: run `npm run build`, then
`node ./dist/cli.mjs update --local`. No official-main pull is needed.

Use `miru --foreground <path>` to run a single view until Ctrl+C. Native Windows
runs in the foreground and does not support `miru update`. Update and rebuild
your checkout before restarting, or install a newer tarball. Use WSL for
the background workflow.
If automatic opening fails and Miru prints a link, open it promptly in a new
tab. On Linux, if the browser does not appear after Miru reports a launch
request, run the same command with `MIRU_NO_OPEN=1` to print a fresh link.
A resident launch link grants the browser access once, expires, and should not
be shared. `EV_NO_OPEN=1` is also supported.
`miru --help` lists the commands.

In WSL, the CLI/server/Git and HOME are all Linux-side. The launcher uses Windows
PowerShell to open the loopback address in the Windows default browser. Opening an
HTML or PDF file in its default app converts the path with `wslpath -w`.
In WSL, CLI file arguments use Linux paths such as `/home/...` or `/mnt/c/...`;
native Windows drive paths are not automatically guessed or converted by the CLI.
The Windows launcher receives the converted drive or UNC path as data. The
command-construction tests cover Unicode, spaces, and punctuation.
The viewer binds **127.0.0.1 only**. Use the printed address: the resident viewer
expects `127.0.0.1`; the standalone foreground viewer expects `localhost`. Both
reject other Host headers. If Miru reports that another program owns the port,
do not navigate there expecting Miru.

## Viewing

- `miru` opens your home directory; `miru .` opens the current directory.
  Relative paths are resolved from the current directory, not from your home or
  the linked checkout. Miru reports missing paths instead of guessing a match.
- Regular browsing is not limited to changed paths and offers per-file Git comparison.
  Launch `miru diff` from the folder you want to inspect. It keeps that folder as
  the viewing top, shows only changed paths, and opens diffs by default.
  If Git status is unavailable, Miru shows the regular file tree instead.
  Detecting a parent repository never widens the visible top.
- Light and dark GitHub-style colors follow the browser preference initially, with
  a manual choice saved in `~/.miru/settings.json`. Document, code and diff colors change together.
  GFM tables, task lists (static checkmarks), strikethrough and fenced code are
  supported. Document links stay disabled to preserve the local safety boundary.
- A `mermaid` fence can render a supported diagram as a static PNG using
  Miru's built-in Canvas renderer. It does not run Mermaid. No separate
  renderer, external network request, external fonts, or SVG is needed.
  **Mermaidソース** reveals the exact fence content. If a diagram is unsupported
  or too large, Miru keeps the source visible with an explanation.
  See [offline diagrams](#offline-diagrams) for examples.
- The header search finds files and folders under the current top by name or partial
  relative path, using at least two Unicode code points after trimming whitespace.
  Use Down Arrow to reach the results and Escape to clear the search. Search waits
  briefly after input and skips `.git` and symlinks. Dependency folders such as `node_modules` can appear as
  results, but the search does not enter them from a parent folder. It stops at
  100 results, 30,000 entries, or approximately 1.8 seconds. When a folder cannot be read,
  matches from the remaining folders are shown as partial. Narrow a truncated search.
  A new query clears the previous results. Selecting a folder result
  makes it the top. Selecting a file result makes its containing folder the top
  and opens the file in regular mode.
- Select **全文** in the switch above the path suggestions to search text in the same top
  folder. Editing the query switches back to **ファイル名**; select **全文** again
  to search the new text. Select a result to open its line in Code. Full-text search requires Git in a worktree, but not in an ordinary folder.
  The local search skips Git-ignored untracked files, dependency folders,
  `.env` and `.dev.vars` variants (including examples), symbolic links, and binary
  files. You can still find variable files by name and open them. Files larger than
  512 KiB are skipped entirely, even if their first line matches. Each search reads
  at most 64 MiB across files and stops at 150 matching lines or 10,000 entries.
  It stops starting file reads at about two seconds and waits for reads already
  in progress before responding. Partial results are labeled; no index is created.
  Header search, tree filtering, and full-text search match lowercased text and
  treat Greek sigma forms (Σ, σ, ς) as the same letter without normalizing the source.
- Click a folder to expand its children. The normal tree hides `.git` by default;
  uncheck **.git を除外** to show it. `node_modules` stays visible by default. The funnel
  beside the folder heading filters the current tree by filename, relative path,
  Git ignore rules, or Git changes. Matching paths appear in the tree itself.
  Move the pointer over the file tree to show indentation guides for expanded folders.
  Activate the button at the right of a folder row to make that folder the top.
  On hover or keyboard focus, the button takes the place of the Git change dot if present.
  Use the ↑ button to show one parent level.
  To open a context menu, right-click a row or the top name, or focus it and press
  Shift+F10 (or the Menu key). Enter activates the focused item. Escape closes the menu and
  returns focus. Tab reaches files and the scrollable preview/diff panes; the skip
  link focuses the file content without switching modes. Selecting a file in the tree leaves the top unchanged.
- Drag the Explorer divider to resize the sidebar (desktop, 200px minimum). Focus the divider
  and use the arrow keys to resize or Home to go to the minimum. The preview stays blank until
  you select a file. Choose Preview, Code, or Diff when available. Miru remembers
  the last display button you choose and uses it when you open another file in the
  same browser. If that mode is unavailable, Miru opens an available view. Markdown
  offers Preview and Code, raster images offer Preview, and other UTF-8 files
  (including SVG and HTML) offer Code. The text and individual resource read limit
  is **2 MiB**.
- Open a source location with `miru src/example.ts:42` or select a range with
  `miru src/example.ts:42-48`. Run from the viewing root for copied relative
  references; quote arguments with spaces. For example, after opening `miru src`
  or `miru src/example.ts`, copying line 42 of that file yields `example.ts:42`.
  Run that reference from `src`, or use `miru src/example.ts:42` from its parent.
  A filename consisting of one ASCII
  letter at the viewing root is copied as `./a:42` so Windows does not read it
  as a drive path. On Linux (including WSL) and macOS, use
  `miru -- 'name:42'` for a filename that ends in a literal colon and number.
  Native Windows does not allow colons in filenames.
  In Code, click a line number to select it and click it again to clear the
  single-line selection. Drag or Shift-click line numbers to select a range.
  Right-click a line number to open the menu for that line or its selected
  range. Choose 「行のパスをコピー」 to copy its relative path with line numbers,
  or 「行の内容をコピー」 to copy the selected source, including whitespace and
  line breaks between selected lines.
- In a diff, use the previous/next change buttons to read consecutive change blocks.
  Matching changed lines line up across the two panes, with a stronger tint on
  the characters that changed.
  The file buttons move within changed files already shown in the Explorer, without
  expanding folders for you. The stage choice stays the same. Returning to Code or
  Preview for the same file rereads the working copy. Code also restores the previous
  scroll position and selected lines, unless you open another file or jump to a new
  line. If the reread fails, Miru keeps an available comparison and shows a notice.
- Source files and Markdown code fences use offline syntax highlighting for
  TypeScript (`.ts .mts .cts`), JavaScript (`.js .mjs .cjs`), TSX, JSX,
  Markdown, JSON (including `.webmanifest`), JSONC (including `tsconfig.json` and `jsconfig.json`),
  Python 3 (`.py .pyi .pyw`), and YAML (`.yaml .yml`).
  Fence labels include `python`/`py` and `yaml`/`yml`. Python includes interpolated
  strings and common declaration and pattern forms.
  YAML uses 1.2 scalar colors and recognizes comments, properties, and block/flow
  collections without resolving custom tags or aliases. Highlighting is lexical,
  not validation or execution. Incomplete strings and ambiguous YAML continuations
  can be colored conservatively; YAML folding never changes the displayed source.
  Git ignore and attributes, DotEnv (`.env`, `.env.*`, `.dev.vars.example`), and TOML
  recognize file names as well as fence labels (`gitignore`, `gitattributes`,
  `env`, `toml`). `uv.lock` is also recognized as TOML.
  Shell (`.sh .bash`, fences `sh`/`bash`/`shell`) and SQL (`.sql`, fence `sql`)
  cover common Bash and SQLite syntax without expansion or execution.
  HTML (`.html .htm`), XML (`.xml .xbrl .xsd .svg`), CSS, CSV, and TSV use
  their corresponding fence labels (`html`, `xml`, `css`, `csv`, `tsv`).
  Markup and CSS highlight source syntax, not DOM or layout. Malformed HTML is
  not repaired into a browser DOM, and CSS Nesting is not fully classified. HTML
  and SVG remain source-only. CSV marks only commas
  between fields, and TSV marks every literal tab, even between quotes.
  C# (`.cs .csx`, fences `csharp`/`cs`/`c#`) includes regular, verbatim, raw,
  and interpolated strings. Compiler directives are shown as text without evaluation.
  Unknown and over-budget text remains plain within the normal file read limit.
- The isolated Markdown preview supports GFM, disabled links, and up to 40
  eligible relative raster image placements per render, including repeats. Paths are resolved from the document
  within the visible top; missing or unreadable image files display a label. Raw Markdown HTML supports
  `details[open]` in document flow, `summary` inside it, `br`, `kbd`, and
  `img[src,alt,title,width,height]`. Other tags display as text. Document
  scripts, user CSS, and network requests are disabled.
  You can keep reading the source if a preview fails. For a single large or deeply nested document,
  this can happen even below the text read limit. If several small Markdown files also show only
  source after reopening, check the installation: rebuild a source checkout, or follow the
  [tarball replacement steps](#distribution) with a known-good local archive.
- Click **既定のアプリで開く** from an HTML or PDF selection to hand the
  original file to the OS. PDF selections show the file name and open action
  without reading the document. The open action also works above the text
  limit. The OS chooses the associated app and window.
- Git changes, new files, deleted paths, and containing folders share one accent
  color. A top inside a repository detects the parent repository, but marks only
  paths below the visible top. Selecting a Git-deleted file opens Diff instead
  of trying to show its missing source. The
  selected comparison stage carries over when available. Explorer dims Git-ignored folders
  and identifies them in the accessible row name.
- Diff shows **unstaged: index → working tree** or **staged: HEAD → index**, with
  before on the left and after on the right. Miru opens the other comparison stage
  when the selected stage has no readable change. Untracked files are empty → current
  on the unstaged side.
  Deleted files, rename sources, unborn HEAD, binary content,
  and unmerged files are handled explicitly. Diff compares the selected path,
  not commit history. For a Git-reported move from outside the visible top,
  Miru omits the source path and contents and shows a readable destination
  as an addition. The viewer never stages,
  commits, or updates the Git index. The displayed diff compares stored
  text without applying Git filters or normalizing line endings. When Git reports
  a change, the comparison can show CRLF in the working file against LF in the index.
  The pane headings identify differing final line endings when both sides
  have text; individual interior line endings are not annotated.
- The lower-left gear opens Settings in the viewer. Light/dark is stored in
  `~/.miru/settings.json`, outside the viewed files. The lower right shows the app version and
  build revision when available. Reload the page after external changes to files.
  `miru update --local` rebuilds changes to Miru itself.
- Folder menus offer **パスをコピー**, **フォルダ内を全て展開**,
  **ファイルマネージャーで開く**, **ファイルを追加**,
  **フォルダを追加**, and **フォルダを削除** in that order where available.
  Enter a name to create an empty file or folder. After confirmation, folder deletion
  removes the folder and all its contents, up to 100,000 entries including the folder
  itself. Miru protects the viewing top and folders containing Git metadata. When
  deleting a folder, Miru removes symbolic links inside it without following them.
- File menus offer **パスをコピー**, **ファイルマネージャーで開く**,
  **ファイルを編集**, and **ファイルを削除**. The edit action opens supported text files
  in Notepad on Windows/WSL or TextEdit on macOS. Save source edits in the external
  editor. The file manager reveals files. On macOS, Finder also reveals folders
  in their parent instead of opening them, so selecting an app bundle does not launch it.
  On Windows, WSL, and Linux, the file manager opens the selected folder.

## Security boundary

Each browser tab keeps its current top, selection and display mode. The server
validates filesystem requests against the supplied top for that operation. Scope
changes remain explicit; a symlink escaping the top is not followed as a resource.
A trusted UI can explicitly choose to browse a different accessible directory.

The API requires the exact Host/port, same Origin, and a random session header.
There is no CORS access, and the main UI rejects framing. Markdown previews
use a script-free opaque-origin sandbox and a restrictive CSP. HTML is displayed
as source. Local preview
assets are validated and embedded as data, without the API session value. Git is
spawned without a shell; external diff/textconv are never invoked, fsmonitor is
disabled, and optional locks are disabled. Lazy fetching and all Git remote protocols
are disabled for viewer operations. Missing partial-clone objects show an error
instead of being fetched or misrepresented as an empty side of the diff.
Git status is disabled with an explanation when any clean/process filter is
configured (including Git LFS), because even status can execute such helpers.
Submodule working-tree inspection is disabled. Open a submodule explicitly to
view its files. These limits do not prevent ordinary file viewing. The server logs no file paths, tokens,
or file contents. Treat the terminal and the browser as trusted local clients.
The management socket and stable runtime credential are in the user's private
Unix runtime directory. The CLI passes a short-lived, single-use launch grant in
the browser's fragment, never in an HTTP URL sent to the server. The UI removes
the fragment and keeps its API credential and browsing state in tab session
storage so a reload after update works at the same address. The unauthenticated
resident HTML has no credential. This protects against websites and unauthenticated
local requests; it is not a boundary against software with the user's OS access.
Do not expose or reverse-proxy the service.

## Development and verification

Start with the [architecture guide](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md) for component responsibilities, state ownership and testing boundaries. The [reading test guide](https://github.com/koumatsumoto/miru/blob/main/docs/reading-spec.md) points to the executable tests that define supported behavior and fallback. The [design system](https://github.com/koumatsumoto/miru/blob/main/docs/design-system.md) covers the web viewer’s styles and interaction patterns. See [AGENTS.md](https://github.com/koumatsumoto/miru/blob/main/AGENTS.md) for repository working conventions.

The npm-local Vite+ CLI runs Vite, Vitest, Oxlint, Oxfmt, and tsdown (`vp pack`).
The `vite` npm alias is required by Vite+'s Vitest integration. TypeScript is
strict and pinned. No React, Express, Biome, or alternative package manager is used.

```sh
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm run check                 # all the above
npm audit --include=dev --audit-level=low
npm run test:pack             # verify offline install, startup and uninstall
npm pack                     # distributable tarball, builds via prepack
```

To rebuild on source or build-config changes, run `npm run dev`. It rebuilds the CLI and viewer without starting the server.

Browser acceptance uses Python 3.12+, Playwright **1.62.0**, and Chromium. Install
those separately in a test environment, then run `npm run build && npm run test:browser`.
GitHub Actions uses Playwright's installed Chromium. Locally, `CHROMIUM_PATH`
overrides `/usr/bin/chromium` if present, with Playwright's Chromium as the fallback.
The test uses temporary input files and a local
receiver to check that previews send no requests, and saves screenshots under
`.cache/`.
On pull requests and pushes to `main`, CI installs the locked tools without running
dependency lifecycle scripts. It then runs static checks, unit tests, builds,
the npm audit, offline package installation, resident-service and local-upstream
checks, and Chromium acceptance on Linux with Node 24 and 26.
On the Linux Node 24 job, CI builds with the current 24.x release, then switches
to Node 24.11.0 only to test the already-built package. A separate Node 24
job starts the packaged foreground viewer on native Windows, checks a line range
through its local API, and tests Explorer selection bindings without opening windows.
Branch pushes do not duplicate pull request checks. Local browser tests do not
download Chromium automatically.

Keep Chromium checks focused on user journeys that cross the browser and local
filesystem (such as creating and deleting a file in Explorer) or behavior only a real
browser can verify. Exercise parsing and other input variants in unit tests and
packaging or restart behavior in their CLI smoke tests; do not repeat those
matrices in Chromium. Reuse the local fixture and wait for observable state,
not fixed delays, when extending a journey.

```sh
python -m pip install playwright==1.62.0
python -m playwright install chromium
npm run test:browser
```

### Manual WSL/Windows acceptance still required

On Ubuntu WSL, first open a small WSL file with a Japanese name and content
using the CLI. Confirm that the file opens in the Windows browser without
pasting a URL. Test resident reuse separately: note the port, close the test
terminal, and reload the same tab. If reload fails, check `wsl --list --running`
in PowerShell before opening another WSL shell. Then verify two tabs share the
same port but keep separate state, and both still reload after an update.

Check the home directory tree, live search, `/tmp`, file/folder entry, `miru diff`,
light/dark, Explorer context menus, and Ctrl+C. Select staged/unstaged,
untracked/deleted/rename, Japanese/space names, a partial repository subtree, and
Git-free folders. Verify Markdown local raster images, blocked remote resources,
and explicit HTML and PDF opens with the OS file associations on each platform.

On native Windows, run the PowerShell command above with a local `.txt` path
containing spaces and a `:2-3` suffix inside the quotes. Confirm that both lines
are selected at the printed `localhost` address and Ctrl+C stops that viewer.

## Offline diagrams

Miru supports a reading-oriented subset of flowcharts, sequence diagrams, ER
diagrams, class diagrams, state diagrams, pie charts, and timelines. It does not
apply Mermaid styling, links, or configuration. Two examples:

````markdown
```mermaid
flowchart LR
  A[開始] --> B{確認}
  B -->|はい| C(完了)
```

```mermaid
sequenceDiagram
  participant Web as 画面
  participant Git as Git
  Web->>Git: 差分を取得
  Git-->>Web: 結果
```
````

Unrecognized syntax stays readable as source rather than rendering a partial
diagram. Only the first eight Mermaid fences in each document are eligible to
render, and fences with errors also count toward that limit. The [diagram tests](https://github.com/koumatsumoto/miru/tree/main/packages/diagram/test)
show the accepted syntax and resource limits.

## Distribution

`npm pack` normally rebuilds via `prepack`. If your npm configuration disables
lifecycle scripts (`ignore-scripts=true`), use `npm run prepack && npm pack`
so a failed build is never packaged.

Install the tarball printed by `npm pack` (use the actual filename):

```sh
npm install --global --offline --no-update-notifier --engine-strict ./koumatsumoto-miru-0.1.0.tgz
```

`--offline` keeps package resolution local, and `--no-update-notifier` suppresses npm’s own version check.
If `--engine-strict` reports `EBADENGINE`, switch to a supported Node.js version before retrying.

Before replacing or removing a packed installation, stop any foreground
viewer with Ctrl+C. On WSL, Linux, and macOS, also run `miru stop` to stop
the resident server. To upgrade, install the newer tarball and open a fresh
view; `miru update` is only for a linked source checkout.

To remove the installation or global npm link, run
`npm uninstall --global @koumatsumoto/miru` after stopping the viewer.
This does not remove your source checkout or saved preferences.

**Upgrading an old npm link:** If your checkout registered the retired `ev`
command, stop Miru and uninstall the global link **before updating that checkout**.
After updating, rebuild and run `npm link`. If you already updated, npm may leave
its old POSIX link behind. Remove it only if it still points to Miru:

```sh
old="$(npm prefix --global)/bin/ev"
if [ -L "$old" ] && [ "$(readlink "$old")" = "../lib/node_modules/@koumatsumoto/miru/dist/cli.mjs" ]; then
  unlink "$old"
fi
```

The npm tarball contains `dist/cli.mjs`, a versioned asset manifest, the web
viewer and its reading worker, and notices for retained data assets. The five
library workspaces build from one root lockfile and are bundled into Miru, not
installed separately. For their public entry points and responsibilities, see
the [architecture guide](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md).
