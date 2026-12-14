// Checks for shared/file-browser: tree building, row flattening/folding/filtering,
// Vim keymap + preview intents, reducer transitions, Plannotator parsing, and action defaults.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const modelSrc = fs.readFileSync(path.join(__dirname, "fb-model.js"), "utf8").replace(/^export /gm, "");
const ctx = vm.createContext({ Number, String, Array, Object, Math, JSON, RegExp, Boolean, Set, Map });
vm.runInContext(
  modelSrc + "\nglobalThis.fb = { sortKey, naturalCompare, extOf, codeFenceLang, previewKind, canAnnotateNode, extractPlannotatorUrl, parsePlannotatorResult, shortPath, buildTreeFromPaths, buildRows, findNodeById, leafRows, initialState, keyIntent, reduce };",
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

  // Step wraps around leaf rows: f2 -> f3 -> f1.
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  assert.equal(st.preview.id, "f3");
  st = fb.reduce(st, { type: "step", d: 1 }, rows);
  assert.equal(st.preview.id, "f1");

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

// 6. Contract check on fb-actions.js: Preview is primary, and no Herdr Files button exists.
{
  const actionsSrc = fs.readFileSync(path.join(__dirname, "fb-actions.js"), "utf8");
  assert.ok(!/Herdr Files|t3-files\.open|openInFiles/i.test(actionsSrc), "fb-actions must never include a Herdr Files button");
  assert.match(actionsSrc, /id:\s*"preview".*primary:\s*true/, "Preview must be the primary action");
  const viewSrc = fs.readFileSync(path.join(__dirname, "fb-view.js"), "utf8");
  assert.ok(!/Herdr Files|t3-files\.open/i.test(viewSrc), "fb-view must never render a Herdr Files button");
}

console.log("ok: shared/file-browser builds nested trees, folds/flattens/filters rows, reduces Vim/preview intents, and parses Plannotator results");
