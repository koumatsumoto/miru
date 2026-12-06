import { expect, it } from "vite-plus/test";
import { createRegistry, tokenize, validTokens } from "@koumatsumoto/miru-highlight";
import { shell } from "@koumatsumoto/miru-highlight/languages";

const registry = createRegistry([shell]);
const scan = (source: string, maxTokens = 2_000) =>
  tokenize(registry, shell, source, { maxTokens, maxEmbeddedDepth: 1 });

function ranges(source: string) {
  const result = scan(source);
  if (result.status !== "ok") throw new Error(result.reason);
  expect(validTokens(source, result.tokens)).toBe(true);
  return result.tokens.map(({ from, to, kind }) => [kind, source.slice(from, to)]);
}

it("uses Bash names and fences, not the shebang of an unknown file", () => {
  for (const path of ["script.SH", "nested/launcher.BASH"])
    expect(registry.forFilename(path)).toBe(shell);
  for (const fence of ["sh", "bash", "shell"]) expect(registry.forFence(fence)).toBe(shell);
  expect(
    tokenize(
      registry,
      registry.forFilename("sample.unknown"),
      "#!/usr/bin/env bash\nif ready; then :; fi",
      {
        maxTokens: 2_000,
        maxEmbeddedDepth: 1,
      },
    ),
  ).toEqual({ status: "plain", reason: "unknown-language" });
});

it("marks only the reserved in between a for/case subject and its list or patterns", () => {
  for (const annotated of [
    "for in «in in; do printf %s in; done",
    "case in «in in) printf %s in ;; esac",
    'case "$value"in «in *) : ;; esac',
    "for item # keep waiting for the list\n«in a b; do :; done",
    "case 'in'\n\n «in in) : ;; esac",
    "for item; do printf %s in; done",
    "printf %s in >in",
  ]) {
    const expected = annotated.indexOf("«");
    const source = annotated.replace("«", "");
    const result = scan(source);
    if (result.status !== "ok") throw new Error(result.reason);
    expect(
      result.tokens
        .filter(({ kind, from, to }) => kind === "keyword" && source.slice(from, to) === "in")
        .map(({ from }) => from),
    ).toEqual(expected < 0 ? [] : [expected]);
  }
});

it("recognizes a Bash select loop without reserving its variable, list words or arguments", () => {
  for (const [source, expected] of [
    ["select in in select in; do printf %s select in; done", ["select", "in", "do", "done"]],
    ["select item # choose from the list\nin a b; do :; done", ["select", "in", "do", "done"]],
    ["select select; do :; done", ["select", "do", "done"]],
    ["printf select in; : >select; 'select' in", []],
  ] as const) {
    expect(
      ranges(source)
        .filter(([kind]) => kind === "keyword")
        .map(([, word]) => word),
    ).toEqual(expected);
  }
});

it("marks shebang and word-start comments without turning hashes inside shell words into comments", () => {
  const source = [
    "\ufeff#!/usr/bin/env bash",
    "name=#not-a-comment",
    "printf '%s # $literal' plain#hash \\# \\ ",
    '  "${name#prefix} 👩‍💻 $_name:$1:$? \\$stillString" # memo 🐈',
    "echo ab\\",
    "#with-ab # second comment",
    "echo |# comment after operator",
  ].join("\r\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([
    ["comment", "#!/usr/bin/env bash"],
    ["comment", "# memo 🐈"],
    ["comment", "# second comment"],
    ["comment", "# comment after operator"],
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "name"],
    ["property", "${name#prefix}"],
    ["property", "$_name"],
    ["property", "$1"],
    ["property", "$?"],
  ]);
  expect(marks).toContainEqual(["string", "'%s # $literal'"]);
});

it("keeps nested and escaped quotes inside substitution text without expanding it", () => {
  const source = [
    'printf "%s" "$(printf \'%s\' "${label:-\'}\'}" # ) belongs to the comment',
    "printf '%s' other\\",
    '#word)" "$after"',
    "value=$'not \\' closed yet'",
    "echo if # not a keyword",
    'if check; then \n printf %s "trailing\\"',
  ].join("\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "$after"],
    ["property", "value"],
  ]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "if"],
    ["keyword", "then"],
  ]);
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([["comment", "# not a keyword"]]);
  expect(marks).toContainEqual(["string", "$'not \\' closed yet'"]);
  expect(marks).toContainEqual(["string", '"trailing\\"']);
  expect(ranges('echo `echo "$quiet"` "$name"')).toEqual([
    ["string", '`echo "$quiet"`'],
    ["string", '"'],
    ["property", "$name"],
    ["string", '"'],
  ]);
  expect(ranges("printf 'unfinished $name\r\n# stays quoted 🐈")).toEqual([
    ["string", "'unfinished $name\r\n# stays quoted 🐈"],
  ]);
});

