// Checks for shared/file-browser: tree building, row flattening/folding/filtering,
// Vim keymap + preview intents, reducer transitions, Plannotator parsing, and action defaults.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const modelSrc = fs.readFileSync(path.join(__dirname, "fb-model.js"), "utf8").replace(/^export /gm, "");
const ctx = vm.createContext({ Number, String, Array, Object, Math, JSON, RegExp, Boolean, Set, Map });
vm.runInContext(
  modelSrc + "\nglobalThis.fb = { sortKey, naturalCompare, extOf, codeFenceLang, previewKind, isTextKind, htmlTitle, humanBytes, canAnnotateNode, extractPlannotatorUrl, parsePlannotatorResult, feedbackTargetLine, withFeedbackTarget, safeFeedbackLabel, remoteFeedbackLabel, isRemoteTerminal, shortPath, buildTreeFromPaths, buildRows, findNodeById, leafRows, initialState, keyIntent, reduce, previewGroupOf, previewSequence };",
  ctx,
);
const fb = ctx.fb;
const plain = (x) => JSON.parse(JSON.stringify(x));
const eq = (a, b, msg) => (msg ? assert.deepEqual(plain(a), plain(b), msg) : assert.deepEqual(plain(a), plain(b)));

// 1. Nested tree construction from relPath entries (Project artifacts use case).
{
  const entries = [
    { name: "z.md", rel: "artifacts/reports/sub/z.md", abs: "/p/artifacts/reports/sub/z.md" },
    { name: "a2.md", rel: "artifacts/handoffs/a2.md", abs: "/p/artifacts/handoffs/a2.md" },
    { name: "a10.md", rel: "artifacts/handoffs/a10.md", abs: "/p/artifacts/handoffs/a10.md" },
    { name: "top.md", rel: "artifacts/top.md", abs: "/p/artifacts/top.md" },
  ];
  const tree = fb.buildTreeFromPaths(entries, {
    stripPrefix: "artifacts/",
    idPrefix: "art:",
    toNode: (e, name) => ({ id: e.abs, name, path: e.abs, kind: "file" }),
  });
  eq(tree.map((n) => [n.kind, n.name]), [["folder", "handoffs"], ["folder", "reports"], ["file", "top.md"]], "folders before files, natural order");
  eq(tree[0].children.map((n) => n.name), ["a2.md", "a10.md"], "natural sort puts a2 before a10");
  eq(tree[1].children.map((n) => [n.kind, n.name]), [["folder", "sub"]], "nested sub-folders preserved");
  eq(tree[1].children[0].children.map((n) => n.name), ["z.md"]);
}

// 2. buildRows: folding, single-child folder flattening, flat:false opt-out, leaf counts, and filtering.
{
  const roots = [
    {
      id: "grp:core", name: "Core", kind: "folder", flat: false,
      children: [
        { id: "f:onb", name: "ONBOARDING.md", path: "/p/ONBOARDING.md", kind: "file" },
        { id: "f:pj", name: "project.json", path: "/p/project.json", kind: "file", editable: false },
      ],
    },
    {
      id: "grp:art", name: "artifacts/", kind: "folder", flat: false,
      children: [
        {
          id: "dir:reports", name: "reports", kind: "folder",
          children: [
            {
              id: "dir:reports/deep", name: "deep", kind: "folder",
              children: [
                { id: "f:deep", name: "audit.md", path: "/p/artifacts/reports/deep/audit.md", kind: "file" },
              ],
            },
          ],
        },
        { id: "f:note", name: "notes.txt", path: "/p/artifacts/notes.txt", kind: "file" },
      ],
    },
  ];

  // Closed by default: only root folders shown, with total descendant leaf counts.
  const closed = fb.buildRows(roots, { open: new Set() });
  eq(closed.map((r) => [r.id, r.count, r.isOpen]), [["grp:core", 2, false], ["grp:art", 2, false]]);

  // Open grp:art: reports -> deep flattens into "reports / deep", closed until both ids are open.
  const artOpen = fb.buildRows(roots, { open: new Set(["grp:art"]) });
  eq(artOpen.map((r) => [r.displayName, r.depth, r.isOpen, r.count]), [
    ["Core", 0, false, 2],
    ["artifacts/", 0, true, 2],
    ["reports / deep", 1, false, 1],
    ["notes.txt", 1, false, 0],
  ]);
  eq(artOpen[2].collapsedIds, ["dir:reports", "dir:reports/deep"]);

  // Open flattened chain too: audit.md appears at depth 2.
  const chainOpen = fb.buildRows(roots, { open: new Set(["grp:art", "dir:reports", "dir:reports/deep"]) });
  eq(chainOpen.map((r) => [r.displayName, r.depth]), [
    ["Core", 0],
    ["artifacts/", 0],
    ["reports / deep", 1],
    ["audit.md", 2],
    ["notes.txt", 1],
  ]);

  // Filter query keeps only matching branch and auto-opens ancestors even when open set is empty.
  const filtered = fb.buildRows(roots, { open: new Set(), query: "audit" });
  eq(filtered.map((r) => [r.displayName, r.depth, r.isOpen, r.match]), [
    ["artifacts/", 0, true, false],
    ["reports / deep", 1, true, false],
    ["audit.md", 2, false, true],
  ]);
}

