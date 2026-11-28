import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const output = path.resolve(process.env.MIRU_BUILD_DIR ?? "dist");
const packages = [
  "marked",
  "dompurify",
  "diff",
  "pdfjs-dist",
  "@mermaid-js/tiny",
  "@shikijs/engine-javascript",
  "@shikijs/langs",
  "@shikijs/primitive",
  "@shikijs/themes",
  "@shikijs/types",
  "@shikijs/vscode-textmate",
  "oniguruma-to-es",
  "oniguruma-parser",
  "regex",
  "regex-recursion",
  "regex-utilities",
];
let notices = "# Bundled third-party licenses\n\nThese dependencies are bundled for offline use.\n";
for (const name of packages) {
  const root = `node_modules/${name}`;
  const pkg = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
  let license = "";
  for (const candidate of ["LICENSE", "LICENSE.md", "LICENSE.txt"]) {
    try {
      license = await readFile(`${root}/${candidate}`, "utf8");
      break;
    } catch {}
  }
  if (!license) throw new Error(`Missing license: ${name}`);
  notices += `\n## ${name} ${pkg.version} (${pkg.license})\n\n${license}\n`;
}
// These exact upstream attribution packages match the versions in Shiki's pnpm lockfile.
for (const name of ["tm-grammars", "tm-themes"]) {
  const root = `node_modules/${name}`;
  const pkg = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
  const notice = await readFile(`${root}/NOTICE`, "utf8");
  notices += `\n## ${name} ${pkg.version} upstream notices\n\n${notice}\n`;
}
// Supplementary TextMate notices for the bundled YAML and TOML grammars.
notices += `
## yaml-textmate grammar

The MIT License (MIT)

Copyright (c) 2015 FichteFoll <fichtefoll2@googlemail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to
deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
IN THE SOFTWARE.


## toml-textmate grammar

If not otherwise specified (see below), files in this repository fall under the following license:

	Permission to copy, use, modify, sell and distribute this
	software is granted. This software is provided "as is" without
	express or implied warranty, and with no claim as to its
	suitability for any purpose.

An exception is made for files in readable text which contain their own license information, or files where an accompanying file exists (in the same directory) with a “-license” suffix added to the base-name name of the original file, and an extension of txt, html, or similar. For example “tidy” is accompanied by “tidy-license.txt”.
`;
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "THIRD_PARTY_LICENSES.txt"), notices);