it("queues quoted heredocs, uses tabs only for <<-, and resumes outside their opaque bodies", () => {
  const source = [
    "cat <<'PY' <<-END 2>&1 | tee output # command comment",
    "# whole body 🐈",
    '\\${not_a_token} "still body"',
    "PY",
    " END",
    "\t# indented body",
    "\tEND",
    'echo "$outside" # outside',
    'printf %s <<< "$word"',
    "(( value << 1 ))",
    "echo after # still outside",
  ].join("\r\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "marker")).toEqual([
    ["marker", "'PY'"],
    ["marker", "END"],
    ["marker", "PY"],
    ["marker", "\tEND"],
  ]);
  expect(marks).toContainEqual(["string", '# whole body 🐈\r\n\\${not_a_token} "still body"\r\n']);
  expect(marks).toContainEqual(["string", " END\r\n\t# indented body\r\n"]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "$outside"],
    ["property", "$word"],
  ]);
  expect(marks.filter(([kind]) => kind === "comment")).toEqual([
    ["comment", "# command comment"],
    ["comment", "# outside"],
    ["comment", "# still outside"],
  ]);
  for (const operator of ["<<", "<<-", ">&", "|", "<<<", "((", "))"])
    expect(marks).toContainEqual(["operator", operator]);
});

it("compares unquoted heredoc terminators after lexical joins and ignores joined-lookalikes", () => {
  const source = [
    "cat << \\",
    "  EOF \\",
    "  # before body",
    "not-a-terminator\\",
    "EOF",
    "body continues",
    "E\\",
    "OF",
    "echo $outside",
    "cat <<\\TAIL",
    "quoted delimiter leaves this backslash\\",
    "TAIL",
    "echo $later",
  ].join("\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "marker")).toEqual([
    ["marker", "EOF"],
    ["marker", "E\\\nOF"],
    ["marker", "\\TAIL"],
    ["marker", "TAIL"],
  ]);
  expect(marks).toContainEqual(["string", "not-a-terminator\\\nEOF\nbody continues\n"]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "$outside"],
    ["property", "$later"],
  ]);
});

it("keeps unterminated heredocs opaque, respects the shared limit, and preserves UTF-16 ranges", () => {
  const body = "🐈\t$var # literal\n".repeat(1_800);
  const source = "cat <<END\n" + body;
  expect(ranges(source)).toEqual([
    ["operator", "<<"],
    ["marker", "END"],
    ["string", body],
  ]);
  expect(scan(source, 3)).toEqual({ status: "plain", reason: "limit" });
  expect(scan("cat " + "<<'D' ".repeat(36) + "\n" + body).status).toBe("ok");
  expect(scan('printf "%s" "$(' + "(".repeat(128) + "🐈").status).toBe("ok");
});

it("keeps command position after a bare negation or an opening group, not in arguments", () => {
  const source = [
    "if ! { if ready; then ACT=ok run; fi; }; then",
    "  printf %s ! { } !ready {not,a,group} \\! '{'",
    "fi",
  ].join("\r\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "keyword").map(([, text]) => text)).toEqual([
    "if",
    "!",
    "{",
    "if",
    "then",
    "fi",
    "}",
    "then",
    "fi",
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([["property", "ACT"]]);
  expect(ranges("!(true); !(false)").filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", "!"],
    ["keyword", "!"],
  ]);
  expect(
    ranges("!ready; printf %s !(ignored); {literal}; \\!; '{}'").some(
      ([kind]) => kind === "keyword",
    ),
  ).toBe(false);
});

