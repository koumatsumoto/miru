"""Synthetic local files and Git history for browser acceptance checks."""
import base64
import os
from dataclasses import dataclass
from pathlib import Path
import subprocess


FLOW_DIAGRAM = """flowchart LR
  start[開始] --> intake
  subgraph intake [受付工程]
    direction TB
    subgraph Review [確認]
      check{結果は良好？} -->|はい| done([完了])
      check -->|いいえ| retry[見直し]
      retry -.-> check
    end
  end
  done ==> Record[(台帳)]
"""
FLOW_ALTERNATE = FLOW_DIAGRAM.replace("開始", "受付")
SEQUENCE_DIAGRAM = """sequenceDiagram
  participant A as 依頼者
  participant B as 作業者
  autonumber
  A->>+B: 確認を依頼
  Note over B: 受付を確認
  alt 承認済み
    B->>B: 記録
  else 要確認
    B->>B: 受付内容を確認
  end
  B-->>-A: 結果を返答
"""
ER_DIAGRAM = """erDiagram
  Order ||--o{ Item : contains
  Item {
    string name
    int id PK
  }
"""
PIE_DIAGRAM = """pie showData
  title 進捗
  "完了": 3
  "対応中": 2
  "未着手": 0
"""
STATE_DIAGRAM = """stateDiagram-v2
  [*] --> Ready
  state "処理中" as Running
  Ready --> Running : 開始
  Running --> [*] : 完了
"""
TIMELINE_DIAGRAM = """timeline TD
  title 変更の流れ
  section 配備
    2027 : プレビューを確認
         : 結果を読む
    2025 : <img src="pixel.png"> https://diagram.invalid/label
"""
CLASS_DIAGRAM = """classDiagram
  class Reader {
    +name: string
    +open()
  }
  Viewer <|-- Reader : displays
"""
UNSUPPORTED_DIAGRAM = "gantt\n  title 進捗\n"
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
MIXED_FENCE_SOURCE = 'text = "東京 🐈"\renabled = True\r\n# 覚え書き\n'
LANGUAGE_FENCES = (
    "# Python と YAML\r\n\r\n"
    "> ~~~Py example\r\n"
    + "".join("> " + line + "\r\n" for line in PYTHON_SOURCE.split("\r\n"))
    + "> ~~~\r\n\r\n~~~python\r\n"
    + INCOMPLETE_PYTHON_SOURCE
    + "\r\n~~~\r\n\r\n~~~YML configuration\r\n"
    + YAML_SOURCE
    + "\r\n~~~\r\n\r\n"
    + "".join(
        "~~~" + info + "\r" + MIXED_FENCE_SOURCE + "~~~\n\n"
        for info in ("python", "not-a-language", "")
    )
)
MARKDOWN_RETRY_SOURCE = (
    "# 作業途中 *資料* `v2`\r\r書きかけの [リンク\r\r"
    "## 再開 🐈\r\n\r\n~~~txt\rまだ閉じていません\r"
)
ENV_SOURCE = 'MIRU_DEMO_VALUE="合成値 🐈 # = KEEP_IN_MEMORY"\r\n'
CSV_SOURCE = '名,,数\r\n"青,赤",🐈\r\n"複数\r\n行",\r\n'
TSV_SOURCE = "\t名\t🐈\t\r\n"
WIDE_TSV_SOURCE = "x" * 1001 + "\t末尾\r\n"
HTML_SOURCE = '<h2 title="3 > 2">HTML の原文 🐈</h2>\r\n'
SVG_FENCE_SOURCE = '<svg xmlns="http://www.w3.org/2000/svg"><title>原文 🐈</title></svg>\r\n'
CSHARP_SOURCE = 'public class Ledger { const string Text = "<tag>東京 🐈</tag>"; }\r\n'
CSHARP_SCRIPT = '#r "nuget:Example.Package"\r\n#load "never-read.csx"\r\n// 覚え書き 🐈\r\nreturn 7;\r\n'
EXTENDED_SOURCES = {
    "Ledger.CS": CSHARP_SOURCE,
    "script.csx": CSHARP_SCRIPT,
    ".gitignore": "*.skip\nignored-cache/*\nignored-deep/**\n",
    ".gitattributes": "*.note text eol=lf\r\n",
    ".env.sample": ENV_SOURCE,
    "uv.lock": 'version = 1\r\n[[package]]\r\nname = "demo"\r\n',
    "site.webmanifest": '{"name":"巡回 🐈","display":"standalone"}\r\n',
    "daily.sh": '#!/usr/bin/env bash\r\nprintf "%s\\n" "$HOME"\r\n',
    "query.sql": 'SeLeCt "名前" FROM samples WHERE id = 1;\r\n',
    "theme.css": ":root { --tone: #cc7833; }\r\n",
    "filing.xbrl": '<xbrl:unit id="JPY">円 🐈</xbrl:unit>\r\n',
    "source.htm": HTML_SOURCE,
    "table.csv": CSV_SOURCE,
    "table.tsv": TSV_SOURCE,
}
if os.name == "posix":
    EXTENDED_SOURCES[r"notes\.env.sample.json"] = '{"example": true}\n'

EXTENDED_FENCES = (
    "# 追加のソース形式\r\n\r\n"
    "~~~csv\r\n" + CSV_SOURCE + "~~~\r\n\r\n"
    "> ~~~TSV options\r\n> " + TSV_SOURCE + "> ~~~\r\n\r\n"
    "~~~html\r\n" + HTML_SOURCE + "~~~\r\n\r\n"
    "~~~xml\r\n" + SVG_FENCE_SOURCE + "~~~\r\n"
    "\r\n> ~~~C# example\r\n> " + CSHARP_SOURCE + "> ~~~\r\n"
    "\r\n![SVG の原文](source.svg)\r\n"
)