// 3. keyIntent: list mode and preview mode, plus extraKeys (Project's E for Edit).
{
  const folderRow = { id: "d1", isFolder: true };
  const fileRow = { id: "f1", isFolder: false };
  const extraKeys = { E: "edit" };

  eq(fb.keyIntent("j", fileRow), { type: "move", d: 1 });
  eq(fb.keyIntent("k", fileRow), { type: "move", d: -1 });
  eq(fb.keyIntent("h", fileRow), { type: "fold" });
  eq(fb.keyIntent("l", folderRow), { type: "unfold" });
  eq(fb.keyIntent("enter", folderRow), { type: "toggle" });
  eq(fb.keyIntent("enter", fileRow), { type: "preview" });
  eq(fb.keyIntent(" ", folderRow), { type: "toggle" });
  eq(fb.keyIntent("/", fileRow), { type: "filter" });
  eq(fb.keyIntent("escape", fileRow), { type: "escape" });
  eq(fb.keyIntent("a", fileRow), { type: "action", id: "annotate" });
  eq(fb.keyIntent("e", fileRow), { type: "action", id: "nvim" });
  eq(fb.keyIntent("o", fileRow), { type: "action", id: "open" });
  eq(fb.keyIntent("y", fileRow), { type: "action", id: "copy" });
  eq(fb.keyIntent("E", fileRow, { extraKeys }), { type: "action", id: "edit" });

  // Preview mode keys.
  eq(fb.keyIntent("escape", fileRow, { inPreview: true }), { type: "close-preview" });
  eq(fb.keyIntent("backspace", fileRow, { inPreview: true }), { type: "close-preview" });
  eq(fb.keyIntent("[", fileRow, { inPreview: true }), { type: "step", d: -1 });
  eq(fb.keyIntent("]", fileRow, { inPreview: true }), { type: "step", d: 1 });
  eq(fb.keyIntent("left", fileRow, { inPreview: true }), { type: "step", d: -1 });
  eq(fb.keyIntent("ArrowRight", fileRow, { inPreview: true }), { type: "step", d: 1 });
  eq(fb.keyIntent("s", fileRow, { inPreview: true }), { type: "source" });
  eq(fb.keyIntent("f", fileRow, { inPreview: true }), { type: "expand" });
  eq(fb.keyIntent("enter", fileRow, { inPreview: true }), { type: "expand" });
  eq(fb.keyIntent("a", fileRow, { inPreview: true }), { type: "action", id: "annotate" });
  eq(fb.keyIntent("E", fileRow, { inPreview: true, extraKeys }), { type: "action", id: "edit" });
}

// 4. reduce: navigation, fold/unfold/parent jump, preview open/expand/source/step/close.
{
  const roots = [
    {
      id: "d1", name: "Core", kind: "folder", flat: false,
      children: [
        { id: "f1", name: "a.md", path: "/a.md", kind: "file" },
        { id: "f2", name: "b.md", path: "/b.md", kind: "file" },
      ],
    },
    { id: "f3", name: "c.md", path: "/c.md", kind: "file" },
  ];
  let st = fb.initialState();
  let rows = fb.buildRows(roots, { open: st.open });

  // Move down from null selects first row ("d1").
  st = fb.reduce(st, { type: "move", d: 1 }, rows);
  assert.equal(st.sel, "d1");

  // Unfold closed folder opens it.
  st = fb.reduce(st, { type: "unfold" }, rows);
  assert.equal(st.open.has("d1"), true);
  rows = fb.buildRows(roots, { open: st.open });

  // Unfold again on already-open folder moves to its first child ("f1").
  st = fb.reduce(st, { type: "unfold" }, rows);
  assert.equal(st.sel, "f1");

  // Fold on a file jumps to its parent folder ("d1").
  st = fb.reduce(st, { type: "fold" }, rows);
  assert.equal(st.sel, "d1");

  // Fold on an open folder closes it.
  st = fb.reduce(st, { type: "fold" }, rows);
  assert.equal(st.open.has("d1"), false);
  rows = fb.buildRows(roots, { open: st.open });

  // Reopen, select f1, open preview, toggle source & expand, step siblings, close.
  st = fb.reduce(st, { type: "toggle", id: "d1" }, rows);
  rows = fb.buildRows(roots, { open: st.open });
  st = fb.reduce(st, { type: "preview", id: "f1" }, rows);
  eq(st.preview, { id: "f1", expanded: false, mode: "preview" });

  st = fb.reduce(st, { type: "source" }, rows);
  assert.equal(st.preview.mode, "source");
  st = fb.reduce(st, { type: "expand" }, rows);
  assert.equal(st.preview.expanded, true);

  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  assert.equal(st.preview.id, "f2");
  assert.equal(st.preview.mode, "preview", "stepping resets source mode to preview");
  assert.equal(st.sel, "f2");

  // Step stops at the ends of the same-kind list: f2 -> f3, then stays on f3.
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  assert.equal(st.preview.id, "f3");
  const atEnd = st;
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  assert.equal(st, atEnd, "no wrap past the last file");

  st = fb.reduce(st, { type: "close-preview" }, rows);
  assert.equal(st.preview, null);
}

