"""Synthetic local files and Git history for browser acceptance checks."""
import base64
from dataclasses import dataclass
from pathlib import Path
import subprocess


FLOW_DIAGRAM = """flowchart LR
  start[開始] --> check{結果は良好？}
  check -->|はい| done[完了]
  check -->|いいえ| retry[見直し]
  retry --> check
"""
FLOW_ALTERNATE = FLOW_DIAGRAM.replace("開始", "受付")
SEQUENCE_DIAGRAM = """sequenceDiagram
  participant A as 依頼者
  participant B as 作業者
  A->>B: 確認を依頼
  B->>B: 受付内容を確認
  B-->>A: 結果を返答
"""
UNSUPPORTED_DIAGRAM = "pie\n  title 進捗\n  完了: 3\n"
MALFORMED_DIAGRAM = "flowchart LR\n  A[閉じていないラベル\n"
LIMIT_DIAGRAM = "flowchart TD\n  A[準備] --> B[確認]\n"
DIFF_BASE = FLOW_DIAGRAM.replace("開始", "未着手")
DIFF_STAGED = FLOW_DIAGRAM.replace("開始", "確認中")
DIFF_WORKTREE = FLOW_DIAGRAM.replace("開始", "確認済")
PYTHON_SOURCE = (
    "# あいさつ\r\n"
    "def greet(name):\r\n"
    '    return f"{name} 🐈"'
)
YAML_SOURCE = (
    "# 設定\r\n"
    'name: "東京 🐈"\r\n'
    "enabled: true\r\n"
    "retries: 3"
)
INCOMPLETE_PYTHON_SOURCE = 'answer = "未閉じ\r\n# 次の行'
LANGUAGE_FENCES = (
    "# Python と YAML\r\n\r\n"
    "> ~~~Py example\r\n"
    + "".join("> " + line + "\r\n" for line in PYTHON_SOURCE.split("\r\n"))
    + "> ~~~\r\n\r\n~~~python\r\n"
    + INCOMPLETE_PYTHON_SOURCE
    + "\r\n~~~\r\n\r\n~~~YML configuration\r\n"
    + YAML_SOURCE
    + "\r\n~~~\r\n"
)


def _diagram_block(source: str) -> str:
    return "```mermaid\n" + source + "```\n\n"


@dataclass(frozen=True)
class BrowserFixture:
    folder: Path
    long_name: str
    source_files: dict[str, str]
    index_before: bytes