it("keeps a timed case inside its command substitution for each Bash timing prefix", () => {
  for (const prefix of [
    "time",
    "! time",
    "time -p",
    "time --",
    "time -p --",
    "time -p !",
    "ti\\\nme -\\\np",
  ]) {
    const body = prefix + ' case "$subject" in x) printf "%s" "$inside" ;; esac';
    for (const wrapped of ["$(" + body + ")", '"$(' + body + ')"']) {
      expect(ranges("printf 🐈 " + wrapped + " $outside")).toEqual([
        ["string", wrapped],
        ["property", "$outside"],
      ]);
    }
  }
});

it("treats time as a pipeline prefix rather than a keyword in arguments or after a pipe", () => {
  const source = [
    "time -p -- FIRST=ok command time; echo time; : >time",
    "plain | time -p AFTER=argument; first |& \\",
    "time -p NEXT=argument",
    "first |\n time -p LAST=argument",
    "first | if time echo; then time ! echo; fi",
    "time -p -p WRONG=argument; time -px WRONG=argument; time '-p' WRONG=argument",
    "A=one time case; 'time' -p not=a_prefix; echo | { time plain; }",
  ].join("\n");
  expect(
    ranges(source)
      .filter(([kind]) => kind === "keyword")
      .map(([, word]) => word),
  ).toEqual([
    "time",
    "if",
    "time",
    "then",
    "time",
    "!",
    "fi",
    "time",
    "time",
    "time",
    "{",
    "time",
    "}",
  ]);
  expect(ranges(source).filter(([kind]) => kind === "property")).toEqual([
    ["property", "FIRST"],
    ["property", "A"],
  ]);
});

it("marks each leading environment assignment, but not subsequent command arguments", () => {
  const source = [
    'FIRST=one EMPTY= SECOND="$existing" ESCAPED=with\\ space ./build FIRST=argument',
    'FRONT=1 "$program" FIRST=argument; AFTER=ok runner',
    "FRONT=1 inline\\",
    "continued=ordinary; READY=always GOOD+=yes runner",
    "FRONT=1 inline\\",
    "continued IGNORE=no",
  ].join("\r\n");
  expect(ranges(source).filter(([kind]) => kind === "property")).toEqual([
    ["property", "FIRST"],
    ["property", "EMPTY"],
    ["property", "SECOND"],
    ["property", "$existing"],
    ["property", "ESCAPED"],
    ["property", "FRONT"],
    ["property", "$program"],
    ["property", "AFTER"],
    ["property", "FRONT"],
    ["property", "inline\\\r\ncontinued"],
    ["property", "READY"],
    ["property", "GOOD"],
    ["property", "FRONT"],
  ]);
});

it("keeps leading assignments before and after redirect words, including numbered redirects", () => {
  const source = [
    ">tag=ready FIRST=yes ./report ARG=suffix",
    'FRONT=1 <"$source".cfg MID+=yes 2>out.log LAST=ok ./report LAST=argument',
    "3\\",
    "<input NEXT=ok ./report | < input PIPE=1 ./report",
    "<<'NOTE' MODE=ready ./report",
    "opaque $literal",
    "NOTE",
    "echo $after",
  ].join("\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "FIRST"],
    ["property", "FRONT"],
    ["property", "$source"],
    ["property", "MID"],
    ["property", "LAST"],
    ["property", "NEXT"],
    ["property", "PIPE"],
    ["property", "MODE"],
    ["property", "$after"],
  ]);
  expect(marks.filter(([kind]) => kind === "marker")).toEqual([
    ["marker", "'NOTE'"],
    ["marker", "NOTE"],
  ]);
  expect(marks).toContainEqual(["string", "opaque $literal\n"]);
});

it("does not start a second command prefix after a redirect in command arguments", () => {
  const source = [
    'printf "%s" >"output name".log IGNORE=value "$keep"',
    "printf 2 >> out.log IGNORE2=value && <then NEXT=ok ./report",
  ].join("\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "$keep"],
    ["property", "NEXT"],
  ]);
  expect(marks.some(([kind]) => kind === "keyword")).toBe(false);
});

it("keeps assignments before the command after a Bash named file descriptor", () => {
  const source = [
    "{output}>out FIRST=ok {input}<in NEXT=ok command IGNORE=argument",
    "{fd} >out IGNORE=argument; '{fd}'>out IGNORE=argument",
    "command {output}>>out IGNORE=argument",
  ].join("\n");
  expect(ranges(source).filter(([kind]) => kind === "property")).toEqual([
    ["property", "FIRST"],
    ["property", "NEXT"],
  ]);
});