// 5. File classification, Plannotator eligibility, URL extraction, and result parsing.
{
  assert.equal(fb.previewKind({ name: "README.md", path: "/a/README.md", kind: "file" }), "markdown");
  assert.equal(fb.previewKind({ name: "pic.png", path: "/a/pic.png", kind: "file" }), "image");
  assert.equal(fb.previewKind({ name: "cfg.json", path: "/a/cfg.json", kind: "file" }), "json");
  assert.equal(fb.previewKind({ name: "gh", url: "https://github.com/x", kind: "url" }), "url");

  assert.equal(fb.canAnnotateNode({ kind: "file", name: "a.md", path: "/a.md", exists: true }), true);
  assert.equal(fb.canAnnotateNode({ kind: "file", name: "a.md", path: "/a.md", exists: false }), false);
  assert.equal(fb.canAnnotateNode({ kind: "file", name: "a.png", path: "/a.png", exists: true }), false);
  assert.equal(fb.canAnnotateNode({ kind: "file", name: "a.pdf", path: "/a.pdf", exists: true }), false);
  assert.equal(fb.canAnnotateNode({ kind: "folder", name: "dir" }), false);
  assert.equal(fb.canAnnotateNode({ kind: "url", name: "gh", url: "https://github.com/x" }), true);

  assert.equal(fb.extractPlannotatorUrl("Listening at http://127.0.0.1:43210/session?id=1."), "http://127.0.0.1:43210/session?id=1");
  assert.equal(fb.extractPlannotatorUrl("no url here"), null);

  eq(fb.parsePlannotatorResult(""), { shouldSend: false, decision: "dismissed", message: "" });
  eq(fb.parsePlannotatorResult('{"decision":"approved"}'), { shouldSend: false, decision: "approved", message: "" });
  eq(fb.parsePlannotatorResult('{"decision":"annotated","feedback":"fix typo"}'), { shouldSend: true, decision: "annotated", message: "fix typo" });
  eq(fb.parsePlannotatorResult("Review session closed without feedback."), { shouldSend: false, decision: "dismissed", message: "" });

  assert.equal(fb.shortPath("/Users/iury/dev/x.md", "/Users/iury"), "~/dev/x.md");
  assert.equal(fb.codeFenceLang("project.json"), "json");
  assert.equal(fb.codeFenceLang("Makefile"), "makefile");
}

// 5b. Delivered feedback names what it is on: `plannotator --json` returns bare feedback, so the runner adds the target.
{
  eq(fb.parsePlannotatorResult(JSON.stringify({ decision: "annotated", feedback: "# File Feedback\n\nfix", target: "/p/a.md" })),
    { shouldSend: true, decision: "annotated", message: "# File Feedback\n\nfix", target: "/p/a.md" });
  eq(fb.parsePlannotatorResult('{"decision":"annotated","feedback":"fix","target":["/p/a.md","/p/b.md"]}').target, ["/p/a.md", "/p/b.md"]);
  eq(fb.parsePlannotatorResult('{"decision":"dismissed","target":"/p/a.md"}'), { shouldSend: false, decision: "dismissed", message: "" });

  assert.equal(fb.feedbackTargetLine({ recordTarget: "/rec/a.md", target: "/start/a.md" }), "File: /rec/a.md");
  assert.equal(fb.feedbackTargetLine({ target: "/start/a.md" }), "File: /start/a.md");
  assert.equal(fb.feedbackTargetLine({ target: "/start/dir", isFolder: true }), "Folder: /start/dir");
  assert.equal(fb.feedbackTargetLine({ recordTarget: ["/a.md", "/b.md"] }), "Files: /a.md, /b.md");
  assert.equal(fb.feedbackTargetLine({ target: "https://x.dev/p" }), "URL: https://x.dev/p");
  assert.equal(fb.feedbackTargetLine({ mode: "review", target: "ignored", commit: "abc1234", cwd: "/repo" }), "Commit: abc1234 in /repo");
  assert.equal(fb.feedbackTargetLine({}), "");

  assert.equal(fb.withFeedbackTarget("# File Feedback\n\n## 1. fix", "File: /a.md"), "# File Feedback\n\nFile: /a.md\n\n## 1. fix");
  assert.equal(fb.withFeedbackTarget("just words", "File: /a.md"), "File: /a.md\n\njust words");
  assert.equal(fb.withFeedbackTarget("# Markdown Annotations\n\nFile: /a.md\n\nx", "File: /a.md"), "# Markdown Annotations\n\nFile: /a.md\n\nx", "named once");
  assert.equal(fb.withFeedbackTarget("Target: Q3", "File: /a.md"), "File: /a.md\n\nTarget: Q3", "the person's own words never hide the path");
  assert.equal(fb.withFeedbackTarget("x", ""), "x");

  eq(["/home/me/docs/notes.md", "/x/--state", "/x/my notes (1).md"].map(fb.remoteFeedbackLabel), ["notes.md", "--state", "my notes (1).md"]);
  eq(["/x/a\nb.md", "/x/a\u001b[2J", "/x/\u202egpj.md", "/x/a\\b.md", "/x/..", "/x/.", "/x/", "/x/  ", "", undefined, null].map(fb.remoteFeedbackLabel),
    Array(11).fill(""), "an unsafe name is no name");
  eq(["box/t1", "t1", "", null].map(fb.isRemoteTerminal), [true, false, false, false]);
  eq(["a/b.md", "/etc/passwd", true, 7].map(fb.safeFeedbackLabel), ["", "", "", ""]);
}