def _pdf_bytes():
    stream = b"BT /F1 18 Tf 30 100 Td (MIRU PDF) Tj ET"
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>", b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream"]
    result = b"%PDF-1.4\n"
    offsets = [0]
    for index, item in enumerate(objects, 1):
        offsets.append(len(result))
        result += f"{index} 0 obj\n".encode() + item + b"\nendobj\n"
    xref = len(result)
    result += b"xref\n0 6\n0000000000 65535 f \n"
    result += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:])
    return result + f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def build_workspace(home: Path, external: str, git_env: dict[str, str]) -> BrowserFixture:
    folder = home / "workspace"
    folder.mkdir()
    (folder / "nested").mkdir()
    (folder / "nested" / "deep").mkdir()
    (folder / "nested" / "sibling").mkdir()
    (folder / "nested" / "sibling" / "sibling-note.txt").write_text("another directory")
    (home / "loose").mkdir()
    (folder / "nested" / "child.txt").write_text("child file")
    (folder / "nested" / "deep" / "deep-preview.txt").write_text("deep preview")
    (folder / ".gitignore").write_text("*.skip\nignored-cache/*\nignored-deep/**\n")
    (folder / "ignored.skip").write_text("untracked and ignored")
    (folder / "tracked.skip").write_text("tracked despite rule")
    (folder / "ignored-cache").mkdir()
    (folder / "ignored-cache" / "cached.txt").write_text("hidden by Git ignore")
    (folder / "ignored-deep").mkdir()
    (folder / "ignored-deep" / "cached.txt").write_text("hidden by Git ignore")
    long_name = "long-" + "illustration-" * 14 + "name.txt"
    (folder / "nested" / long_name).write_text("long label")
    (folder / "local.css").write_text(f'body{{color:rgb(10,20,30)}} @import "{external}/css-import"; .x{{background:url({external}/css-image)}}')
    (folder / "pixel.png").write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="))
    (home / "outside-secret.png").write_bytes((folder / "pixel.png").read_bytes())
    (folder / "readme.md").write_text(f'# Safe Markdown\n\n![Local](pixel.png)\n\n![Outside]({external}/markdown)\n\n<script>parent.pwned=true</script>\n\n| Name | Value |\n| --- | --- |\n| GFM | <details open><summary>Log</summary>Ready</details> |\n\n- [x] Done\n- [ ] Next\n- Reference\n\n```ts\nconst readOnly = true;\n```\n')
    (folder / "reference-index.md").write_text(
        "# Reference index\n\nSee [doc-16999].\n\n"
        + "\n".join(f"[doc-{i}]: references/{i}.md" for i in range(17_000)),
    )
    source_fixtures = {
        "sample.json": '{"value": true, "text": "<script>not markup</script>"}',
        "sample.js": 'export const message = "hello";',
        "sample.ts": "type Key = string;",
        "sample.mts": "export type Key = string;",
        "sample.cts": "type Key = string;",
        "sample.tsx": "const identity = <const T,>(x: T) => x;\nconst component = <Select<Option> value={item} />;\nexport const next = 42;",
        "sample.jsx": "export default <Button disabled={true} />;",
        "sample.jsonc": '{"value": /* comment */ true,}',
        "sample.md": "# Header **strong**",
        "sample.mdown": "# Header **strong**",
        "sample.py": PYTHON_SOURCE,
        "sample.pyi": PYTHON_SOURCE,
        "sample.pyw": PYTHON_SOURCE,
        "sample.yaml": YAML_SOURCE,
        "sample.yml": YAML_SOURCE,
    }
    for filename, source in source_fixtures.items():
        (folder / filename).write_bytes((source + "\r\n").encode())
    (folder / "sample.unknown").write_bytes((PYTHON_SOURCE + "\r\n").encode())
    (folder / "language-fences.md").write_bytes(LANGUAGE_FENCES.encode())
    (folder / "oversized.json").write_text('"' + ("a" * 1024) + '"')
    (folder / "code-fallback.md").write_text(
        'Unknown: `inline`\n\n```not-a-language\n<script>parent.pwned = true</script>\n```\n'
        + "```json\n" + ("a" * 1024) + "\n```\n"
    )
    (folder / "page.html").write_text(f'''<link rel="stylesheet" href="local.css"><h1>Isolated HTML</h1><img src="pixel.png"><img src="{external}/image"><iframe src="{external}/frame"></iframe><script>fetch('{external}/script');parent.pwned=true</script><form action="{external}/form"><input><button>Submit</button></form><style>.y{{background:u\\72l({external}/escaped)}} @font-face{{font-family:x;src:url({external}/font)}}</style><a href="{external}/navigate">Disabled link</a>''')
    (folder / "allowed.md").write_text(f"""
<details open><summary>Summary</summary>

**Inside the details** with <kbd>Esc</kbd><br>Next.

<img width="64" height="2" src="pixel.png" alt="Local raster" srcset="{external}/blocked">

</details>

![Outside](../outside-secret.png)

[Disabled link]({external}/disabled)

<style>body {{color:red}}</style>

<span>Readable as source</span>

>\t~~~js
>\tconst kitty = "🐈";
>\t~~~
""".replace("\n","\r\n").rstrip("\r\n"), newline="")
    # The uncolored preview has 128 levels. Coloring the code adds level 129.
    (folder / "decorated-depth.md").write_text("<details open>\n" * 126 + "\n~~~js\nconst x = 1;\n~~~\n")
    (folder / "cr-diagrams.md").write_bytes(
        b"~~~mermaid\rflowchart LR\r  A --> B\r~~~\r\r"
        + b"~~~mermaid\rflowchart LR\r" + b"  %% padding\r" * 200 + b"~~~\r"
    )
    (folder / "hostile.html").write_text(f'''
        <meta http-equiv="refresh" content="0; url={external}/refresh">
        <base href="{external}/base/"><h1>Hostile fixture</h1>
        <img id="local-survivor" src="pixel.png" srcset="{external}/srcset 1x" onload="parent.pwned=true">
        <img id="escape-resource" src="../outside-secret.png">
        <img id="encoded-escape" src="..%2foutside-secret.png">
        <a id="active-link" href="javascript:parent.pwned=true" ping="{external}/ping" target="_top" download="x">Disabled action</a>
        <div id="editable" contenteditable="true">Read only</div>
        <svg><foreignObject><iframe src="{external}/svg-frame"></iframe></foreignObject></svg>
        <math><mtext>Math must be removed</mtext></math>
        <object data="{external}/object"></object><embed src="{external}/embed">
        <video poster="{external}/poster"><source src="{external}/video"></video><audio src="{external}/audio"></audio>
        <form action="{external}/post" method="post"><input><button>Send</button></form>
        <style>@import "{external}/import"; @font-face{{font-family:x;src:url({external}/font)}}
        #editable{{background-image:image-set(url({external}/image-set) 1x)}}</style>
        <script>navigator.sendBeacon('{external}/beacon','blocked');fetch('{external}/fetch');parent.pwned=true;</script>
    ''')
    (folder / "diagrams.md").write_text(
        "# 作業の流れ\n\n" + "".join(map(_diagram_block, (
            FLOW_DIAGRAM, SEQUENCE_DIAGRAM, FLOW_ALTERNATE, UNSUPPORTED_DIAGRAM,
            MALFORMED_DIAGRAM, "flowchart LR\n  %% " + "x" * 12001 + "\n",
        ))) + "## 図の後に読むメモ\n",
        encoding="utf-8",
    )
    (folder / "diagram-limit.md").write_text(_diagram_block(LIMIT_DIAGRAM) * 9, encoding="utf-8")
    (folder / "one-diagram.md").write_text(
        _diagram_block(LIMIT_DIAGRAM) + "![確認用の画像](pixel.png)\n", encoding="utf-8",
    )
    (folder / "diagram-diff.md").write_text(_diagram_block(DIFF_BASE), encoding="utf-8")
    (folder / "doc.pdf").write_bytes(_pdf_bytes() + b"\0" * (2 * 1024 * 1024))
    (folder / "large.html").write_text("x" * (2 * 1024 * 1024 + 1))
    (folder / "node_modules").mkdir()
    (folder / "node_modules" / "hidden-search.txt").write_text("excluded")
    (folder / "test.txt").write_text("before\n")
    def git(*args):
        return subprocess.check_output(
            ["git", "-C", str(folder), *args], env=git_env, stderr=subprocess.DEVNULL,
        )
    git("init", "-q")
    git("-c", "user.name=EV", "-c", "user.email=ev@example.test", "add", ".")
    git("add", "-f", "tracked.skip")
    git("-c", "user.name=EV", "-c", "user.email=ev@example.test", "commit", "-qm", "base")
    (folder / "test.txt").write_text("staged\n")
    (folder / "diagram-diff.md").write_text(_diagram_block(DIFF_STAGED), encoding="utf-8")
    git("add", "test.txt", "diagram-diff.md")
    (folder / "test.txt").write_text("unstaged\n")
    (folder / "diagram-diff.md").write_text(_diagram_block(DIFF_WORKTREE), encoding="utf-8")
    (folder / "nested" / "deep" / "modified-leaf.txt").write_text("new untracked child")
    index_before = (folder / ".git" / "index").read_bytes()
    return BrowserFixture(folder, long_name, source_fixtures, index_before)
