# Miru

Miru is a desktop browser viewer for **quickly and safely reading local files**.
Run `miru` to open a file or folder without an editor or a Git repository. Use the
diff view when you want to see what changed.

Miru has **zero external requests while viewing** and **zero runtime npm
dependencies**. Markdown, highlighting, diffs, and diagrams run locally. The
explicit `miru update` command and apps you choose to open are outside the
viewer's offline policy.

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

The foreground viewer runs until Ctrl+C. The resident commands below are for
WSL, Linux, and macOS. Use `miru --help` to list commands.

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

The first `miru <path>` starts the resident server if needed. Each tab keeps
its own view at the same address (default `http://127.0.0.1:41783/`). An
occupied port is an error. To change `MIRU_PORT` (1024–65535), stop Miru first;
leave it unset in other terminals to reuse the running port. The server survives
terminal closure, not login or WSL shutdown. Use `--` before a name that
matches a command: `miru -- update`.

Use `miru --foreground <path>` to keep one viewer in the terminal until Ctrl+C.
If no browser opens, use `MIRU_NO_OPEN=1` to print a fresh link. Open it
promptly; a resident launch link is single-use and should not be shared.
`EV_NO_OPEN=1` is also supported. Use the printed address: the resident server
expects `127.0.0.1` and the foreground server expects `localhost`.
In WSL, use Linux paths. Miru opens the browser on Windows and converts paths
to Windows form only when handing files to Windows apps.

### Update a linked checkout

On WSL, Linux and macOS, run **`miru update`** from any directory. It updates
the linked checkout, not your current directory: that checkout must be yours,
not group- or world-writable, and on clean `main` with the official GitHub
HTTPS or SSH `origin`. Git and npm must be on PATH.

Miru builds the official revision in a temporary worktree using locked
dependencies, without install scripts. It starts the new server before
switching; failed fetches, builds, or starts leave the old server usable.
Reload your existing tabs after a successful switch. If you used a different
port for each view in an older build, run `miru <path>` once to open the fixed address.
Miru never switches branches, resets, stashes, or overwrites conflicting ignored files.

- **Local changes:** use `miru update --local` to rebuild the linked working
  tree without fetching or installing. Update the link's installed build
  dependencies yourself when the lockfile changes.
- **Interrupted updates:** if writing the switch fails after the fast-forward,
  fix the reported permissions and rerun; do not reset Git. If a stale lock is
  reported, first check no update or build is running for that checkout, then
  remove only `.cache/miru-builds/update.lock`. Leave the build directories and
  `active.json` in place.
- **Native Windows:** `miru update` is unavailable. Update and rebuild the
  checkout before restarting, or [replace the tarball](#distribution) on any platform.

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
parent repository. On native Windows, use `miru --foreground diff` or
`node .\dist\cli.mjs --foreground diff` from a built checkout. If Git status
is unavailable, Miru shows the regular tree.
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
metadata are protected. On macOS, Finder reveals a folder in its parent; on
Windows, WSL and Linux, the file manager opens the selected folder. On Linux,
this needs a desktop file manager that supports `FileManager1` and the
`gdbus` command. If the file manager is unavailable, use **パスをコピー**.

**ファイルを編集** opens supported text files in Notepad on Windows/WSL or
TextEdit on macOS. On native Linux, copy the path and open it in
your editor. **既定のアプリで開く** hands HTML or PDF to the OS, even above the
text limit. Miru shows a PDF's name without reading the document.

Drag the Explorer divider or focus it and use the arrow keys; Home sets the
minimum width. Tab reaches the scrollable preview and diff panes; the skip
link focuses file content without changing modes. The lower-left gear changes
the theme, saved outside the viewed files in `~/.miru/settings.json`. The
lower right shows the app version and build revision when available. Reload
the page for external file changes; `miru update --local` rebuilds Miru itself.

## Security boundary

Miru protects the viewer against websites and unauthenticated local requests,
not against other software running with your OS access. Do not expose or
reverse-proxy it. Each tab has a viewing top, enforced by the server for file and
Git reads. Markdown is rendered in an isolated frame; HTML stays source.

Viewing does not fetch remote Git objects or run external diff tools. If a
clean/process filter such as Git LFS is configured, Miru explains why Git status
is unavailable rather than running the filter.
Open a submodule explicitly to inspect its files. Ordinary file viewing remains
available. See the [architecture guide](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md#5-閲覧時の通信安全性性能)
for the HTTP, preview, and Git boundaries.

## Development and verification

See [architecture](https://github.com/koumatsumoto/miru/blob/main/docs/architecture.md)
for ownership and boundaries, the [reading tests](https://github.com/koumatsumoto/miru/blob/main/docs/reading-spec.md)
for executable behavior, [design](https://github.com/koumatsumoto/miru/blob/main/docs/design-system.md)
for UI decisions, and [AGENTS.md](https://github.com/koumatsumoto/miru/blob/main/AGENTS.md)
for working conventions.

```sh
npm run check                 # types, lint, format, unit tests and build
npm audit --include=dev --audit-level=low
npm run test:pack             # verify offline install, startup and uninstall
npm pack                      # distributable tarball, builds via prepack
```

Use `npm run dev` to rebuild the CLI and viewer on changes without starting
Miru. Vite+ runs the build and static checks; its Vitest integration requires
the `vite` npm alias.

Playwright Test (`@playwright/test`) runs the built CLI in disposable
workspaces. The installed Miru package does not require Playwright or its
test browser. CI runs Chromium on Linux (Node 24 and 26), checks the built
package with Node 24.11.0, and runs native Windows local API and Explorer
binding checks without opening windows. It also verifies offline installation,
resident restart and update against a local upstream.

On WSL, Linux, or macOS, run `npm run build && node scripts/daemon-smoke.mjs`
to check the resident server lifecycle with disposable local fixtures.

Keep Chromium checks focused on user journeys that cross the browser and local
filesystem (such as creating and deleting a file in Explorer) or behavior only a real
browser can verify. Exercise parsing and other input variants in unit tests and
packaging or restart behavior in their CLI smoke tests; do not repeat those
matrices in Chromium. Reuse the local fixture and wait for observable state,
not fixed delays, when extending a journey.

```sh
npx playwright install chromium   # once, or set CHROMIUM_PATH to an existing Chromium
npm run build && npm run test:browser
```

### Manual WSL/Windows acceptance still required

On Ubuntu WSL, open a file with Japanese text and filename, and confirm it
appears in the Windows browser without pasting a URL. Close the test terminal
and reload; if that fails, check `wsl --list --running` in PowerShell. Confirm
two views share the port but keep their state, including after an update.

On native Windows, use the PowerShell command above with a local `.txt` path
containing spaces and a `:2-3` suffix inside the quotes. Check the line range
at the printed `localhost` address, then stop the viewer with Ctrl+C. On both
platforms, check Explorer and explicit HTML/PDF opens with the OS file associations.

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