// 5c. The runner end to end: the message `hc send` gets. A temp HOME puts the fake `plannotator` and `hc` first on the runner's PATH.
{
  const os = require("node:os");
  const { spawnSync } = require("node:child_process");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fb-plannotator-"));
  const bin = path.join(tmp, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const sentFile = path.join(tmp, "sent.txt");
  const outFile = path.join(tmp, "plannotator-out.txt");
  fs.writeFileSync(path.join(bin, "plannotator"), `#!/bin/sh\ncat >/dev/null 2>&1 <&0 || true\ncat "${outFile}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh\n[ "$1" = send ] && printf '%s' "$3" > "${sentFile}"\n`, { mode: 0o755 });
  const doc = path.join(tmp, "notes.md");
  fs.writeFileSync(doc, "# Notes\n");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-qm", "a");
  const sha = git("rev-parse", "HEAD").stdout.trim();
  const script = path.join(__dirname, "plannotator-session.mjs");
  const run = (stdout, extra, terminal = "t1") => {
    fs.writeFileSync(outFile, stdout);
    fs.rmSync(sentFile, { force: true });
    const r = spawnSync(process.execPath, [script, "run", "--id", "t", "--state", path.join(tmp, "state.json"), "--terminal", terminal, ...extra], {
      encoding: "utf8",
      timeout: 20000,
      env: { ...process.env, HOME: tmp },
    });
    assert.equal(r.status, 0, r.stderr);
    return fs.existsSync(sentFile) ? fs.readFileSync(sentFile, "utf8") : null;
  };
  const feedback = "# File Feedback\n\n## 1. Feedback on: \"x\"\n> fix it";
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback, target: "/rec/notes.md" }), ["--target", doc]),
    `# File Feedback\n\nFile: /rec/notes.md\n\n## 1. Feedback on: "x"\n> fix it`, "JSON with target: the record's target");
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback }), ["--target", doc]),
    `# File Feedback\n\nFile: ${doc}\n\n## 1. Feedback on: "x"\n> fix it`, "JSON without target: the started target");
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback }), ["--target", tmp]).split("\n")[2], `Folder: ${tmp}`);
  assert.equal(run("fix the intro", ["--target", doc]), `File: ${doc}\n\nfix the intro`, "plaintext output");
  assert.equal(run(JSON.stringify({ decision: "annotated", message: "# Code Review\n\nnit" }), ["--mode", "review", "--commit", sha, "--cwd", repo]),
    `# Code Review\n\nCommit: ${sha} in ${repo}\n\nnit`, "review mode names the commit");
  assert.equal(run(JSON.stringify({ decision: "dismissed", target: doc }), ["--target", doc]), null, "dismissed sends nothing");

  // A copy of another machine's file: no path of this machine in what its agent gets, wherever Plannotator put one.
  const user = os.userInfo();
  const appDir = path.join(tmp, "Herdr App");
  const cacheDir = path.join(appDir, "cache", "mentions", "v1-remote", "box");
  fs.mkdirSync(cacheDir, { recursive: true });
  const copy = path.join(cacheDir, "0badcafe-notes.md");
  fs.writeFileSync(copy, "# Notes\n");
  const remote = (label) => ["--target", copy, "--app-home", appDir, `--feedback-label=${label}`];
  const secrets = [tmp, fs.realpathSync(tmp), encodeURI(appDir), encodeURIComponent(tmp), "Herdr App", "v1-remote", "0badcafe", user.homedir, user.username, os.tmpdir(), ".plannotator"];
  const clean = (text, why) => { for (const s of secrets) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${why}: ${s} in ${text}`); };
  const leaky = [
    "# File Feedback", "", `File: ${copy}`, `real ${fs.realpathSync(copy)}, upper ${copy.toUpperCase()}.`, `[x](file://${encodeURI(copy)})`, `q=${encodeURIComponent(copy)}`,
    `name 0badcafe-notes.md`, `## ${cacheDir}/other.md`, `- [shot] \`${os.tmpdir()}/plannotator/shot-1.png\``, `home ${tmp} and ${user.homedir}/.plannotator/x.json`,
    `~/Herdr App/cache/mentions/v1-remote/box/0badcafe-notes.md`, "> keep /home/me/docs/notes.md and /tmp/build.log",
  ].join("\n");
  for (const target of [undefined, copy, [copy, `${cacheDir}/b.md`]]) {
    const got = run(JSON.stringify({ decision: "annotated", feedback: leaky, target }), remote("notes.md"));
    clean(got, "labelled");
    assert.equal(got.split("\n").filter((l) => l === "File: notes.md").length, 1, "the remote name, once");
    assert.ok(got.includes("## other.md") && got.includes("- [shot] `shot-1.png`"), "other local files keep their base name");
    assert.ok(got.includes("> keep /home/me/docs/notes.md and /tmp/build.log"), "the other machine's paths stay");
  }
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback, target: copy }), remote("notes.md")),
    `# File Feedback\n\nFile: notes.md\n\n## 1. Feedback on: "x"\n> fix it`);
  assert.equal(run("fix the intro", remote("--state")), "File: --state\n\nfix the intro", "a name like a flag");
  for (const bad of ["", "a/b.md", "..", "a\\b", "a\nb", "a\u001bb"]) {
    assert.equal(run(JSON.stringify({ decision: "annotated", feedback, target: copy }), remote(bad)), feedback, `no usable name, no line: ${JSON.stringify(bad)}`);
    clean(run(leaky, remote(bad)), "unnamed");
  }
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback }), ["--target", copy, "--feedback-label"]), feedback, "a bare flag still means remote");
  assert.equal(run(JSON.stringify({ decision: "dismissed", target: copy }), remote("notes.md")), null);
  assert.equal(run(JSON.stringify({ decision: "approved", target: copy }), remote("notes.md")), null);
  assert.equal(run(JSON.stringify({ decision: "approved", message: `ok ${copy}`, target: copy }), remote("notes.md")), "File: notes.md\n\nok notes.md", "approved with notes");
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback: `see ${copy}` }), ["--target", copy]), `File: ${copy}\n\nsee ${copy}`, "no label: unchanged");

  // A file here, an agent there: the address alone is enough, whatever the caller left out.
  const own = path.join(tmp, "own.md");
  fs.writeFileSync(own, "# Own\n");
  const ownFeedback = JSON.stringify({ decision: "annotated", feedback: `see ${own}`, target: own });
  assert.equal(run(ownFeedback, ["--target", own, "--cwd", tmp], "box/t1"), "see this file", "no label");
  assert.equal(run(ownFeedback, ["--target", own, "--feedback-label=own.md"], "box/t1"), "File: own.md\n\nsee own.md");
  assert.equal(run(ownFeedback, ["--target", own], "t1"), `File: ${own}\n\nsee ${own}`, "both here: unchanged");
  assert.equal(run(JSON.stringify({ decision: "annotated", feedback: `see ${own}`, target: "https://x.dev/p" }), ["--target", "https://x.dev/p"], "box/t1"),
    "URL: https://x.dev/p\n\nsee own.md", "a URL is still named");
  const shot = `**Attached images:**\n- [shot] \`${os.tmpdir()}/plannotator/shot.png\``, url = "https://x.dev/Users/p?q=1";
  const urlFeedback = JSON.stringify({ decision: "annotated", feedback: shot, target: url }), named = `URL: ${url}\n\n**Attached images:**\n- [shot] \`shot.png\``;
  assert.equal(run(urlFeedback, ["--target", url], "box/t1"), named, "an image on a URL's notes, by address");
  for (const l of ["", "ignored", "a/b"]) assert.equal(run(urlFeedback, ["--target", url, `--feedback-label=${l}`], "t1"), named, "by label, whatever it says");
  assert.equal(run(urlFeedback, ["--target", url], "t1"), `URL: ${url}\n\n${shot}`, "a URL, both here: unchanged");
  assert.equal(run(JSON.stringify({ decision: "annotated", message: `# Code Review\n\nnit ${repo}/a.txt` }), ["--mode", "review", "--commit", sha, "--cwd", repo], "box/t1"),
    `# Code Review\n\nCommit: ${sha}\n\nnit a.txt`, "a commit here: no folder");

  // The whole way through `start`: "" survives both hops, and a title that looks like the flag doesn't replace it.
  fs.writeFileSync(path.join(bin, "plannotator"), `#!/bin/sh\necho "http://127.0.0.1:43210/" >&2\nsleep 0.3\ncat "${outFile}"\n`, { mode: 0o755 });
  for (const [label, want] of [["", feedback], ["notes.md", feedback.replace("\n\n", "\n\nFile: notes.md\n\n")]]) {
    fs.writeFileSync(outFile, JSON.stringify({ decision: "annotated", feedback, target: copy }));
    fs.rmSync(sentFile, { force: true });
    const r = spawnSync(process.execPath, [script, "start", "--app-home", appDir, "--target", copy, "--title", "--feedback-label=evil", "--terminal", "w/1", `--feedback-label=${label}`],
      { encoding: "utf8", timeout: 20000, env: { ...process.env, HOME: tmp } });
    const { stateFile } = JSON.parse(r.stdout);
    const done = spawnSync("sh", ["-c", 'i=0; until grep -q \'"done"\' "$1"; do i=$((i+1)); [ $i -lt 200 ] || exit 1; sleep 0.05; done', "sh", stateFile]);
    assert.equal(done.status, 0, "the runner finished");
    assert.equal(fs.readFileSync(sentFile, "utf8"), want, `start with label ${JSON.stringify(label)}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 7. previewMode, HTML titles and sizes: a consumer's mode wins; binaries are never text.
{
  const k = (name, previewMode) => fb.previewKind({ name, path: `/a/${name}`, kind: "file", previewMode });
  eq(["a.md", "a.json", "a.html", "a.png", "a.mp4", "a.mp3", "a.pdf", "a.zip", "a.txt"].map((n) => k(n)), ["markdown", "json", "html", "image", "video", "audio", "pdf", "binary", "text"]);
  eq([["x", "markdown"], ["x", "browser"], ["x.mov", "binary"], ["x.pdf", "binary"], ["x.dat", "binary"], ["x.md", "text"], ["x.md", "bogus"]].map(([n, m]) => k(n, m)),
    ["markdown", "html", "video", "pdf", "binary", "text", "markdown"]);
  eq(["markdown", "json", "html", "text", "image", "video", "pdf", "binary"].map((x) => fb.isTextKind(x)), [true, true, true, true, false, false, false, false]);
  assert.equal(fb.canAnnotateNode({ kind: "file", name: "a.zip", path: "/a.zip" }), false);
  assert.equal(fb.htmlTitle("<html><head><title>\n Tailnet &amp; Routes </title>"), "Tailnet & Routes");
  assert.equal(fb.htmlTitle("<p>no title</p>"), "");
  eq([812, 4300, 1.5 * 1024 * 1024].map(fb.humanBytes), ["812 B", "4.2 KB", "1.5 MB"]);
}

// 7b. previewSequence: same-kind, visible, existing files in row order, each once; step follows it and keeps sel in sync.
{
  const f = (name, extra = {}) => ({ id: `n:${name}`, name, path: `/a/${name}`, kind: "file", ...extra });
  eq(["a.png", "a.svg", "a.mp4", "a.mp3", "a.pdf", "a.html", "a.md", "a.ts", "a.json", "a.zip"].map((n) => fb.previewGroupOf(f(n))),
    ["image", "image", "video", "audio", "pdf", "html", "document", "document", "document", "other"]);
  assert.equal(fb.previewGroupOf({ id: "d", name: "d", kind: "folder" }), "other");
  const roots = [
    { id: "d1", name: "shots", kind: "folder", flat: false, children: [f("1.png"), f("notes.md"), f("2.jpg"), f("gone.png", { exists: false })] },
    { id: "d2", name: "closed", kind: "folder", flat: false, children: [f("hidden.png")] },
    f("3.svg"), f("readme.md"),
  ];
  const rows = fb.buildRows(roots, { open: new Set(["d1"]) });
  const dup = [...rows, rows.find((r) => r.id === "n:1.png")];
  const nav = fb.previewSequence(dup, "n:2.jpg");
  eq(nav.items.map((n) => n.name), ["1.png", "2.jpg", "3.svg"], "images only, visible, existing, once");
  eq([nav.index, nav.total, nav.prev.name, nav.next.name], [1, 3, "1.png", "3.svg"]);
  const first = fb.previewSequence(rows, "n:1.png");
  eq([first.prev, first.next.name], [null, "2.jpg"]);
  eq(fb.previewSequence(rows, "n:notes.md").items.map((n) => n.name), ["notes.md", "readme.md"]);
  eq(plain(fb.previewSequence(rows, "n:hidden.png")), { items: [], index: -1, total: 0, prev: null, next: null }, "opened file not visible");
  eq(fb.previewSequence(rows, null).total, 0);

  let st = { ...fb.initialState(["d1"]), sel: "n:1.png" };
  st = fb.reduce(st, { type: "preview", id: "n:1.png" }, rows);
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  eq([st.preview.id, st.sel], ["n:2.jpg", "n:2.jpg"], "skips notes.md, sel follows");
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  eq([st.preview.id, st.sel], ["n:3.svg", "n:3.svg"], "skips the missing file");
  st = fb.reduce(st, { type: "step", d: -1 }, rows);
  st = fb.reduce(st, { type: "step", d: -1 }, rows);
  assert.equal(st.preview.id, "n:1.png");
  assert.equal(fb.reduce(st, { type: "step", d: -1 }, rows), st, "no wrap before the first");
}

const viewCheck = (() => {
// 8. The view: a video or PDF never goes through readTextFile and shows a metadata card; HTML shows a card, not its text.
{
  const kit = require("../check-kit.js");
  const element = kit.elements();
  const reads = [], execs = [];
  const files = { "/a/page.html": "<html><head><title>Studio v1</title></head><body>" + "x".repeat(5000) + "</body></html>" };
  const herdr = {
    checking: () => false, settings: () => ({ font_family: "Mono" }), home: () => "/h", appHome: () => "/app", notify: () => {}, run: () => {},
    readTextFile: async (p) => { reads.push(p); return files[p] ?? null; },
    exec: async (cmd, args) => { execs.push([cmd, args]); return { code: 0, stdout: cmd === "sh" && /ln -f/.test(args[1]) && !String(args[4]).includes("broken") ? "ok" : "" }; },
  };
  const read = (name) => {
    const local = path.join(__dirname, name);
    return fs.readFileSync(fs.existsSync(local) ? local : path.join(__dirname, "..", name), "utf8");
  };
  const src = kit.bundle(read, "fb-view.js") + "\nglobalThis.FileBrowser = FileBrowser; globalThis.runDefaultAction = runDefaultAction;";
  const vctx = vm.createContext({
    Number, String, Array, Object, Math, JSON, RegExp, Boolean, Set, Map, Promise, Date, console,
    div: () => element("div"), svg: (s) => element("svg", s), image: (s) => element("image", s),
    v_flex: () => element("v_flex"), h_flex: () => element("h_flex"), Popup: { new: (id, child) => element("popup").id(id).child(child) }, InputState: { new: () => ({ on() {}, value: () => "" }) }, Input: { new: () => element("input") },
    TextView: { markdown: (_id, text) => element("markdown", text) },
    ...herdr,
  });
  vm.runInContext(src, vctx);
  const t = new Proxy({}, { get: (_o, key) => key === "then" ? undefined : "#888888" });
  const spawned = [];
  const cx = { notify() {}, spawn(fn) { spawned.push(fn(cx)); }, timer: { after() {}, every() {} }, focus_handle: () => ({ focus() {}, is_focused: () => false }), stop_propagation() {} };
  const node = (name, extra = {}) => ({ id: `n:${name}`, name, path: `/a/${name}`, kind: "file", exists: true, ...extra });
  const nodes = [node("clip.mp4", { data: { bytes: 2 * 1024 * 1024 } }), node("doc.pdf"), node("raw", { previewMode: "binary" }), node("page.html", { data: { bytes: 5047 } })];
  const browser = new vctx.FileBrowser({ mod: "mods/x", id: "fbt", adapter: { localPath: async (n) => n.path } }, cx);
  browser.setRoots([{ id: "grp", name: "g", kind: "folder", children: nodes }], cx);
  return (async () => {
    for (const n of nodes.slice(0, 3)) {
      browser.openPreview(n.id, cx);
      await Promise.all(spawned.splice(0));
      assert.equal(browser.previewData.loading, false);
      const pane = browser.renderPreviewPane(t, n, browser.state.preview, cx);
      assert.ok(kit.find(pane, "fbt-pv-meta"), `${n.name}: metadata card`);
      assert.equal(kit.find(pane, "fbt-pv-code"), null, `${n.name}: no text body`);
    }
    assert.deepEqual(reads, [], "no binary went through readTextFile");
    browser.openPreview(nodes[0].id, cx); await Promise.all(spawned.splice(0));
    assert.ok(kit.strings(browser.renderPreviewPane(t, nodes[0], browser.state.preview, cx)).includes("Video · 2.0 MB"), "the card says what and how big");

    const html = nodes[3];
    browser.openPreview(html.id, cx); await Promise.all(spawned.splice(0));
    assert.deepEqual(reads, ["/a/page.html"], "HTML is read, for its title");
    let pane = browser.renderPreviewPane(t, html, browser.state.preview, cx);
    assert.ok(kit.find(pane, "fbt-pv-html"), "HTML shows a card");
    assert.equal(kit.find(pane, "fbt-pv-code"), null, "not its raw text");
    assert.ok(kit.strings(pane).includes("Studio v1"), "titled by <title>");
    assert.ok(kit.strings(pane).includes("HTML · 4.9 KB"));
    kit.fire(kit.find(pane, "fbt-pv-card-browser"), "on_click", {}, cx);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(kit.plain(execs.at(-1)), ["/usr/bin/open", ["-b", "app.zen-browser.zen", "/a/page.html"]], "Open in browser tries Zen first");
    assert.ok(kit.find(pane, "fbt-pv-card-annotate"), "Annotate offered for HTML");
    kit.fire(kit.find(pane, "fbt-pv-card-source"), "on_click", {}, cx);
    assert.equal(browser.state.preview.mode, "source");
    pane = browser.renderPreviewPane(t, html, browser.state.preview, cx);
    assert.ok(kit.find(pane, "fbt-pv-code"), "View source shows the text");
    assert.ok(kit.find(pane, "fbt-pv-back"), "Back pill closes the preview");
    assert.equal(kit.find(pane, "fbt-pv-pos"), null, "no Prev/Next for a lone HTML file");

    // The selected file's actions: these and no others (no way into Herdr's own Files), Preview the one filled button.
    const lt = new Proxy({}, { get: (_o, key) => key === "solid" ? "#ffffff" : "#888888" });
    const md = node("notes.md");
    const ab = new vctx.FileBrowser({ mod: "mods/x", id: "fba", adapter: { localPath: async (n) => n.path } }, cx);
    ab.setRoots([md], cx);
    ab.state = { ...ab.state, sel: md.id };
    const buttons = kit.walk(kit.find(ab.render(lt, cx), "fba-action-btns")).filter((n) => n.key?.startsWith("fba-act-"));
    eq(buttons.map((b) => b.key.slice("fba-act-".length)), ["preview", "annotate", "nvim", "open", "copy"]);
    eq(buttons.filter((b) => b.style.bg === "#ffffff").map((b) => b.key), ["fba-act-preview"], "Preview is the primary action");
    kit.fire(buttons[0], "on_click", {}, cx); await Promise.all(spawned.splice(0));
    assert.equal(ab.state.preview?.id, md.id, "and opens the preview");
    const head = kit.walk(ab.renderPreviewPane(lt, md, ab.state.preview, cx)).filter((n) => n.style.role === "button").map((n) => n.key);
    eq(head, ["fba-pv-back", "fba-pv-source", "fba-pv-annotate", "fba-pv-nvim", "fba-pv-open", "fba-pv-copy", "fba-pv-expand"], "the preview's buttons");

    // The shared Annotate: a remote file goes by its name there; without a copy nothing starts; a local file and a URL carry no label.
    const annotate = async (n, adapter) => {
      execs.length = 0;
      await vctx.runDefaultAction("annotate", n, { mod: "mods/x", cx, adapter });
      return kit.plain(execs).find(([, a]) => a[1] === "start")?.[1] ?? null;
    };
    const far = node("notes.md", { path: "/home/me/notes.md" }), label = (a) => a.filter((x) => x.startsWith("--feedback-label"));
    let sent = await annotate(far, { machine: () => "box", localPath: async () => "/app/cache/1-notes.md" });
    eq([sent[sent.indexOf("--target") + 1], label(sent)], ["/app/cache/1-notes.md", ["--feedback-label=notes.md"]]);
    sent = await annotate({ ...far, path: "/home/me/a\nb.md" }, { machine: () => "box", localPath: async () => "/app/cache/1-a_b.md" });
    eq(label(sent), ["--feedback-label="], "an unsafe name still marks it remote");
    assert.equal(await annotate(far, { machine: () => "box", localPath: async () => null }), null, "never this machine's file at that path");
    sent = await annotate(far, { machine: () => null, localPath: async () => null });
    eq([sent[sent.indexOf("--target") + 1], label(sent)], ["/home/me/notes.md", []]);
    eq(label(await annotate({ id: "u", name: "u", kind: "url", url: "https://x.dev" }, { machine: () => "box" })), []);

    // A file here, an agent elsewhere or unknown: its name only. Both here: no label.
    const mine = node("own.md", { path: "/h/own.md" }), here = { machine: () => null, localPath: async (n) => n.path, cwd: () => "/h" };
    const cwdOf = (a) => (a.includes("--cwd") ? a[a.indexOf("--cwd") + 1] : null);
    for (const [why, extra, want, cwd] of [
      ["remote address", { terminal: () => "box/t1" }, ["--feedback-label=own.md"], null],
      ["remote address, adapter wrong", { terminal: () => "box/t1", terminalMachine: () => null }, ["--feedback-label=own.md"], null],
      ["unknown machine", { terminal: () => "t1", terminalMachine: () => undefined }, ["--feedback-label=own.md"], null],
      ["known local", { terminal: () => "t1", terminalMachine: () => null }, [], "/h"],
      ["no terminal", { terminal: () => "", terminalMachine: () => undefined }, [], "/h"],
    ]) {
      sent = await annotate(mine, { ...here, ...extra });
      eq([label(sent), cwdOf(sent)], [want, cwd], why);
    }
    const link = { id: "u", name: "u", kind: "url", url: "https://x.dev" };
    eq(label(await annotate(link, { ...here, terminal: () => "box/t1" })), ["--feedback-label="], "a URL to an agent elsewhere: cleaned");
    eq(label(await annotate(link, { ...here, terminal: () => "t1" })), []);
    eq(label(await annotate(link, { ...here, terminal: () => "t1", terminalMachine: () => undefined })), ["--feedback-label="], "unknown: scrubbed");

    // Focus moves after the click, before the work starts and again while it runs: the clicked terminal and its machine stay a pair.
    for (const [from, to, want] of [["box/t1", "t2", ["--feedback-label=own.md"]], ["t2", "box/t1", []]]) {
      let at = from;
      const late = [], lcx = { ...cx, spawn: (fn) => late.push(fn) };
      const sb = new vctx.FileBrowser({ mod: "mods/x", id: "fbs", adapter: { ...here, terminal: () => at, localPath: async (n) => { at = to; return n.path; } } }, lcx);
      sb.setRoots([mine], lcx);
      late.length = 0; execs.length = 0;
      sb.runAction("annotate", mine, lcx);
      at = to;
      for (const fn of late.splice(0)) await fn(lcx);
      sent = kit.plain(execs).find(([, a]) => a[1] === "start")[1];
      eq([sent[sent.indexOf("--terminal") + 1], label(sent)], [from, want], `${from} then ${to}`);
    }

    // 9. Images: linked under appHome() once and shown by that relative path; Prev/Next over images only.
    const imgs = [node("a.png"), node("b.svg"), node("c.jpg"), node("broken.png")];
    const ib = new vctx.FileBrowser({ mod: "mods/x", id: "fbi", adapter: { localPath: async (n) => n.path } }, cx);
    ib.setRoots([{ id: "grp", name: "g", kind: "folder", flat: false, children: [imgs[0], node("x.md"), imgs[1], imgs[2]] }, imgs[3]], cx);
    ib.state = { ...ib.state, open: new Set(["grp"]) }; ib.rebuildRows();
    execs.length = 0;
    ib.openPreview(imgs[0].id, cx); await Promise.all(spawned.splice(0));
    assert.match(ib.previewData.imagePath, /^cache\/fb-preview\/fbi-[\w-]+-1-a\.png$/, "appHome-relative cache path");
    const [cmd, args] = kit.plain(execs[0]);
    assert.equal(cmd, "sh");
    eq([args[3], args[4], args[5]], ["/app/cache/fb-preview", "/a/a.png", ib.previewData.imagePath.split("/").at(-1)], "links the file into appHome()/cache/fb-preview");
    let ip = ib.renderPreviewPane(t, imgs[0], ib.state.preview, cx);
    assert.ok(kit.walk(ip).some((n) => n.kind === "image" && n.source === ib.previewData.imagePath), "image() gets the cached path");
    eq(kit.strings(kit.find(ip, "fbi-pv-pos")), ["1 / 4"], "header counts images only");
    assert.ok(kit.find(ip, "fbi-pv-pill"), "floating Prev/Next pill on images");
    assert.equal(kit.find(ip, "fbi-pv-prev").handlers.on_click, undefined, "Prev disabled at the first");
    const firstPath = ib.previewData.imagePath;
    kit.fire(kit.find(ip, "fbi-pv-pill-next"), "on_click", {}, cx); await Promise.all(spawned.splice(0));
    eq([ib.state.preview.id, ib.state.sel], [imgs[1].id, imgs[1].id], "Next skips x.md, sel follows");
    ib.key({ key: "right" }, cx); await Promise.all(spawned.splice(0));
    assert.equal(ib.state.preview.id, imgs[2].id, "→ steps too");
    assert.equal(ib.stepPreview(1, cx), true, "broken.png is the 4th image");
    await Promise.all(spawned.splice(0));
    assert.equal(ib.previewData.imagePath, null);
    assert.equal(ib.previewData.error, "Couldn't load the image.", "a failed link says so, never a blank pane");
    assert.equal(ib.stepPreview(1, cx), false, "no wrap");
    const n = execs.length;
    ib.openPreview(imgs[0].id, cx); await Promise.all(spawned.splice(0));
    eq([ib.previewData.imagePath, execs.length], [firstPath, n], "a reopened image comes from the map, no shell call");

    // 10. Layout: preview beside the list when wide, under it when narrow, alone when expanded.
    const sized = (w) => { kit.fire(kit.find(ib.render(t, cx), "fbi-root"), "on_size_change", { width: w, height: 600 }, cx); return ib.render(t, cx); };
    let root = sized(900);
    assert.equal(ib.width, 900);
    assert.ok(kit.find(root, "fbi-side"), "side by side at 900");
    assert.ok(kit.find(kit.find(root, "fbi-list-col"), "fbi-list-wrap"), "list in the left column");
    eq([kit.find(root, "fbi-split-pane").style.border_l, kit.find(root, "fbi-split-pane").style.h], [1, undefined]);
    root = sized(600);
    assert.equal(kit.find(root, "fbi-side"), null, "narrow: no side split");
    eq(kit.find(root, "fbi-split-pane").style.h, "58%", "narrow: preview under the list");
    root = sized(680);
    assert.ok(kit.find(root, "fbi-side"), "680 is wide enough");
    ib.setExpanded(true, cx);
    root = ib.render(t, cx);
    eq([kit.find(root, "fbi-side"), kit.find(root, "fbi-list-wrap"), Boolean(kit.find(root, "fbi-pv"))], [null, null, true], "expanded preview fills the browser");
  })();
}
})();
viewCheck.then(() => console.log("ok: shared/file-browser builds nested trees, folds/flattens/filters rows, reduces Vim/preview intents, and parses Plannotator results, classifies previewMode, and previews HTML and binaries as cards, images via the appHome cache, same-kind Prev/Next, and side-by-side when wide")).catch((e) => { console.error(e); process.exit(1); });
