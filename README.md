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

### Find a file

`miru` opens your home; `miru .` opens the current directory. Paths are relative
to the calling directory. Selecting a file in the tree keeps the viewing top.
Expand a folder to see its children, use its right-hand button to make it the
top, or choose ↑ to move up. The funnel filters the tree by name, path, Git
ignore rules or changes. By default the tree hides `.git`, not `node_modules`.

Header search starts under the current top. Type at least two characters, then
use ↓ to reach results or Escape to clear. Choosing a folder makes it the new
top; choosing a file opens it under its containing folder.

- **ファイル名** searches names and relative paths as you type, without reading
  file contents. It skips `.git` and symlinks, and lists dependency folders without
  searching inside them. Up to 100 results, 30,000 entries or about 1.8 seconds.
- **全文** searches content only when selected; editing the query returns to
  **ファイル名**. Selecting a match opens its line in Code. Git is required inside
  a worktree, not in a plain folder. The search skips ignored untracked files,
  dependency folders, symlinks, binary files, and `.env` / `.dev.vars` variants
  (even examples). Files over 512 KiB are skipped in full. There is no index:
  a search reads up to 64 MiB, 150 matching lines or 10,000 entries and stops
  starting reads after about two seconds. Narrow the query if results are partial.

### Read and share lines

Select **プレビュー**, **コード** or **差分** when available. Miru remembers your
preferred mode, and falls back to an available one. Markdown offers Preview
and Code, raster images offer Preview, and UTF-8 files including HTML and SVG
can be read as source. The text and individual resource limit is 2 MiB.

In Code, click a line number to select it; click it again to clear. Drag or
Shift-click to select a range. Right-click the gutter and choose **行のパスをコピー**
for a reusable reference, or **行の内容をコピー** for the source including the
original inter-line whitespace. Open a reference with `miru src/example.ts:42`
or `miru src/example.ts:42-48`. Quote paths with spaces. Copied paths start at
the viewing top: if you opened `miru src`, use `example.ts:42` from `src`.
One-letter names are copied as `./a:42` to avoid Windows drive ambiguity.
On POSIX systems, `miru -- 'name:42'` instead opens that literal filename.

Source files and Markdown fences share offline highlighting: JavaScript,
TypeScript, JSX/TSX, C#, Python, Markdown, JSON/JSONC, YAML, TOML, dotenv,
Git ignore/attributes, shell, SQL, HTML, XML, CSS, CSV and TSV. Highlighting
does not validate or execute code. Unsupported or over-budget input stays
plain. See the [reading tests](https://github.com/koumatsumoto/miru/blob/main/docs/reading-spec.md)
for supported syntax and fallback examples.

Markdown Preview supports GFM, including tables and static task checkmarks.
Document links are disabled. Raw HTML is limited to details/summary, br, kbd
and local raster img; other tags display as text. Images resolve within the
viewing top; missing images show a label. A document can
show up to 40 eligible image placements, including repeats. Unsupported or
over-budget diagrams stay readable as source (see [offline diagrams](#offline-diagrams)).
If a large or deeply nested document cannot preview, use Code. If small
files repeatedly cannot preview, rebuild the checkout or [replace the tarball](#distribution).

### Review changes

Run `miru diff` to start with changes under the current folder, not the entire
parent repository. If Git status is unavailable, Miru shows the regular tree.
A deleted file opens its Diff instead of a missing working copy. Choose
**unstaged** for index → working tree or **staged** for HEAD → index. Miru
uses the other stage when the selected one has no readable change. Untracked
files compare against an empty side. A Git-reported move in from outside
the top appears as an addition; Miru does not read the source outside that top. Miru never stages or commits and does not run filters or normalize
line endings. The headings identify different final line endings on text sides.

Use previous/next change to move between blocks and the file buttons to move
between changed files already shown. Returning to Code or Preview rereads the
working copy; Code restores the scroll position and selected lines for the same
file. If rereading fails, Miru keeps the available diff and explains why.

### File actions and settings

Right-click the top or a tree row, or use Shift+F10 / Menu on the keyboard.
Enter activates an item; Escape returns focus. Menus can copy a path, reveal
a file in the file manager, or create and delete entries. Folder deletion
requires confirmation, counts up to 100,000 entries including the folder,
and does not follow symlinks inside it. The top and folders containing Git
metadata are protected. On macOS, Finder reveals a folder in its parent;
on Windows, WSL and Linux the file manager opens the selected folder.

**ファイルを編集** opens supported text files in Notepad on Windows/WSL or
TextEdit on macOS. **既定のアプリで開く** hands HTML or PDF to the OS, even
above the text limit. Miru shows a PDF's name without reading the document.

Drag the Explorer divider or focus it and use the arrow keys; Home sets the
minimum width. Tab reaches the scrollable preview and diff panes; the skip
link focuses file content without changing modes. The lower-left gear changes
the theme, saved outside the viewed files in `~/.miru/settings.json`. The
lower right shows the app version and build revision when available. Reload
the page for external file changes; `miru update --local` rebuilds Miru itself.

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