it("keeps the original spelling when a continued line joins two operator characters", () => {
  expect(ranges(": &\\\r\n& : |\\\n& :")).toEqual([
    ["operator", "&\\\r\n&"],
    ["operator", "|\\\n&"],
  ]);
});

it("joins continued heredoc operators without highlighting variables in their bodies", () => {
  const source = [
    "cat <\\",
    "<'END' <<\\",
    "-TAB",
    "$inside",
    "END",
    "\t$also_inside",
    "\tTAB",
    "echo $outside",
  ].join("\r\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "operator")).toEqual([
    ["operator", "<\\\r\n<"],
    ["operator", "<<\\\r\n-"],
  ]);
  expect(marks.filter(([kind]) => kind === "marker")).toEqual([
    ["marker", "'END'"],
    ["marker", "TAB"],
    ["marker", "END"],
    ["marker", "\tTAB"],
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([["property", "$outside"]]);
});

it.each(["cat <<'NOTE'", " (cat <<'NOTE')"])(
  "keeps heredoc data opaque inside a command substitution, including grouped commands (%s)",
  (command) => {
    const source = [
      "printf '%s' \"$(" + command,
      "1) weekly summary",
      'A literal "quote" and $heading 🐈',
      "NOTE",
      ') $outside"',
      "echo $after # later",
    ].join("\n");
    const marks = ranges(source);
    expect(marks).toContainEqual([
      "string",
      source.slice(source.indexOf('"$('), source.indexOf("$outside")),
    ]);
    expect(marks.filter(([kind]) => kind === "property")).toEqual([
      ["property", "$outside"],
      ["property", "$after"],
    ]);
    expect(marks.filter(([kind]) => kind === "comment")).toEqual([["comment", "# later"]]);
  },
);

it("consumes a nested command's heredoc before the pending document in its enclosing command", () => {
  const source = [
    "note=$(printf '%s' <<'OUTER' \"$(cat <<-INNER",
    '\t2) an inner "quote" and $heading 🐈',
    "\tINNER",
    ')"',
    '1) an outer "quote" and $summary',
    "OUTER",
    ")",
    'printf "%s" "$after"',
  ].join("\n");
  const marks = ranges(source);
  expect(marks).toContainEqual([
    "string",
    source.slice(source.indexOf("$("), source.lastIndexOf("\n")),
  ]);
  expect(marks.filter(([kind]) => kind === "property")).toEqual([
    ["property", "note"],
    ["property", "$after"],
  ]);
  expect(marks.some(([kind]) => kind === "marker")).toBe(false);
});

it("does not search for heredoc bodies after arithmetic shifts or a here-string in a substitution", () => {
  const source = [
    'printf "%s" "$(printf "%s" "$((1 << 2))"',
    "  (( value = (2 << 1) ))",
    '  printf "%s" <<< text',
    ') $outside"',
  ].join("\n");
  expect(ranges(source).filter(([kind]) => kind === "property")).toEqual([
    ["property", "$outside"],
  ]);
});

it("treats an arithmetic opening split by a line join as one operator without queuing a heredoc", () => {
  for (const eol of ["\n", "\r\n", "\r"]) {
    const opening = "(\\" + eol + "(";
    const arithmetic = opening + " value = 2 << 1 ))";
    expect(ranges(arithmetic + eol + 'printf "$outside"')).toEqual([
      ["operator", opening],
      ["operator", "))"],
      ["string", '"'],
      ["property", "$outside"],
      ["string", '"'],
    ]);
    const substitution = '"$( ' + arithmetic + eol + 'printf "$inside")"';
    expect(ranges("printf " + substitution + " $outside")).toEqual([
      ["string", substitution],
      ["property", "$outside"],
    ]);
  }
});

it.each([
  ["an empty list", 'case "$name" in esac'],
  ["ordinary, optional and alternative patterns", "case x in a|x) : ;; (esac) : ;; *) :; esac"],
  [
    "reserved-looking pattern and subject words",
    'case case in in) : case esac ;; "esac") : ;; esac',
  ],
  ["a quoted and escaped right parenthesis", String.raw`case "$name" in ")"|\)) : ;; esac`],
  ["an independently nested command pattern", "case x in $(printf x)) : ;; esac"],
  ["a Bash function with no empty parentheses", "function choice { case x in x) : ;; esac; }"],
  ["a nested case after a pipeline", "case x in x) : | case y in y) : ;; esac ;; esac"],
  ["a loop without an explicit word list", 'for item\ndo case "$item" in value) : ;; esac; done'],
  [
    "an ordered here-document in a grouped command",
    "case x in x) (cat <<'DOC')\n ) $hidden\nDOC\n;; esac",
  ],
  [
    "Bash fallthrough and extended patterns",
    "case x in @(x|y)) : ;& (+(p|q)) : ;;& (end) : ;; esac",
  ],
  ["line-continued keywords and operators", "ca\\\nse x i\\\nn x) : ;\\\n; es\\\nac"],
  ["ordinary arguments that look like a case header", 'printf case in esac; : >case; : "case"'],
])(
  "keeps the whole command substitution opaque for %s and resumes on the exact outer character",
  (_title, body) => {
    const sub = "$(" + body + '\nprintf "%s" "$inside"\n)';
    for (const value of [sub, '"' + sub + '"', '$(printf "%s" ' + sub + ")"]) {
      const source = "printf 🐈 " + value + ' "$outside" # after';
      expect(ranges(source)).toEqual([
        ["string", value],
        ["string", '"'],
        ["property", "$outside"],
        ["string", '"'],
        ["comment", "# after"],
      ]);
    }
  },
);

it("marks case keywords only in their own phase, including the last arm without a double semicolon", () => {
  const source = 'case in in (case|esac) : case esac ;; (in) case "$item" in *) :; esac; esac';
  expect(
    ranges(source)
      .filter(([kind]) => kind === "keyword")
      .map(([, word]) => word),
  ).toEqual(["case", "in", "case", "in", "esac", "esac"]);
});

it.each([
  ["values=(if then fi) more+=(case while done)", ["values", "more"]],
  ["declare -a values=(if then fi) more+=(case while done)", ["values", "more"]],
  ["typeset -A values=([if]=then [case]=while)", ["values"]],
  ["local -a values=(if then fi)", ["values"]],
  ["readonly values=(if then fi)", ["values"]],
  ["export values=(if then fi)", ["values"]],
  ["alias values=(if then fi)", ["values"]],
  ["values=\\" + "\r\n(then # not a command\r\n else)", ["values"]],
])("does not treat Bash array elements as commands in %s", (array, names) => {
  const marks = ranges(array + "; if check; then :; fi");
  expect(marks.filter(([kind]) => kind === "keyword").map(([, word]) => word)).toEqual([
    "if",
    "then",
    "fi",
  ]);
  expect(marks.filter(([kind]) => kind === "property").map(([, word]) => word)).toEqual(names);
});

it("keeps array patterns and expansions separate from real subshell commands", () => {
  const source = [
    "values=(if @(!(then|while)|case) $(read_item) \"$name\" '--)' \\) done)",
    "(case item in (item) :;; esac)",
    "printf '%s' 'values=(if)'",
  ].join("\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "keyword").map(([, word]) => word)).toEqual([
    "case",
    "in",
    "esac",
  ]);
  expect(marks).toContainEqual(["string", "$(read_item)"]);
  expect(marks).toContainEqual(["property", "$name"]);
  expect(marks).toContainEqual(["string", "'values=(if)'"]);
});