def _diagram_block(source: str) -> str:
    return "```mermaid\n" + source + "```\n\n"


@dataclass(frozen=True)
class BrowserFixture:
    folder: Path
    long_name: str
    source_files: dict[str, str]
    svg_source: str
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
    (folder / "ignored.skip").write_text("untracked and ignored")
    (folder / "tracked.skip").write_text("tracked despite rule")
    (folder / "ignored-cache").mkdir()
    (folder / "ignored-cache" / "cached.txt").write_text("hidden by Git ignore")
    (folder / "ignored-deep").mkdir()
    (folder / "ignored-deep" / "cached.txt").write_text("hidden by Git ignore")
    long_name = "long-" + "illustration-" * 14 + "name.txt"
    (folder / "nested" / long_name).write_text("long label")
    (folder / "local.css").write_text(f'body{{color:rgb(10,20,30)}} @import "{external}/css-import"; .x{{background:url({external}/css-image)}}')
    (folder / "pixel.png").write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="))
    (folder / "empty-raster.png").touch()
    (folder / "corrupt-raster.png").write_bytes(b"not PNG bytes")
    (home / "outside-secret.png").write_bytes((folder / "pixel.png").read_bytes())
    (folder / "readme.md").write_text(f'# Safe Markdown\n\n![Local](pixel.png)\n\n![Outside]({external}/markdown)\n\n<script>parent.pwned=true</script>\n\n| Name | State | Count | Notes |\n| :--- | :---: | ---: | --- |\n| GFM | Ready | 12 | <details open><summary>Log</summary>Ready</details> |\n\n- [x] Done\n- [ ] Next\n- Reference\n\n```ts\nconst readOnly = true;\n```\n')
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
    for filename, source in EXTENDED_SOURCES.items():
        (folder / filename).write_bytes(source.encode())
    svg_source = (
        '\ufeff<?xml version="1.0"?>\r\n'
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">\r\n'
        '  <title>SVG の原文 🐈</title>\r\n'
        f'  <image href="{external}/svg-image" width="1" height="1"/>\r\n'
        '</svg>\r\n'
    )
    (folder / "source.svg").write_bytes(svg_source.encode())
    (folder / "extended-fences.md").write_bytes(EXTENDED_FENCES.encode())
    (folder / "wide-table.tsv").write_bytes(WIDE_TSV_SOURCE.encode())
    for filename in ("sample.unknown", "go", "md", "svg"):
        (folder / filename).write_bytes((PYTHON_SOURCE + "\r\n").encode())
    (folder / "language-fences.md").write_bytes(LANGUAGE_FENCES.encode())
    (folder / "preview-recovery.md").write_bytes(MARKDOWN_RETRY_SOURCE.encode())
    (folder / "oversized.json").write_text('"' + ("a" * 1024) + '"')
    (folder / "code-fallback.md").write_text(
        'Unknown: `inline`\n\n```not-a-language\n<script>parent.pwned = true</script>\n```\n'
        + "```json\n" + ("a" * 1024) + "\n```\n"
    )
    (folder / "page.html").write_text(f'''<link rel="stylesheet" href="local.css"><h1>Isolated HTML</h1><img src="pixel.png"><img src="{external}/image"><iframe src="{external}/frame"></iframe><script>fetch('{external}/script');parent.pwned=true</script><form action="{external}/form"><input><button>Submit</button></form><style>.y{{background:u\\72l({external}/escaped)}} @font-face{{font-family:x;src:url({external}/font)}}</style><a href="{external}/navigate">Disabled link</a>''')
    (folder / "sized-images.md").write_text(
        '<img src="pixel.png" alt="wide" width="1600" height="800">\n\n'
        '<img src="pixel.png" alt="square" width="80" height="80">\n\n'
        '<img src="pixel.png" alt="flat" width="80" height="20" style="height: 5px">\n\n'
        '<img src="pixel.png" alt="zero" width="80" height="0">\n'
    )
    (folder / "japanese-typography.md").write_text(
        "# " + "折り返しのある日本語の見出し" * 8 + "\n\n"
        "本文の読みやすさを確認します。`inline code` を含む段落です。\n\n"
        "## 節の見出し\n\n### 小節の見出し\n\n"
        "#### 項の見出し\n\n##### 細目の見出し\n\n###### 末尾の見出し\n\n"
        "```js\nconst value = \"" + "日本語abc" * 50 + "\";\n  // 続き\n```\n\n"
        "```\nconst value = \"" + "日本語abc" * 50 + "\";\n  // 続き\n```\n",
        encoding="utf-8",
    )
    (folder / "allowed.MDOWN").write_text(f"""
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
            FLOW_DIAGRAM, SEQUENCE_DIAGRAM, FLOW_ALTERNATE, ER_DIAGRAM, PIE_DIAGRAM,
            STATE_DIAGRAM, TIMELINE_DIAGRAM, CLASS_DIAGRAM,
        ))) + "## 図の後に読むメモ\n",
        encoding="utf-8",
    )
    (folder / "diagrams-rejected.md").write_text(
        "".join(map(_diagram_block, (
            UNSUPPORTED_DIAGRAM, MALFORMED_DIAGRAM,
            "flowchart LR\n  %% " + "x" * 12001 + "\n", LIMIT_DIAGRAM,
        ))), encoding="utf-8",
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
    return BrowserFixture(folder, long_name, source_fixtures, svg_source, index_before)


def folder_top_button(row):
    return row.locator("..").get_by_role(
        "button", name="このフォルダをトップにして表示する", exact=True
    )