it("keeps an array and its process substitution inside the outer command substitution", () => {
  const process = ["<(cat <<'DOC'", ") $document", "DOC", ")"].join("\n");
  const array = "values=(if " + process + ' "$(read_item)" then)';
  const substitution = "$( " + array + '; printf "%s" "${values[@]}" )';
  const marks = ranges("out=" + substitution + '; echo "$out"');
  expect(marks).toContainEqual(["string", substitution]);
  expect(marks).toContainEqual(["property", "$out"]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([]);
  expect(ranges(array)).toContainEqual(["string", process]);
});

it("retains queued outer here-document data when a multiline array starts on the same row", () => {
  const source = [
    "cat <<END; values=(if",
    ") $document while",
    "END",
    "then)",
    "if ready; then :; fi",
  ].join("\n");
  const marks = ranges(source);
  expect(marks).toContainEqual(["string", ") $document while\n"]);
  expect(marks.filter(([kind]) => kind === "keyword").map(([, word]) => word)).toEqual([
    "if",
    "then",
    "fi",
  ]);
});

it.each([
  "[[ ok && case == x ]]",
  "[[ ok && case ]]",
  "[[ (then || elif) && done ]]",
  '[[ (else || if) && fi != "]]" ]]',
  "[[ item =~ ^(then|do)$ && while ]]",
  "[[ item =~ ^(]])$ && while ]]",
])("treats shell keywords in %s as conditional operands", (condition) => {
  expect(
    ranges(condition + "; if check; then echo; fi")
      .filter(([kind]) => kind === "keyword")
      .map(([, word]) => word),
  ).toEqual(["[[", "]]", "if", "then", "fi"]);
});

it("does not color an exclamation attached to a conditional operand as negation", () => {
  expect(ranges("[[ !ready && ! !blocked && name != other ]]")).toEqual([
    ["keyword", "[["],
    ["operator", "&&"],
    ["operator", "!"],
    ["operator", "&&"],
    ["keyword", "]]"],
  ]);
});

it("does not mistake quoted or continued bracket text for a different conditional boundary", () => {
  const open = "[" + "\\" + "\r\n[";
  const close = "]" + "\\" + "\r\n]";
  const source = [
    'printf "%s" "[[" [[ ]];',
    open + ' "$file" != "]]" && # words inside the test\r\n case ' + close,
    "if ready; then :; fi",
  ].join("\r\n");
  const marks = ranges(source);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([
    ["keyword", open],
    ["keyword", close],
    ["keyword", "if"],
    ["keyword", "then"],
    ["keyword", "fi"],
  ]);
  expect(marks).toContainEqual(["property", "$file"]);
  expect(marks).toContainEqual(["comment", "# words inside the test"]);
});

it("keeps conditional groups and regexp operands inside their command substitution", () => {
  const substitution =
    '$(if [[ $item =~ ^(then|do)$ && (if || case) ]]; then printf "%s" "$item"; fi)';
  const source = "value=" + substitution + '; printf "%s" "$value"';
  const marks = ranges(source);
  expect(marks).toContainEqual(["string", substitution]);
  expect(marks).toContainEqual(["property", "$value"]);
  expect(marks.filter(([kind]) => kind === "keyword")).toEqual([]);
});

it("keeps process substitution and its here-document inside a conditional", () => {
  const process = ["<(cat <<'DOC'", ") $body ]]", "DOC", ")"].join("\n");
  const test = "[[ -f " + process + " && case ]]";
  const nested = "$(if " + test + "; then printf yes; fi)";
  expect(ranges(test + ' && printf "%s" "$outside"')).toEqual([
    ["keyword", "[["],
    ["string", process],
    ["operator", "&&"],
    ["keyword", "]]"],
    ["operator", "&&"],
    ["string", '"%s"'],
    ["string", '"'],
    ["property", "$outside"],
    ["string", '"'],
  ]);
  const marks = ranges("value=" + nested + '; echo "$value"');
  expect(marks).toContainEqual(["string", nested]);
  expect(marks).toContainEqual(["property", "$value"]);
});

it.each(["\n", "\r\n", "\r"])(
  "locates shell expansions across escaped physical lines without changing their original ranges (%j)",
  (eol) => {
    const join = "\\" + eol;
    const name = "$" + join + "value" + join + join + "_2";
    const special = "$" + join + "?";
    const braced = "$" + join + "{label:-default}";
    const command = "$" + join + '(printf "%s" "$inside")';
    const nested = '$(printf "%s" "' + command + '")';
    expect(
      ranges(
        ["printf", name, '"' + special + " " + braced + '"', command, nested, "$after"].join(" "),
      ),
    ).toEqual([
      ["property", name],
      ["string", '"'],
      ["property", special],
      ["string", " "],
      ["property", braced],
      ["string", '"'],
      ["string", command],
      ["string", nested],
      ["property", "$after"],
    ]);
    expect(ranges('printf "$value' + join + ' end"')).toEqual([
      ["string", '"'],
      ["property", "$value"],
      ["string", join + ' end"'],
    ]);
    expect(ranges("printf '" + name + "' " + "\\$" + join + "no")).toEqual([
      ["string", "'" + name + "'"],
    ]);
  },
);
