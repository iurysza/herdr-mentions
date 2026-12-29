// Mentions' pure logic (model.js) in plain Node: `node mod/mentions/check-mentions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8").replace(/^export (function|const) /gm, "$1 ");
const ctx = vm.createContext({});
vm.runInContext(src + "\nglobalThis.m = { sanitizeUtf16, safeRange, safeSlice, parseJson, parseSession, buildView, buildArtifacts, buildFileBrowserRoots, stepKey, softPaths, keepExisting, hardPaths, markGone, classify, scan, labelOf, ageOf, resolvePath, pickRow, KINDS, AGENTS, ARTIFACT_CATEGORIES, detectAgent, sessionTitle, extractFlag, piSessionDir, claudeProjectDir, cursorProjectDir, unwrapAgyArg, parseApplyPatchPaths, parseCursorTimestamp, sessionStartOf, compactLabel, artifactCategory, previewSequence, fileTypeLabel, previewKind, audioProgress, formatAudioTime, nextAudioRate, editorLanguage, timeBucket, extractHtmlTitle, plainInline, documentBlocks, tableRows, codeLanguage, textFace, pdfPageCount, coverPlan, coverRect, THUMB_W, THUMB_H, frontMatter, hostOf, externalDomains, opensExternally, linkCard, DEFAULT_EXTERNAL_DOMAINS, normalizeDomain, addDomain, removeDomain, resetDomains, withExternalDomains, shortPath, describeProblem, describePreviewProblem, splitAddress, remoteCachePath, canAnnotateInPlannotator, extractPlannotatorUrl, parsePlannotatorResult };", ctx);
const { sanitizeUtf16, safeRange, safeSlice, parseJson, parseSession, buildView, buildArtifacts, buildFileBrowserRoots, stepKey, softPaths, keepExisting, hardPaths, markGone, classify, scan, labelOf, ageOf, resolvePath, pickRow, detectAgent, sessionTitle, extractFlag, piSessionDir, claudeProjectDir, cursorProjectDir, unwrapAgyArg, parseApplyPatchPaths, parseCursorTimestamp, sessionStartOf, compactLabel, artifactCategory, previewSequence, fileTypeLabel, previewKind, audioProgress, formatAudioTime, nextAudioRate, editorLanguage, timeBucket, extractHtmlTitle, plainInline, documentBlocks, tableRows, codeLanguage, textFace, pdfPageCount, coverPlan, coverRect, THUMB_W, THUMB_H, frontMatter, hostOf, externalDomains, opensExternally, linkCard, DEFAULT_EXTERNAL_DOMAINS, normalizeDomain, addDomain, removeDomain, resetDomains, withExternalDomains, shortPath, describeProblem, describePreviewProblem, splitAddress, remoteCachePath, canAnnotateInPlannotator, extractPlannotatorUrl, parsePlannotatorResult } = ctx.m;
const plain = (x) => JSON.parse(JSON.stringify(x));

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

// ---- a fixture session ----
const HOME = "/Users/u", CWD = "/Users/u/dev/wt/pin";
const T0 = Date.UTC(2026, 10, 23, 16, 0, 0);
const at = (min) => new Date(T0 + min * 60000).toISOString();
const user = (min, text) => ({ type: "message", timestamp: at(min), message: { role: "user", content: [{ type: "text", text }] } });
const asst = (min, ...content) => ({ type: "message", timestamp: at(min), message: { role: "assistant", content } });
const call = (name, args) => ({ type: "toolCall", name, arguments: args });
const text = (t) => ({ type: "text", text: t });
const lines = [
  '{"partial line cut by tail',
  { type: "session", id: "x" },
  user(0, '<hc from="t1">\nread the inbox mod please\n</hc>'),
  asst(1, call("read", { path: "mods/inbox/row-view.js", offset: 40 }), call("bash", { command: "ls mods/inbox/store.js /tmp/pin-lead/shot.png && cat ~/.config/herdr-app/mods/inbox/row-view.js" })),
  asst(2, text("See https://github.com/o/r/pull/2. Also mods/inbox/row-view.js:12 and nothing/here.txt.")),
  user(10, "apply the pin button"),
  asst(11, call("edit", { path: "mods/inbox/row-view.js" }), call("read", { path: "/tmp/pin-lead/after.png" })),
  asst(12, text("I wrote mods/inbox/row-view.js and checked /tmp/pin-lead/after.png"), call("write", { path: "/Users/u/notes/plan.md" })),
].map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
const NOW = T0 + 15 * 60000;
const raw = parseSession(lines, { cwd: CWD, home: HOME, now: NOW, branch: "feat/pin" });
const exists = new Set([`${CWD}/mods/inbox/store.js`, "/tmp/pin-lead/shot.png", `${HOME}/.config/herdr-app/mods/inbox/row-view.js`, `${CWD}/mods/inbox/row-view.js`, "/tmp/pin-lead/after.png"]);
const data = keepExisting(raw, exists);
const find = (turnIdx, name) => data.entries.find((e) => e.turn === data.turns[turnIdx].id && e.name === name);

check("turns open at each user message, labelled readably", () => {
  assert.equal(data.turns.length, 2);
  assert.equal(data.turns[0].label, "read the inbox mod please");
  assert.equal(data.turns[1].label, "apply the pin button");
  assert.match(data.turns[0].time, /^\d\d:\d\d$/);
  assert.ok(data.turns[0].id !== data.turns[1].id);
});

check("labels are trimmed to 48 chars", () => {
  const l = labelOf("x".repeat(80));
  assert.equal(l.length, 48);
  assert.ok(l.endsWith("…"));
});

check("kind priority M > R > S > T inside a turn", () => {
  assert.equal(find(0, "row-view.js").kind, "R"); // read beats the text mention
  assert.equal(find(0, "row-view.js").line, 40);
  assert.equal(find(1, "row-view.js").kind, "M"); // edit beats the text mention after it
  assert.equal(find(1, "after.png").kind, "R");
  assert.equal(data.entries.filter((e) => e.turn === data.turns[0].id && e.name === "row-view.js" && e.root === "wt").length, 1);
});

check("roots: worktree, live setup, scratch, other folder, links", () => {
  assert.deepEqual(plain(data.roots.wt), { label: "pin", tag: "worktree · feat/pin", path: "~/dev/wt/pin" });
  assert.deepEqual(plain(data.roots.live), { label: "~/.config/herdr-app", tag: "live setup", path: "~/.config/herdr-app" });
  assert.deepEqual(plain(data.roots["tmp:/tmp/pin-lead"]), { label: "/tmp/pin-lead", tag: "scratch", path: "/tmp/pin-lead" });
  assert.deepEqual(plain(data.roots["dir:/Users/u/notes"]), { label: "~/notes", tag: "folder", path: "~/notes" });
  assert.equal(data.roots.urls.label, "Links");
  assert.equal(classify("/private/tmp/demo/app/x.js", { cwd: CWD, home: HOME }).id, "tmp:/private/tmp/demo");
  assert.equal(classify("/private/tmp/demo/app/x.js", { cwd: CWD, home: HOME }).dir, "app");
  assert.equal(classify(`${CWD}/a.js`, { cwd: CWD, home: HOME }).tag, "workspace");
  assert.equal(find(0, "row-view.js").dir, "mods/inbox");
});

check("images detected", () => {
  assert.equal(find(0, "shot.png").img, true);
  assert.equal(find(0, "shot.png").kind, "S");
  assert.equal(find(0, "row-view.js").img, false);
});

check("URLs: host as name, path as where, trailing dot cut, no file found inside", () => {
  const u = data.entries.find((e) => e.isUrl);
  assert.equal(u.url, "https://github.com/o/r/pull/2");
  assert.equal(u.name, "github.com");
  assert.equal(u.dir, "/o/r/pull/2");
  assert.equal(data.entries.filter((e) => e.name === "2").length, 0);
});

// ---- Markdown link captions ----
const linkSession = (...messages) => parseSession(messages.map((m) => JSON.stringify(m)).join("\n"), { cwd: CWD, home: HOME, now: NOW });
const LINK = "https://example.com/reports/weekly?lang=pt#summary";
const CAPTION = "Relatório semanal · decisões e ações 📝";

check("inline Markdown captions accompany the same URL, plain URL fallback stays unchanged", () => {
  const links = scan(`[Read the report](${LINK}) and ${LINK}.`).filter((e) => e.url);
  assert.equal(links.length, 2);
  assert.equal(links[0].caption, "Read the report");
  assert.equal(links[0].url, LINK);
  assert.equal(links[1].caption, undefined);
  assert.equal(links[1].url, LINK);
  const d = linkSession(user(0, "Links"), asst(1, text(`Read the report: ${LINK}.`)));
  assert.equal(d.entries[0].name, "example.com");
  assert.equal(d.entries[0].dir, "/reports/weekly?lang=pt#summary");
  assert.equal(d.entries[0].caption, undefined);
});

check("report table captions preserve Unicode and stay paired with their own target", () => {
  const other = "http://example.org/notes";
  const links = scan(`| Report | Notes |\n| --- | --- |\n| [${CAPTION}](${LINK}) | [Notizen für nächste Woche ✓](${other}) |`).filter((e) => e.url);
  assert.deepEqual(plain(links.map(({ caption, url }) => ({ caption, url }))), [
    { caption: CAPTION, url: LINK }, { caption: "Notizen für nächste Woche ✓", url: other },
  ]);
});

check("captions are not capped at the prompt label length or inferred from incomplete links", () => {
  const caption = "A report caption with detailed context. ".repeat(8).trim();
  assert.equal(scan(`[${caption}](${LINK})`)[0].caption, caption);
  assert.equal(scan(`[Unfinished](${LINK}`)[0].caption, undefined);
  assert.equal(scan(`[](${LINK})`)[0].caption, undefined);
});

check("unmatched opening brackets do not become part of a later link caption", () => {
  for (const prefix of ["Type [ then click ", "[".repeat(100000)]) {
    const links = scan(`${prefix}[Report](${LINK})`).filter((e) => e.url);
    assert.equal(links.length, 1);
    assert.equal(links[0].caption, "Report");
    assert.equal(links[0].url, LINK);
  }
});

check("later bare URLs retain captions in a turn, across text blocks and messages", () => {
  const d = linkSession(user(0, "Links"),
    asst(1, text(`[${CAPTION}](${LINK}) then ${LINK}`), text(LINK)), asst(2, text(LINK)));
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].name, CAPTION);
  assert.equal(d.entries[0].url, LINK);
  assert.equal(d.entries[0].ts, T0 + 2 * 60000);
  const v = buildView(d, { q: "decisões" });
  assert.equal(v.cur.name, CAPTION);
  assert.equal(v.cur.url, LINK);
  assert.equal(v.detail.name, CAPTION);
  assert.equal(v.detail.path, LINK);
});

check("captions survive command priority regardless of whether the caption comes first", () => {
  const captioned = text(`[${CAPTION}](${LINK})`), bare = call("bash", { command: `open ${LINK}` });
  for (const content of [[captioned, bare], [bare, captioned]]) {
    const d = linkSession(user(0, "Links"), asst(1, ...content));
    assert.equal(d.entries.length, 1);
    assert.equal(d.entries[0].kind, "S");
    assert.equal(d.entries[0].name, CAPTION);
    assert.equal(d.entries[0].url, LINK);
  }
});

check("a later caption replaces an older one without changing higher-priority command metadata", () => {
  const d = linkSession(user(0, "Links"), asst(1, text(`[Old](${LINK})`)),
    asst(2, call("bash", { command: `open ${LINK}` })), asst(3, text(`[New](${LINK})`)));
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].name, "New");
  assert.equal(d.entries[0].caption, "New");
  assert.equal(d.entries[0].kind, "S");
  assert.equal(d.entries[0].ts, T0 + 2 * 60000);
  assert.equal(d.entries[0].snippet, `open ${LINK}`);
  for (const view of ["turn", "root"]) {
    const v = buildView(d, { view, q: "New" });
    assert.equal(v.cur.name, "New");
    assert.equal(v.cur.url, LINK);
  }
});

check("By root keeps captions from earlier turns, searchable with URL and target intact", () => {
  const d = linkSession(user(0, "Report"), asst(1, text(`[${CAPTION}](${LINK})`)),
    user(5, "Revisit"), asst(6, text(LINK)));
  const v = buildView(d, { view: "root", opened: { "r:urls": true } });
  const links = v.rows.filter((r) => !r.isHeader);
  assert.equal(links.length, 1);
  assert.equal(links[0].name, CAPTION);
  assert.equal(links[0].url, LINK);
  assert.equal(links[0].where, "/reports/weekly?lang=pt#summary");
  assert.equal(links[0].meta, "×2 · 9m");
  assert.equal(v.detail.path, LINK);
  for (const q of ["DECISÕES", "example.com", "lang=pt#summary"]) {
    const filtered = buildView(d, { view: "root", q });
    assert.equal(filtered.cur.name, CAPTION);
    assert.equal(filtered.cur.url, LINK);
    assert.equal(filtered.detail.path, LINK);
  }
});

check("By root retains captions across kind priority and uses the newest caption", () => {
  for (const content of [text(LINK), call("bash", { command: `open ${LINK}` })]) {
    const d = linkSession(user(0, "Report"), asst(1, text(`[${CAPTION}](${LINK})`)),
      user(5, "Revisit"), asst(6, content));
    assert.equal(buildView(d, { view: "root", q: "decisões" }).cur.name, CAPTION);
  }
  const d = linkSession(user(0, "Report"), asst(1, call("bash", { command: `open ${LINK}` })),
    user(5, "Revisit"), asst(6, text(`[${CAPTION}](${LINK})`)),
    user(7, "Rename"), asst(8, text(`[Updated caption](${LINK})`)));
  const v = buildView(d, { view: "root", q: "Updated caption" });
  assert.equal(v.cur.name, "Updated caption");
  assert.equal(v.cur.kind, "S");
  assert.equal(v.cur.url, LINK);
});

check("soft (regex) paths must exist, tool paths stay", () => {
  assert.ok(softPaths(raw).includes(`${CWD}/nothing/here.txt`));
  assert.equal(raw.entries.some((e) => e.name === "here.txt"), true);
  assert.equal(data.entries.some((e) => e.name === "here.txt"), false);
  assert.equal(data.entries.some((e) => e.name === "plan.md"), true); // write, not soft
  assert.equal(softPaths(raw).includes("/Users/u/notes/plan.md"), false);
});

check("ages, paths, snippets", () => {
  assert.equal(find(0, "row-view.js").age, "14m");
  assert.equal(ageOf(10_000), "<1m");
  assert.equal(ageOf(2 * 3600_000), "2h");
  assert.equal(ageOf(3 * 86400_000), "3d");
  assert.equal(resolvePath("~/a/../b.js", CWD, HOME), "/Users/u/b.js");
  assert.equal(resolvePath("./x/y.js", CWD, HOME), `${CWD}/x/y.js`);
  assert.match(find(0, "shot.png").snippet, /ls mods\/inbox\/store\.js/);
  const s = scan("x".repeat(300) + " /tmp/a/b.js " + "y".repeat(300))[0];
  assert.ok(s.snippet.startsWith("…") && s.snippet.endsWith("…") && s.snippet.length < 180);
});

// ---- buildView ----
const allTurnOpen = () => Object.fromEntries(data.turns.map((t) => [t.id, true]));
const allFilesOpen = (d = data) => {
  const opened = {};
  for (let pass = 0; pass < 8; pass++) {
    let added = false;
    for (const r of buildView(d, { view: "files", opened }).rows) {
      if (r.isHeader && !opened[r.id]) { opened[r.id] = true; added = true; }
    }
    if (!added) break;
  }
  return opened;
};

check("groups are collapsed by default; first header is selected", () => {
  const v = buildView(data, { view: "turn" });
  assert.equal(v.rows.length, 2);
  assert.ok(v.rows.every((r) => r.isHeader && r.isClosed));
  assert.equal(v.selId, v.rows[0].id);
  assert.equal(v.detail.isHeader, true);
});

check("By turn: oldest turn first (chat order), files then images, written first", () => {
  const opened = allTurnOpen();
  const v = buildView(data, { view: "turn", opened });
  const heads = v.rows.filter((r) => r.isHeader);
  assert.equal(heads[0].sub, "read the inbox mod please");
  assert.equal(heads[1].sub, "apply the pin button");
  assert.equal(heads[0].num, undefined);
  const t0 = v.rows.slice(1, v.rows.indexOf(heads[1]));
  const t1 = v.rows.slice(v.rows.indexOf(heads[1]) + 1);
  assert.equal(t1[0].kind, "M");
  assert.equal(t1.at(-1).isImg, true);
  assert.ok(t1.findIndex((r) => r.isImg) > t1.findLastIndex((r) => r.isFile));
  // where: dir for the worktree, root label + dir elsewhere
  assert.equal(v.rows.find((r) => r.name === "row-view.js" && r.root === "wt").where, "mods/inbox");
  assert.equal(v.rows.find((r) => r.root === "live").where, "~/.config/herdr-app/mods/inbox");
  assert.equal(v.selId, t0[0].id); // first non-header
  assert.equal(t1[0].name, "plan.md"); // newest written file leads its turn
  const pm = buildView(data, { view: "turn", opened, sel: t1[0].id });
  assert.equal(pm.detail.meta, "written · 3m ago");
  const rv = buildView(data, { view: "turn", opened, sel: t1.find((r) => r.name === "row-view.js").id });
  assert.equal(rv.detail.meta, "written · 4m ago · 2 mentions");
  assert.equal(v.count, new Set(data.entries.map((e) => e.fk)).size);
});

check("Files tree: wt first, live second, links last, nested folders compacted, deduped with ×N and best kind", () => {
  const v = buildView(data, { view: "files", opened: allFilesOpen() });
  const roots = v.rows.filter((r) => r.isRoot).map((h) => h.id);
  assert.equal(roots[0], "r:wt");
  assert.equal(roots[1], "r:live");
  assert.equal(roots.at(-1), "r:urls");
  const sub = v.rows.find((r) => r.isHeader && r.parentId === "r:wt");
  assert.equal(sub.title, "mods/inbox");
  assert.equal(sub.depth, 1);
  const rv = v.rows.filter((r) => r.name === "row-view.js" && r.root === "wt");
  assert.equal(rv.length, 1);
  assert.equal(rv[0].kind, "M");
  assert.equal(rv[0].meta, "×2 · 4m");
  assert.equal(rv[0].where, "");
  assert.equal(rv[0].depth, 2);
  assert.equal(rv[0].parentId, sub.id);
  assert.equal(v.rows.find((r) => r.name === "after.png").meta, "4m");
});

check("Files tree: shared parent directories group, single-file subfolders inline, UUIDs compact", () => {
  const treeLines = [
    user(0, "Inspect agents2 and plannotator"),
    asst(1,
      call("read", { path: `${HOME}/dev/personal/tools/agents2/docs/catalog.md` }),
      call("read", { path: `${HOME}/dev/personal/tools/agents2/docs/guide.md` }),
      call("read", { path: `${HOME}/dev/personal/tools/agents2/src/apply/apply.ts` }),
      call("read", { path: `${HOME}/dev/personal/tools/agents2/pi/agent/extensions/a.ts` }),
      call("read", { path: `${HOME}/.plannotator/inbox/index.json` }),
      call("read", { path: `${HOME}/.plannotator/inbox/projects/agents2/thread.json` }),
      call("read", { path: `${HOME}/.gemini/antigravity-cli/brain/d83e9df2-97c7-4e6c-97c0-ddedfa46399c/.system_generated/logs/transcript.jsonl` }),
      call("read", { path: `${HOME}/.gemini/antigravity-cli/brain/d83e9df2-97c7-4e6c-97c0-ddedfa46399c/.system_generated/steps/5/output.txt` }),
      call("read", { path: "/opt/homebrew/bin/node" }),
    ),
  ].map((l) => JSON.stringify(l)).join("\n");
  const td = parseSession(treeLines, { cwd: CWD, home: HOME, now: NOW });
  const collapsed = buildView(td, { view: "files" });
  const topTitles = collapsed.rows.map((r) => r.title);
  assert.deepEqual(plain(topTitles.slice().sort()), [
    "/opt/homebrew/bin",
    "~/.plannotator/inbox",
    "~/dev/personal/tools/agents2",
    "~/…/d83e9df2…/.system_generated",
  ]);
  // agents2: docs (2 files) stays a folder; single-file src/apply and pi/agent/extensions inline directly with `where`.
  const agentsRoot = collapsed.rows.find((r) => r.title === "~/dev/personal/tools/agents2");
  assert.equal(agentsRoot.count, 4);
  const openedAgents = buildView(td, { view: "files", opened: { [agentsRoot.id]: true } });
  const kids = openedAgents.rows.filter((r) => r.parentId === agentsRoot.id);
  assert.equal(kids[0].isFolder && kids[0].title === "docs" && kids[0].count === 2, true);
  assert.equal(kids.find((r) => r.name === "a.ts").where, "pi/agent/extensions");
  assert.equal(kids.find((r) => r.name === "apply.ts").where, "src/apply");
  // .system_generated: logs/transcript.jsonl and steps/5/output.txt inline directly without 1-file folder wrappers.
  const gemRoot = collapsed.rows.find((r) => r.title.includes("d83e9df2…"));
  const openedGem = buildView(td, { view: "files", opened: { [gemRoot.id]: true } });
  const gemKids = openedGem.rows.filter((r) => r.parentId === gemRoot.id);
  assert.equal(gemKids.find((r) => r.name === "transcript.jsonl").where, "logs");
  assert.equal(gemKids.find((r) => r.name === "output.txt").where, "steps/5");
  assert.equal(compactLabel("brain/d83e9df2-97c7-4e6c-97c0-ddedfa46399c/.system_generated"), "brain/d83e9df2…/.system_generated");
});

check("filter matches name, dir, root label, tag and URL, auto-expanding collapsed groups", () => {
  const names = (q) => buildView(data, { view: "files", q }).rows.filter((r) => !r.isHeader).map((r) => r.name).sort();
  assert.deepEqual(plain(names("store")), ["store.js"]);
  assert.deepEqual(plain(names("SCRATCH")), ["after.png", "shot.png"]);
  assert.deepEqual(plain(names("pull/2")), ["github.com"]);
  assert.deepEqual(plain(names("live setup")), ["row-view.js"]);
  assert.equal(buildView(data, { q: "zzz" }).empty, true);
  assert.equal(buildView(data, { q: "zzz" }).detail, null);
});

check("opening one group shows only its rows (single-file subfolder inlined straight into live root)", () => {
  const v = buildView(data, { view: "files", opened: { "r:live": true } });
  const wt = v.rows.find((r) => r.id === "r:wt");
  const live = v.rows.find((r) => r.id === "r:live");
  const file = v.rows.find((r) => r.parentId === "r:live");
  assert.equal(wt.isHeader && wt.isClosed, true);
  assert.equal(live.isHeader && live.isClosed, false);
  assert.equal(v.rows.filter((r) => r.parentId === "r:wt").length, 0);
  assert.equal(file.name, "row-view.js");
  assert.equal(file.where, "mods/inbox");
  assert.equal(v.selId, file.id);
});

check("selection follows the file across view switches", () => {
  const turn = buildView(data, { view: "turn", opened: allTurnOpen() });
  const store = turn.rows.find((r) => r.name === "store.js");
  const ui = pickRow(store, { view: "turn" });
  const files = buildView(data, { ...ui, view: "files", opened: allFilesOpen() });
  assert.equal(files.cur.name, "store.js");
  assert.equal(files.cur.id, store.fk);
  const back = buildView(data, { ...ui, view: "turn", opened: allTurnOpen(), sel: files.selId, selFile: files.selFile });
  assert.equal(back.selId, store.id);
  const head = buildView(data, { view: "turn", sel: turn.rows[0].id });
  assert.equal(head.cur.isHeader, true);
  assert.equal(head.detail.meta, `${turn.rows[0].count} files`);
});

// ---- stepKey ----
check("j/k/Home/End move and clamp", () => {
  const opened = allFilesOpen();
  const v = buildView(data, { view: "files", opened }), r = v.rows, ids = r.map((x) => x.id);
  assert.equal(stepKey("j", r, ids[1], opened).sel, ids[2]);
  assert.equal(stepKey("ArrowDown", r, ids[1], opened).sel, ids[2]);
  assert.equal(stepKey("k", r, ids[0], opened).sel, ids[0]);
  assert.equal(stepKey("up", r, ids[2], opened).sel, ids[1]);
  assert.equal(stepKey("Home", r, ids[5], opened).sel, ids[0]);
  assert.equal(stepKey("G", r, ids[0], opened).sel, ids.at(-1));
  assert.equal(stepKey("end", r, ids[0], opened).sel, ids.at(-1));
  assert.equal(stepKey("x", r, ids[0], opened), null);
  assert.equal(stepKey("j", [], null), null);
});

check("[ ] jump between top-level groups and 1–9 are disabled", () => {
  const opened = allFilesOpen();
  const r = buildView(data, { view: "files", opened }).rows;
  const heads = r.map((x, i) => (x.isRoot ? i : -1)).filter((i) => i >= 0);
  assert.equal(stepKey("]", r, r[1].id, opened).sel, r[heads[1] + 1].id);
  assert.equal(stepKey("[", r, r[heads[1] + 1].id, opened).sel, r[heads[0] + 1].id);
  assert.equal(stepKey("[", r, r[1].id, opened).sel, r[1].id);
  assert.equal(stepKey("2", r, r[0].id, opened), null);
  assert.equal(stepKey("9", r, r[0].id, opened), null);
  const last = heads.at(-1);
  assert.equal(stepKey("]", r, r[last + 1].id, opened).sel, r[last + 1].id);
});

check("h/l fold, unfold, and step through multi-level tree", () => {
  const opened = allFilesOpen();
  const r = buildView(data, { view: "files", opened }).rows;
  // r[0] is r:wt (depth 0), r[1] is mods/inbox (depth 1), r[2] is row-view.js (depth 2)
  assert.equal(r[0].depth, 0);
  assert.equal(r[1].depth, 1);
  assert.equal(r[2].depth, 2);
  assert.deepEqual(plain(stepKey("h", r, r[0].id, opened)), { toggle: r[0].id });
  assert.equal(stepKey("h", r, r[2].id, opened).sel, r[1].id, "file jumps to its direct folder");
  assert.deepEqual(plain(stepKey("h", r, r[1].id, opened)), { toggle: r[1].id }, "open subfolder folds");
  const subClosed = { ...opened, [r[1].id]: false };
  const rSub = buildView(data, { view: "files", opened: subClosed }).rows;
  assert.equal(stepKey("h", rSub, r[1].id, subClosed).sel, r[0].id, "closed subfolder jumps to parent root");
  assert.equal(stepKey("l", r, r[0].id, opened).sel, r[1].id, "open root steps into subfolder");
  assert.equal(stepKey("l", r, r[1].id, opened).sel, r[2].id, "open subfolder steps into first file");
  assert.equal(stepKey("l", r, r[2].id, opened), null, "file is a leaf");
  const shut = {}, r2 = buildView(data, { view: "files", opened: shut }).rows;
  assert.deepEqual(plain(stepKey("ArrowRight", r2, r2[0].id, shut)), { toggle: r2[0].gid });
  assert.equal(stepKey("left", r2, r2[0].id, shut).sel, r2[0].id);
});

check("assistant before any prompt goes to a fallback turn", () => {
  const d = parseSession(JSON.stringify(asst(1, call("read", { path: "a.js" }))), { cwd: CWD, home: HOME, now: NOW });
  assert.equal(d.turns.length, 1);
  assert.equal(d.turns[0].label, "earlier in the session");
  assert.equal(d.entries[0].path, `${CWD}/a.js`);
});

// ---- multi-agent detection, helpers & parsers ----
check("detectAgent identifies Pi, AGY, Claude, Codex, Cursor and OpenCode", () => {
  assert.equal(detectAgent({ labels: { "pi.session.file": "/tmp/a.jsonl" } }), "pi");
  assert.equal(detectAgent({ status: { app: "antigravity" }, foreground: { argv: ["agy"] } }), "agy");
  assert.equal(detectAgent({ foreground: { argv: ["/Users/u/.local/bin/agy"], name: "agy" } }), "agy");
  assert.equal(detectAgent({ status: { app: "claude-code" }, foreground: { argv: ["claude"], name: "2.1.322" } }), "claude");
  assert.equal(detectAgent({ foreground: { argv: ["codex", "--no-daemon"], name: "codex" } }), "codex");
  assert.equal(detectAgent({ status: { app: "cursor" } }), "cursor");
  assert.equal(detectAgent({ foreground: { argv: ["/Users/u/.local/bin/cursor-agent"], name: "cursor-agent" } }), "cursor");
  assert.equal(detectAgent({ foreground: { argv: ["agent"], name: "agent" } }), "cursor");
  assert.equal(detectAgent({ status: { app: "opencode" }, foreground: { argv: ["opencode"] } }), "opencode");
  assert.equal(detectAgent({}, { program: { key: "opencode" } }), "opencode");
  assert.equal(detectAgent({ foreground: { argv: ["/bin/zsh"], name: "zsh" } }), null);
});

check("slug encoders, flag extraction and start-time parsing", () => {
  assert.equal(piSessionDir("/Users/u/dev/app", HOME), "/Users/u/.pi/agent/sessions/--Users-u-dev-app--");
  assert.equal(claudeProjectDir("/Users/u/.local/share/app", HOME), "/Users/u/.claude/projects/-Users-u--local-share-app");
  assert.equal(cursorProjectDir("/Users/u/.local/share/nice-mermaid.nvim", HOME), "/Users/u/.cursor/projects/Users-u-local-share-nice-mermaid-nvim");
  assert.equal(extractFlag(["agy", "--conversation", "abc-123"], ["--conversation", "-r"]), "abc-123");
  assert.equal(extractFlag(["opencode", "--session=ses_1"], ["-s", "--session"]), "ses_1");
  assert.equal(extractFlag(["claude", "--resume", "--other"], ["--resume"]), null);
  assert.equal(unwrapAgyArg('"/Users/u/a.js"'), "/Users/u/a.js");
  assert.equal(unwrapAgyArg("42"), 42);
  assert.equal(unwrapAgyArg("/raw/path.js"), "/raw/path.js");
  assert.deepEqual(plain(parseApplyPatchPaths("*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** Move to: src/c.ts\n")), ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.ok(Number.isFinite(parseCursorTimestamp("<timestamp>Saturday, Nov 28, 2026, 2:34 PM (UTC+1)</timestamp>")));
  assert.ok(Number.isFinite(sessionStartOf('{"type":"USER_INPUT","created_at":"2026-11-29T12:15:30Z"}')));
  assert.ok(Number.isFinite(sessionStartOf("", "rollout-2026-11-28T13-47-07-01a22231.jsonl")));
});

check("parseSession: Antigravity CLI (agy) transcript with JSON-encoded tool args and file:// links", () => {
  const agyLines = [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: at(0), content: "<USER_REQUEST>\nFix the panel layout\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", created_at: at(1), tool_calls: [
      { name: "read_file", args: { Path: JSON.stringify(`${CWD}/src/panel.js`), StartLine: "15" } },
      { name: "edit_file", args: { Path: JSON.stringify(`${CWD}/src/panel.js`), Target: '"a"', Replacement: '"b"' } },
      { name: "write_file", args: { Path: JSON.stringify(`${CWD}/src/new.js`), Content: '"hi"' } },
      { name: "run_command", args: { CommandLine: JSON.stringify("cat mods/cmd.js && open https://antigravity.google/docs") } },
    ] },
    { step_index: 2, source: "MODEL", type: "GENERIC", created_at: at(1), content: "Command output: ignore /tmp/noise/output.txt" },
    { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", created_at: at(2), content: `Updated [panel.js](file://${CWD}/src/panel.js#L20-L30) and [guide.md](file://${CWD}/docs/guide.md#L10).` },
  ].map((l) => JSON.stringify(l)).join("\n");
  const rawAgy = parseSession(agyLines, { cwd: CWD, home: HOME, now: NOW });
  const d = keepExisting(rawAgy, new Set([`${CWD}/mods/cmd.js`, `${CWD}/docs/guide.md`]));
  assert.equal(d.turns.length, 1);
  assert.equal(d.turns[0].label, "Fix the panel layout");
  assert.equal(d.entries.find((e) => e.name === "panel.js").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "panel.js").line, 15);
  assert.equal(d.entries.find((e) => e.name === "new.js").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "cmd.js").kind, "S");
  assert.equal(d.entries.find((e) => e.name === "guide.md").kind, "T");
  assert.equal(d.entries.find((e) => e.name === "guide.md").line, 10);
  assert.equal(d.entries.find((e) => e.isUrl).url, "https://antigravity.google/docs");
  assert.equal(d.entries.some((e) => e.name === "output.txt"), false, "tool output GENERIC skipped");
});

check("parseSession: Claude Code JSONL skips tool_result and sidechain records", () => {
  const claudeLines = [
    { type: "user", isSidechain: false, timestamp: at(0), message: { role: "user", content: "Inspect the auth flow" } },
    { type: "assistant", isSidechain: false, timestamp: at(1), message: { role: "assistant", content: [
      { type: "tool_use", name: "Read", input: { file_path: `${CWD}/src/auth.ts`, offset: 12 } },
      { type: "tool_use", name: "Edit", input: { file_path: `${CWD}/src/auth.ts`, old_string: "a", new_string: "b" } },
      { type: "tool_use", name: "Bash", input: { command: "node scripts/check.js" } },
      { type: "tool_use", name: "WebFetch", input: { url: "https://docs.anthropic.com/claude" } },
    ] } },
    { type: "user", isSidechain: false, timestamp: at(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] } },
    { type: "assistant", isSidechain: true, timestamp: at(2), message: { role: "assistant", content: [{ type: "tool_use", name: "Write", input: { file_path: `${CWD}/sidechain.ts` } }] } },
    { type: "assistant", isSidechain: false, timestamp: at(3), message: { role: "assistant", content: [{ type: "text", text: "See [Claude docs](https://docs.anthropic.com/claude) and README.md." }] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const rawClaude = parseSession(claudeLines, { cwd: CWD, home: HOME, now: NOW });
  const d = keepExisting(rawClaude, new Set([`${CWD}/scripts/check.js`, `${CWD}/README.md`]));
  assert.equal(d.turns.length, 1, "tool_result did not open a second turn");
  assert.equal(d.turns[0].label, "Inspect the auth flow");
  assert.equal(d.entries.find((e) => e.name === "auth.ts").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "auth.ts").line, 12);
  assert.equal(d.entries.find((e) => e.name === "check.js").kind, "S");
  assert.equal(d.entries.find((e) => e.isUrl).name, "Claude docs");
  assert.equal(d.entries.some((e) => e.name === "sidechain.ts"), false, "sidechain ignored");
});

check("parseSession: Codex rollout parses apply_patch, exec wrapper, function_call and filters boilerplate", () => {
  const codexLines = [
    { type: "session_meta", timestamp: at(0), payload: { cwd: CWD } },
    { type: "response_item", timestamp: at(0), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\n\n<INSTRUCTIONS>..." }] } },
    { type: "response_item", timestamp: at(0), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<recommended_plugins>\n- Foo" }] } },
    { type: "event_msg", timestamp: at(1), payload: { type: "user_message", message: "Patch the config" } },
    { type: "response_item", timestamp: at(1), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Patch the config" }] } },
    { type: "response_item", timestamp: at(2), payload: { type: "custom_tool_call", name: "apply_patch", input: `*** Begin Patch\n*** Update File: ${CWD}/config.toml\n@@\n-a\n+b\n` } },
    { type: "response_item", timestamp: at(2), payload: { type: "custom_tool_call", name: "exec", input: `await tools.exec_command({cmd: "cat ${CWD}/scripts/run.sh"});` } },
    { type: "response_item", timestamp: at(3), payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "open https://openai.com/codex" }) } },
    { type: "response_item", timestamp: at(4), payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `Done updating ${CWD}/config.toml.` }] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const rawCodex = parseSession(codexLines, { cwd: CWD, home: HOME, now: NOW });
  const d = keepExisting(rawCodex, new Set([`${CWD}/scripts/run.sh`, `${CWD}/config.toml`]));
  assert.equal(d.turns.length, 1, "boilerplate skipped and duplicate user turn merged");
  assert.equal(d.turns[0].label, "Patch the config");
  assert.equal(d.entries.find((e) => e.name === "config.toml").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "run.sh").kind, "S");
  assert.equal(d.entries.find((e) => e.isUrl).url, "https://openai.com/codex");
});

check("parseSession: Cursor transcript parses <timestamp>/<user_query> and tool_use blocks", () => {
  const cursorLines = [
    { role: "user", message: { content: [{ type: "text", text: "<timestamp>Saturday, Nov 28, 2026, 2:34 PM (UTC+1)</timestamp>\n<user_query>\nRefactor the parser\n</user_query>" }] } },
    { role: "assistant", message: { content: [
      { type: "tool_use", name: "Read", input: { path: `${CWD}/src/parser.js`, offset: 5 } },
      { type: "tool_use", name: "StrReplace", input: { path: `${CWD}/src/parser.js`, old_string: "x", new_string: "y" } },
      { type: "tool_use", name: "Write", input: { path: `${CWD}/src/helper.js`, contents: "export {}" } },
      { type: "tool_use", name: "Shell", input: { command: "node test/parser.test.js" } },
      { type: "text", text: "See https://cursor.com/docs for details." },
    ] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const rawCursor = parseSession(cursorLines, { cwd: CWD, home: HOME, now: NOW });
  const d = keepExisting(rawCursor, new Set([`${CWD}/test/parser.test.js`]));
  assert.equal(d.turns.length, 1);
  assert.equal(d.turns[0].label, "Refactor the parser");
  assert.equal(d.entries.find((e) => e.name === "parser.js").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "parser.js").line, 5);
  assert.equal(d.entries.find((e) => e.name === "helper.js").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "parser.test.js").kind, "S");
  assert.equal(d.entries.find((e) => e.isUrl).url, "https://cursor.com/docs");
});

check("parseSession: OpenCode exported messages and parts", () => {
  const ocLines = [
    { oc_type: "user", ts: T0, data: { text: "Audit the hooks" } },
    { oc_type: "assistant", ts: T0 + 60000, data: { content: [
      { type: "tool", name: "read", state: { input: { path: `${CWD}/hooks.json` } } },
      { type: "tool", name: "edit", state: { input: { path: `${CWD}/hooks.json` } } },
      { type: "tool", name: "shell", state: { input: { command: "cat scripts/sync.sh" } } },
      { type: "tool", name: "webfetch", state: { input: { url: "https://opencode.ai/docs" } } },
      { type: "text", text: "Checked hooks." },
    ] } },
    { oc_type: "part", ts: T0 + 120000, data: { type: "tool", name: "cursor_readLints", state: { input: { paths: [`${CWD}/src/lint.ts`] } } } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const rawOc = parseSession(ocLines, { cwd: CWD, home: HOME, now: NOW });
  const d = keepExisting(rawOc, new Set([`${CWD}/scripts/sync.sh`]));
  assert.equal(d.turns.length, 1);
  assert.equal(d.turns[0].label, "Audit the hooks");
  assert.equal(d.entries.find((e) => e.name === "hooks.json").kind, "M");
  assert.equal(d.entries.find((e) => e.name === "sync.sh").kind, "S");
  assert.equal(d.entries.find((e) => e.name === "lint.ts").kind, "R");
  assert.equal(d.entries.find((e) => e.isUrl).url, "https://opencode.ai/docs");
});

check("sessionTitle prefers human pane/tab/status names and skips generic shells, numbers, and prompts", () => {
  assert.equal(sessionTitle({ pane_name: "Mentions Redesign", tab_name: "1" }, null, "Antigravity"), "Mentions Redesign");
  assert.equal(sessionTitle({ pane_name: null, tab_name: "Mentions UI Support" }, null, "Antigravity"), "Mentions UI Support");
  assert.equal(sessionTitle({ tab_name: "1", title: "iurysouza@mac:~/dev" }, { status: { msg: "Fix auth race" } }, "Antigravity"), "Fix auth race");
  assert.equal(sessionTitle({ tab_name: "agy", title: "zsh" }, null, "Antigravity"), "Antigravity");
  assert.equal(sessionTitle(null, null, ""), "Current session");
});

check("artifactCategory, fileTypeLabel, previewKind and editorLanguage classify every media type", () => {
  assert.equal(artifactCategory({ path: "/tmp/shot.png" }), "images");
  assert.equal(fileTypeLabel({ path: "/tmp/shot.png" }), "PNG image");
  assert.equal(previewKind({ path: "/tmp/shot.png" }), "image");
  assert.equal(artifactCategory({ path: "/tmp/demo.mp4" }), "videos");
  assert.equal(fileTypeLabel({ path: "/tmp/demo.mp4" }), "MP4 video");
  assert.equal(previewKind({ path: "/tmp/demo.mp4" }), "video");
  assert.equal(artifactCategory({ path: "/tmp/report.html" }), "pages");
  assert.equal(fileTypeLabel({ path: "/tmp/report.html" }), "HTML page");
  assert.equal(previewKind({ path: "/tmp/report.html" }), "html");
  assert.equal(artifactCategory({ isUrl: true, url: "https://example.com" }), "pages");
  assert.equal(fileTypeLabel({ isUrl: true, url: "https://example.com" }), "Web page");
  assert.equal(previewKind({ isUrl: true, url: "https://example.com" }), "url");
  assert.equal(artifactCategory({ path: "/tmp/plan.md" }), "documents");
  assert.equal(fileTypeLabel({ path: "/tmp/plan.md" }), "Markdown");
  assert.equal(previewKind({ path: "/tmp/plan.md" }), "markdown");
  assert.equal(artifactCategory({ path: "/tmp/spec.pdf" }), "documents");
  assert.equal(fileTypeLabel({ path: "/tmp/spec.pdf" }), "PDF");
  assert.equal(previewKind({ path: "/tmp/spec.pdf" }), "pdf");
  assert.equal(artifactCategory({ path: "/tmp/app.tsx" }), "other");
  assert.equal(fileTypeLabel({ path: "/tmp/app.tsx" }), "TSX");
  assert.equal(previewKind({ path: "/tmp/app.tsx" }), "text");
  assert.equal(editorLanguage("app.tsx"), "js");
  assert.equal(editorLanguage("Makefile"), "makefile");
});

check("timeBucket groups Today, Yesterday, and short date labels cleanly", () => {
  const now = new Date(2026, 10, 29, 15, 30, 0).getTime();
  assert.equal(timeBucket(new Date(2026, 10, 29, 9, 0, 0).getTime(), now), "Today");
  assert.equal(timeBucket(new Date(2026, 10, 28, 22, 0, 0).getTime(), now), "Yesterday");
  assert.equal(timeBucket(new Date(2026, 10, 26, 12, 0, 0).getTime(), now), "Nov 26");
  assert.equal(timeBucket(new Date(2025, 4, 3, 12, 0, 0).getTime(), now), "May 3, 2025");
});

check("documentBlocks renders Markdown as a mini page: marks stripped, headings, ticked lists; extractHtmlTitle grabs <title> or <h1>", () => {
  assert.equal(plainInline("All **four** _pieces_ `fit` [here](https://x.test) ![pic](a.png) ~~gone~~"), "All four pieces fit here gone");
  const blocks = plain(documentBlocks("---\ntitle: ignored\n---\n\n# Daily Report\n\nAll **four** pieces [fit](https://x.test).\n\n```js\nskip()\n```\n| a | b |\n## Next\n- [x] Ship *it*\n- [ ] Test\n- plain\n> quoted `code`\n---\n"));
  assert.deepEqual(blocks, [
    { kind: "h1", text: "Daily Report" },
    { kind: "p", text: "All four pieces fit." },
    { kind: "h2", text: "Next" },
    { kind: "li", text: "Ship it", checked: true },
    { kind: "li", text: "Test", checked: false },
    { kind: "li", text: "plain" },
    { kind: "p", text: "quoted code" },
  ]);
  assert.equal(documentBlocks("## Not first-level\n").at(0).kind, "h2", "only a leading # is the page title");
  assert.deepEqual(plain(documentBlocks("a **b**\n\n c\n", false)), [{ kind: "p", text: "a **b**" }, { kind: "p", text: "c" }], "plain text keeps its marks");
  assert.equal(extractHtmlTitle("<html><head><title>  PR Explainer  </title></head><body><h1>Ignored</h1></body></html>"), "PR Explainer");
  assert.equal(extractHtmlTitle("<html><body><h1>Fallback Heading</h1></body></html>"), "Fallback Heading");
});

check("tableRows parses CSV (quotes, escaped quotes) and TSV, capped to rows x cols with long cells cut", () => {
  const rows = plain(tableRows('name,"city, state",note,a,b,c\nAda,"London, UK","said ""hi""",1,2,3\n\nBob,Rio,' + "x".repeat(40) + "\n", false, 5, 4));
  assert.deepEqual(rows[0], ["name", "city, state", "note", "a"]);
  assert.deepEqual(rows[1], ["Ada", "London, UK", 'said "hi"', "1"]);
  assert.equal(rows.length, 3, "blank lines skipped");
  assert.equal(rows[2][2].length, 24);
  assert.ok(rows[2][2].endsWith("\u2026"));
  assert.deepEqual(plain(tableRows("a\tb\n1\t2", true)), [["a", "b"], ["1", "2"]]);
  assert.equal(tableRows(Array.from({ length: 20 }, (_, i) => `r${i},x`).join("\n"), false, 5).length, 5);
});

check("codeLanguage and textFace pick the card face; type labels read like Plannotator's", () => {
  assert.equal(codeLanguage("/a/b.ts"), "TypeScript");
  assert.equal(codeLanguage("Main.kt"), "Kotlin");
  assert.equal(codeLanguage("x.py"), "Python");
  assert.equal(codeLanguage("build.gradle.kts"), "Kotlin");
  assert.equal(codeLanguage("notes.md"), "");
  assert.equal(codeLanguage("data.csv"), "");
  const code = plain(textFace("a.kt", "package x\n\tfun main() {}\n" + "\n".repeat(3) + Array.from({ length: 20 }, (_, i) => `val v${i} = ${i}`).join("\n")));
  assert.equal(code.kind, "code");
  assert.equal(code.lang, "Kotlin");
  assert.equal(code.lines.length, 8);
  assert.equal(code.lines[1], "  fun main() {}", "tabs become two spaces");
  assert.equal(textFace("t.csv", "a,b\n1,2").kind, "table");
  assert.equal(textFace("t.tsv", "a\tb").rows[0][1], "b");
  const doc = textFace("plan.md", "# Plan\n- [ ] one");
  assert.equal(doc.kind, "doc");
  assert.equal(doc.markdown, true);
  assert.equal(textFace("a.md", "   \n"), null);
  assert.equal(fileTypeLabel({ path: "/x/a.csv" }), "CSV table");
  assert.equal(fileTypeLabel({ path: "/x/a.ts" }), "TypeScript");
  assert.equal(fileTypeLabel({ path: "/x/a.md" }), "Markdown");
  assert.equal(fileTypeLabel({ path: "/x/a.png" }), "PNG image");
  assert.equal(fileTypeLabel({ path: "/x/a.html" }), "HTML page");
  assert.equal(fileTypeLabel({ path: "/x/a.pdf" }), "PDF");
});

check("pdfPageCount reads /Type /Pages /Count in any key order, else counts /Type /Page", () => {
  assert.equal(pdfPageCount("1 0 obj << /Kids [3 0 R] /Count 3 /Type /Pages >> endobj << /Type /Pages /Count 1 >>"), 3);
  assert.equal(pdfPageCount("<< /Type /Page >> << /Type /Page /Parent 2 0 R >>"), 2);
  assert.equal(pdfPageCount("not a pdf"), null);
});

check("coverPlan crops any picture to exactly the card shape with no distortion, top kept for pages", () => {
  assert.ok(THUMB_W / THUMB_H > 1.4 && THUMB_W / THUMB_H < 2.2, "a wide card shape");
  const sq = plain(coverPlan(960, 960));
  assert.deepEqual(sq.scaled, { w: THUMB_W, h: THUMB_W }, "a square scales to the width");
  assert.deepEqual(sq.args, ["--resampleWidth", String(THUMB_W), "-c", String(THUMB_H), String(THUMB_W), "--cropOffset", "1", "0"]);
  assert.ok(!plain(coverPlan(960, 960, THUMB_W, THUMB_H, "center")).args.includes("--cropOffset"), "photos crop centred");
  const wide = plain(coverPlan(2000, 500));
  assert.deepEqual(wide.args, ["--resampleHeight", String(THUMB_H), "-c", String(THUMB_H), String(THUMB_W)]);
  for (const [w, h] of [[480, 480], [1200, 2400], [3000, 400], [THUMB_W, THUMB_H]]) {
    const p = coverPlan(w, h);
    assert.ok(p.scaled.w >= THUMB_W && p.scaled.h >= THUMB_H, `${w}x${h} covers`);
    assert.ok(Math.abs(p.scaled.w / p.scaled.h - w / h) < 0.01 * (w / h), `${w}x${h} keeps its aspect`);
  }
  assert.equal(coverPlan(0, 10), null);
  // A wider box than the picture: drawn wider, cropped at the bottom, never above the top.
  const r = plain(coverRect(400, 112));
  assert.equal(r.w >= 400 && r.h >= 112, true);
  assert.equal(r.top, 0);
  assert.equal(Math.abs(r.w / r.h - THUMB_W / THUMB_H) < 0.02, true);
  const tall = plain(coverRect(120, 112, THUMB_W, THUMB_H, "center"));
  assert.ok(tall.h >= 112 && tall.h <= 113);
  assert.ok(tall.left < 0 && tall.w >= 120);
});

check("buildArtifacts counts categories, filters by category and search, groups by day, and supports flat stepKey", () => {
  const now = new Date(2026, 10, 29, 16, 0, 0).getTime();
  const iso = (d) => d.toISOString();
  const artLines = [
    { type: "message", timestamp: iso(new Date(2026, 10, 27, 10, 0, 0)), message: { role: "user", content: [{ type: "text", text: "Earlier work" }] } },
    { type: "message", timestamp: iso(new Date(2026, 10, 27, 10, 5, 0)), message: { role: "assistant", content: [
      call("write", { path: `${CWD}/demo.mp4` }),
      call("write", { path: `${CWD}/explainer.html` }),
    ] } },
    { type: "message", timestamp: iso(new Date(2026, 10, 28, 14, 0, 0)), message: { role: "user", content: [{ type: "text", text: "Yesterday" }] } },
    { type: "message", timestamp: iso(new Date(2026, 10, 28, 14, 5, 0)), message: { role: "assistant", content: [
      call("write", { path: `${CWD}/shot.png` }),
      text("See https://example.com/live"),
    ] } },
    { type: "message", timestamp: iso(new Date(2026, 10, 29, 15, 0, 0)), message: { role: "user", content: [{ type: "text", text: "Today" }] } },
    { type: "message", timestamp: iso(new Date(2026, 10, 29, 15, 10, 0)), message: { role: "assistant", content: [
      call("write", { path: `${CWD}/report.md` }),
      call("edit", { path: `${CWD}/main.js` }),
    ] } },
  ].map((l) => JSON.stringify(l)).join("\n");
  const ad = parseSession(artLines, { cwd: CWD, home: HOME, now });
  const all = buildArtifacts(ad);
  assert.equal(all.view, "artifacts");
  assert.deepEqual(plain(all.counts), { all: 6, images: 1, videos: 1, pages: 2, documents: 1, other: 1 });
  assert.deepEqual(plain(all.sections.map((s) => s.label)), ["Today", "Yesterday", "Nov 27"]);
  const pages = buildArtifacts(ad, { category: "pages" });
  assert.equal(pages.rows.length, 2);
  assert.equal(pages.counts.all, 6, "category counts stay visible across category clicks");
  const search = buildArtifacts(ad, { q: "html" });
  assert.equal(search.rows.length, 1);
  assert.equal(search.rows[0].name, "explainer.html");
  // Flat grid left/right navigation
  assert.equal(stepKey("l", all.rows, all.rows[0].id).sel, all.rows[1].id);
  assert.equal(stepKey("h", all.rows, all.rows[1].id).sel, all.rows[0].id);
});

check("front matter is skipped even when long or cut short; a front-matter-only SKILL.md shows its name and description", () => {
  const long = "---\nname: gemini-api-cli\ndescription: >-\n  Call the Gemini API\n  from the shell.\nmetadata:\n" + "  k: v\n".repeat(900) + "---\n\n# Gemini API\n\nBody line.\n";
  assert.equal(long.length > 6144, true);
  assert.deepEqual(plain(documentBlocks(long)).slice(0, 2), [{ kind: "h1", text: "Gemini API" }, { kind: "p", text: "Body line." }]);
  const cut = long.slice(0, 3000); // the read stopped inside the front matter
  assert.deepEqual(plain(documentBlocks(cut)), [{ kind: "h1", text: "gemini-api-cli" }, { kind: "p", text: "Call the Gemini API from the shell." }]);
  assert.deepEqual(plain(frontMatter("---\nname: \"x\"\n---\nhi").meta), { name: "x" });
  assert.equal(frontMatter("no front matter").body, "no front matter");
  assert.equal(documentBlocks("---\nfoo: 1\n---\n").length, 0, "nothing to show stays empty");
  assert.deepEqual(plain(documentBlocks("a ---\nb", false)), [{ kind: "p", text: "a ---" }, { kind: "p", text: "b" }], "plain text keeps its dashes");
});

check("open_externally setting: defaults, cleaning, and host-suffix matching", () => {
  assert.deepEqual(plain(externalDomains({})), plain(DEFAULT_EXTERNAL_DOMAINS));
  assert.deepEqual(plain(externalDomains({ mentions: { open_externally: "github.com" } })), plain(DEFAULT_EXTERNAL_DOMAINS), "non-list keeps defaults");
  assert.deepEqual(plain(externalDomains({ mentions: { open_externally: [" HTTPS://www.GitHub.com/x ", 3, "", "*.Corp.io"] } })), ["github.com", "*.corp.io"]);
  assert.deepEqual(plain(externalDomains({ mentions: { open_externally: [] } })), [], "an empty list turns it off");
  const d = DEFAULT_EXTERNAL_DOMAINS;
  assert.equal(hostOf("https://user@WWW.GitHub.com:443/a"), "github.com");
  for (const u of ["https://github.com/o/r/pull/1", "https://gist.github.com/x", "https://sumupteam.atlassian.net/browse/SA-1", "https://sumup.slack.com/archives/C1", "https://app.slack.com/client/T1/C1", "https://linear.app/x/issue/AB-1", "https://www.notion.so/p", "https://docs.google.com/document/d/1"]) {
    assert.equal(opensExternally(u, d), true, u);
  }
  for (const u of ["https://notgithub.com/x", "https://github.com.evil.io/x", "https://atlassian.net.evil.io/", "https://example.com/", "mailto:a@github.com", "file:///github.com", ""]) {
    assert.equal(opensExternally(u, d), false, u);
  }
  assert.equal(opensExternally("https://github.com/x", []), false);
});

check("linkCard titles a sign-in link from its URL: GitHub PR/issue/actions/repo, Jira key, Slack channel", () => {
  const pick = (u) => { const c = linkCard(u); return [c.site, c.kicker, c.title, c.sub]; };
  assert.deepEqual(pick("https://github.com/sumup/mobile-platform-images/pull/81"), ["GitHub", "Pull request", "sumup/mobile-platform-images #81", ""]);
  assert.deepEqual(pick("https://github.com/sumup/r/pull/75/files"), ["GitHub", "Pull request", "sumup/r #75", "Files changed"]);
  assert.deepEqual(pick("https://github.com/o/r/issues/12#issuecomment-1"), ["GitHub", "Issue", "o/r #12", ""]);
  assert.deepEqual(pick("https://github.com/o/r/actions/runs/123456/job/789"), ["GitHub", "Actions job", "o/r", "Run 123456"]);
  assert.deepEqual(pick("https://github.com/o/r/actions/runs/123456"), ["GitHub", "Actions run", "o/r", "Run 123456"]);
  assert.deepEqual(pick("https://github.com/o/r"), ["GitHub", "Repository", "o/r", ""]);
  assert.deepEqual(pick("https://github.com/o/r/blob/main/src/a.kt"), ["GitHub", "File", "src/a.kt", "o/r @ main"]);
  assert.deepEqual(pick("https://github.com/o"), ["GitHub", "Profile", "o", ""]);
  assert.deepEqual(pick("https://sumupteam.atlassian.net/browse/SA-132612"), ["Jira", "Issue", "SA-132612", "sumupteam"]);
  assert.deepEqual(pick("https://x.atlassian.net/jira/software/projects/SA/boards/1?selectedIssue=SA-9"), ["Jira", "Issue", "SA-9", "x"]);
  assert.equal(linkCard("https://x.atlassian.net/wiki/spaces/ENG/pages/1/Release+Notes").title, "Release Notes");
  assert.deepEqual(pick("https://sumup.slack.com/archives/C0123ABC/p1700000000000"), ["Slack", "Message", "#C0123ABC", "sumup"]);
  assert.deepEqual(pick("https://sumup.slack.com/archives/C0123ABC"), ["Slack", "Channel", "#C0123ABC", "sumup"]);
  assert.deepEqual(pick("https://app.slack.com/client/T1/C2"), ["Slack", "Channel", "#C2", ""]);
  assert.equal(linkCard("https://linear.app/acme/issue/eng-12/fix").title, "ENG-12");
  assert.equal(linkCard("https://www.notion.so/acme/Launch-plan-0123456789abcdef0123456789abcdef").title, "Launch plan");
  assert.equal(linkCard("https://docs.google.com/spreadsheets/d/1/edit").site, "Google Sheets");
  assert.match(linkCard("https://github.com/o/r").brand, /^#[0-9a-f]{6}$/);
});

check("describeProblem maps raw errors to calm titles; a missing session file is a wait, not an error", () => {
  const H = "/Users/iurysouza";
  const file = `${H}/.pi/agent/sessions/--Users-iurysouza-.local-share-grokbot-bridge-ai-artifacts-ihp1--/2026-11-30T11-06-10-536Z_01a22c22-3ae8-7052-91c2-ebb9ca40f873.jsonl`;
  const wait = describeProblem(new Error(`Session file not found: ${file}`), H);
  assert.equal(wait.tone, "wait");
  assert.equal(wait.title, "Waiting for this session\u2026");
  assert.ok(wait.detail.startsWith("~/.pi/agent/sessions/") && wait.detail.includes("\u2026") && wait.detail.endsWith("f873.jsonl") && wait.detail.length <= 56, wait.detail);
  assert.equal(describeProblem("no Pi session within 4s of process start (cands )", H).tone, "wait");
  const pick = (e) => { const p = describeProblem(e, H); return [p.tone, p.title]; };
  assert.deepEqual(pick("Unsupported agent in t99 (zsh)."), ["error", "Agent not supported"]);
  assert.equal(describeProblem("Unsupported agent in t99 (zsh).", H).detail, "t99 runs zsh");
  assert.deepEqual(pick("Cannot read OpenCode session."), ["error", "Can't read OpenCode's database"]);
  assert.deepEqual(pick("Error: database is locked (OpenCode)"), ["error", "Can't read OpenCode's database"]);
  assert.deepEqual(pick("Cannot read Claude Code session."), ["error", "Can't read this session"]);
  assert.deepEqual(pick("tail: /Users/iurysouza/x.jsonl: Permission denied"), ["error", "Can't read this session"]);
  assert.equal(describeProblem("tail: /Users/iurysouza/x.jsonl: Permission denied", H).detail, "~/x.jsonl:");
  assert.deepEqual(pick(`No Claude Code session found for ${H}/dev/app.`), ["error", "No Claude Code session found"]);
  assert.equal(describeProblem(`No Claude Code session found for ${H}/dev/app.`, H).detail, "~/dev/app");
  assert.deepEqual(pick("No Cursor transcript found for /x."), ["error", "No Cursor session found"]);
  assert.deepEqual(pick("no foreground pid/cwd (not an agent?)"), ["error", "No agent in this terminal"]);
  assert.deepEqual(pick("hc get failed: no such terminal"), ["error", "Can't reach this terminal"]);
  assert.deepEqual(pick("boom\nstack"), ["error", "Something went wrong"]);
  for (const e of ["x", "Unsupported agent in t1 (y).", `Session file not found: ${file}`]) assert.equal(describeProblem(e, H).detail.includes("\n"), false);
});

check("shortPath keeps ~ and both ends; preview problems read plainly", () => {
  assert.equal(shortPath("/Users/u/a/b.md", "/Users/u"), "~/a/b.md");
  assert.equal(shortPath("/Users/uu/a", "/Users/u"), "/Users/uu/a", "only a whole home segment becomes ~");
  const long = shortPath("/" + "a".repeat(100) + "/end.md", "", 30);
  assert.equal(long.length, 30);
  assert.ok(long.endsWith("end.md") && long.includes("\u2026"));
  const pp = (e) => describePreviewProblem(e, "/Users/u/x.md", "/Users/u");
  assert.equal(pp("This file is no longer on disk.").title, "File no longer on disk");
  assert.equal(pp("This file is no longer on disk.").detail, "~/x.md");
  assert.equal(pp("This file is larger than 1 MB, too large to preview inline.").title, "Too large to preview");
  assert.equal(pp("This is a binary file, so there's no text to preview inline.").title, "No text to preview");
  assert.equal(pp("Image preview unavailable.").title, "Can't show this image");
  assert.equal(pp("Couldn't read this file for preview.").title, "Can't preview this file");
});

check("splitAddress reads the machine off a terminal address; remoteCachePath is stable, per machine and safe", () => {
  assert.deepEqual(plain(splitAddress("jetson-nano/t101")), { machine: "jetson-nano", id: "t101" });
  assert.deepEqual(plain(splitAddress("t17b")), { machine: null, id: "t17b" });
  assert.deepEqual(plain(splitAddress("m/a/b")), { machine: "m", id: "a/b" }, "only the first / splits");
  assert.deepEqual(plain(splitAddress("/t1")), { machine: null, id: "/t1" });
  assert.deepEqual(plain(splitAddress(null)), { machine: null, id: "" });
  const a = remoteCachePath("cache/mentions", "v1", "jetson-nano", "/Users/x/My Shot.png");
  assert.match(a, /^cache\/mentions\/v1-remote\/jetson-nano\/[0-9a-f]{8}-My_Shot\.png$/);
  assert.equal(remoteCachePath("cache/mentions", "v1", "jetson-nano", "/Users/x/My Shot.png"), a, "same file, same copy");
  assert.notEqual(remoteCachePath("cache/mentions", "v1", "jetson-nano", "/Users/y/My Shot.png"), a, "same name elsewhere gets its own copy");
  assert.notEqual(remoteCachePath("cache/mentions", "v1", "other", "/Users/x/My Shot.png"), a);
  assert.ok(!remoteCachePath("c", "v", "../m", "/../../etc/passwd").includes(".."+"/"), "no path escapes the cache");
});

check("the Open in browser settings: domains normalise, add/remove/reset, and save into settings.json keeping every other key", () => {
  assert.deepEqual(plain(normalizeDomain("  HTTPS://user@WWW.GitHub.com:443/o/r?x#y ")), { value: "github.com" });
  assert.deepEqual(plain(normalizeDomain("*.Slack.com")), { value: "*.slack.com" });
  assert.deepEqual(plain(normalizeDomain("https://acme.atlassian.net/browse/X-1")), { value: "acme.atlassian.net" });
  assert.deepEqual(plain(normalizeDomain("linear.app.")), { value: "linear.app" });
  for (const bad of ["", "   ", "localhost", "*.", "*.com", "not a domain", "-x.com", "a..b"]) assert.ok(normalizeDomain(bad).error, JSON.stringify(bad));
  assert.deepEqual(plain(addDomain(["github.com"], "https://figma.com/file/1")), { list: ["github.com", "figma.com"] });
  const dupe = addDomain(["github.com"], "WWW.GITHUB.COM");
  assert.deepEqual(plain(dupe.list), ["github.com"]);
  assert.match(dupe.error, /already/);
  assert.ok(addDomain(["github.com"], "").error);
  assert.deepEqual(plain(removeDomain(["a.com", "b.com"], "a.com")), ["b.com"]);
  const r = resetDomains(); r.push("x.com");
  assert.deepEqual(plain(resetDomains()), plain(DEFAULT_EXTERNAL_DOMAINS), "reset hands out a copy");
  const raw = JSON.stringify({ theme: "dark", zoom: 1.1, mentions: { open_externally: ["github.com"], other: 1 }, z: [1] });
  const out = withExternalDomains(raw, ["linear.app"]);
  const parsed = JSON.parse(out.text);
  assert.deepEqual(parsed, { theme: "dark", zoom: 1.1, mentions: { open_externally: ["linear.app"], other: 1 }, z: [1] });
  assert.deepEqual(Object.keys(parsed), ["theme", "zoom", "mentions", "z"], "key order kept");
  assert.deepEqual(plain(externalDomains(parsed)), ["linear.app"], "what is saved is what is read");
  assert.deepEqual(JSON.parse(withExternalDomains(null, []).text), { mentions: { open_externally: [] } }, "no file yet");
  assert.deepEqual(JSON.parse(withExternalDomains(JSON.stringify({ mentions: "x" }), ["a.com"]).text), { mentions: { open_externally: ["a.com"] } });
  assert.ok(withExternalDomains("{ broken", ["a.com"]).error, "a broken file is never overwritten");
  assert.ok(withExternalDomains("[1,2]", ["a.com"]).error);
  // Against a temp file, never the real settings.json: read-modify-write, then read back.
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-settings-"));
  const file = path.join(dir, "settings.json");
  fs.writeFileSync(file, raw);
  const res = withExternalDomains(fs.readFileSync(file, "utf8"), addDomain(externalDomains(JSON.parse(raw)), "*.corp.io").list);
  fs.writeFileSync(file + ".tmp", res.text); fs.renameSync(file + ".tmp", file);
  const back = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(plain(externalDomains(back)), ["github.com", "*.corp.io"]);
  assert.equal(back.theme, "dark");
  fs.rmSync(dir, { recursive: true, force: true });
});

check("Plannotator eligibility, URL extraction, and JSON result parsing", () => {
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/plan.md", name: "plan.md", previewKind: "markdown" }), true);
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/app.ts", name: "app.ts", previewKind: "text" }), true);
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/report.html", name: "report.html", previewKind: "html" }), true);
  assert.equal(canAnnotateInPlannotator({ isUrl: true, url: "https://example.com/docs", name: "example.com" }), true);
  assert.equal(canAnnotateInPlannotator({ isUrl: true, url: "https://github.com/o/r/pull/1", name: "github.com" }), false, "sign-in URLs skip inline Plannotator");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/shot.png", name: "shot.png", previewKind: "image" }), false, "raster images hidden");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/icon.svg", name: "icon.svg", previewKind: "image" }), false, "images hidden");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/demo.mp4", name: "demo.mp4", previewKind: "video" }), false, "videos hidden");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/spec.pdf", name: "spec.pdf", previewKind: "pdf" }), false, "PDFs hidden");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/doc.docx", name: "doc.docx", previewKind: "text" }), false, "binary docs hidden");
  assert.equal(canAnnotateInPlannotator({ path: "/tmp/clip.mp3", name: "clip.mp3", previewKind: "audio" }), false, "audio hidden");

  assert.equal(
    extractPlannotatorUrl("Resolved: /tmp/a.md\n\n  Plannotator session ready: http://localhost:52137\n"),
    "http://localhost:52137",
  );
  assert.equal(extractPlannotatorUrl("no url here"), null);

  assert.deepEqual(plain(parsePlannotatorResult('{"decision":"dismissed","message":""}')), { shouldSend: false, decision: "dismissed", message: "" });
  assert.deepEqual(plain(parsePlannotatorResult('{"decision":"approved","message":""}')), { shouldSend: false, decision: "approved", message: "" });
  assert.deepEqual(plain(parsePlannotatorResult('{"decision":"annotated","message":"Fix line 4"}')), { shouldSend: true, decision: "annotated", message: "Fix line 4" });
  assert.deepEqual(plain(parsePlannotatorResult('{"decision":"approved","message":"Looks good, tighten intro"}')), { shouldSend: true, decision: "approved", message: "Looks good, tighten intro" });
});

check("a tool's file that is gone folds into a closed Not on disk group in every view; unchecked ones stay put", () => {
  const hard = hardPaths(raw);
  assert.ok(hard.includes("/tmp/pin-lead/after.png") && hard.includes("/Users/u/notes/plan.md"), JSON.stringify(hard));
  assert.ok(!hard.some((p) => softPaths(raw).includes(p) && !raw.entries.some((e) => !e.soft && e.path === p)), "only tool-named paths");
  // Nothing marked yet (first paint, not asked about): the file shows where it always did.
  const before = buildArtifacts(data, {});
  assert.ok(before.rows.some((r) => r.name === "plan.md" && !r.gone) && !before.rows.some((r) => r.id === "gone"));
  const goneData = markGone(data, new Set(["/tmp/pin-lead/after.png", "/Users/u/notes/plan.md"]));
  for (const view of ["artifacts", "turn", "files"]) {
    const v = buildView(goneData, { view });
    const head = v.rows.find((r) => r.id === "gone");
    assert.ok(head && head.isHeader && head.isClosed && head.count === 2, `${view}: closed header with count`);
    assert.equal(v.rows.at(-1).id, "gone", `${view}: header is last and folded`);
    assert.ok(!v.rows.some((r) => !r.isHeader && (r.name === "plan.md" || r.name === "after.png")), `${view}: gone files are hidden`);
    const open = buildView(goneData, { view, opened: { gone: true } });
    const kids = open.rows.filter((r) => r.parentId === "gone");
    assert.deepEqual(plain(kids.map((r) => r.name).sort()), ["after.png", "plan.md"], `${view}: opens to the gone files`);
    assert.ok(kids.every((r) => r.gone && r.depth === 1));
    // A filter opens it, like every other group.
    assert.ok(buildView(goneData, { view, q: "plan" }).rows.some((r) => r.parentId === "gone" && r.name === "plan.md"), `${view}: filter reaches inside`);
  }
  const art = buildArtifacts(goneData, {});
  assert.equal(art.counts.all, art.rows.filter((r) => !r.isHeader).length, "category counts leave gone files out");
  const sec = art.sections.at(-1);
  assert.ok(sec.gone && sec.isClosed && sec.items.length === 0 && sec.count === 2);
  assert.ok(!buildArtifacts(goneData, { category: "documents" }).rows.some((r) => r.name === "after.png"), "category filter applies inside the group");
  // Keys: Artifacts stays a flat list; the header folds with l/enter, and h on a child goes back to it.
  const ids = art.rows.map((r) => r.id);
  assert.equal(stepKey("G", art.rows, ids[0]).sel, "gone");
  assert.deepEqual(plain(stepKey("l", art.rows, "gone", {})), { toggle: "gone" });
  assert.equal(stepKey("l", art.rows, ids[0], {}).sel, ids[1], "l still steps in the flat grid");
  assert.equal(stepKey("h", art.rows, ids[1], {}).sel, ids[0], "h still steps back in the flat grid");
  const openArt = buildArtifacts(goneData, { opened: { gone: true } });
  const child = openArt.rows.find((r) => r.parentId === "gone");
  assert.equal(stepKey("h", openArt.rows, child.id, { gone: true }).sel, "gone");
});

check("audio extensions classify as audio and audio time/progress/rate helpers work", () => {
  for (const [ext, label] of [["mp3", "MP3 audio"], ["wav", "WAV audio"], ["m4a", "M4A audio"], ["ogg", "OGG audio"], ["flac", "FLAC audio"], ["aac", "AAC audio"], ["aiff", "AIFF audio"]]) {
    assert.equal(previewKind({ path: `/tmp/clip.${ext}` }), "audio");
    assert.equal(fileTypeLabel({ path: `/tmp/clip.${ext}` }), label);
  }
  assert.equal(formatAudioTime(0), "0:00");
  assert.equal(formatAudioTime(-5), "0:00");
  assert.equal(formatAudioTime(NaN), "0:00");
  assert.equal(formatAudioTime(65.9), "1:05");
  assert.equal(formatAudioTime(3661), "1:01:01");
  assert.equal(audioProgress(0, 0), 0);
  assert.equal(audioProgress(30, 120), 0.25);
  assert.equal(audioProgress(200, 120), 1);
  assert.equal(nextAudioRate(1), 1.25);
  assert.equal(nextAudioRate(2), 0.75);
  assert.equal(nextAudioRate(0.75), 1);
});

check("buildFileBrowserRoots maps workspace, URLs, M/R/$ badges, ×N repeat counts, relative timestamps, and Not on disk", () => {
  const now = T0 + 60 * 60000;
  const sessionData = {
    cwd: CWD,
    home: HOME,
    now,
    roots: { wt: { label: "pin", tag: "workspace" } },
    turns: [{ id: "t1", ts: now - 3600000, time: "16:00", label: "work", full: "work" }],
    entries: [
      { fk: `${CWD}/src/a.js`, path: `${CWD}/src/a.js`, name: "a.js", dir: "src", root: "wt", kind: "M", isUrl: false, img: false, ts: now - 5 * 60000, turn: "t1", line: 12 },
      { fk: `${CWD}/src/a.js`, path: `${CWD}/src/a.js`, name: "a.js", dir: "src", root: "wt", kind: "R", isUrl: false, img: false, ts: now - 10 * 60000, turn: "t1" },
      { fk: `${CWD}/docs/spec.md`, path: `${CWD}/docs/spec.md`, name: "spec.md", dir: "docs", root: "wt", kind: "R", isUrl: false, img: false, ts: now - 60 * 60000, turn: "t1" },
      { fk: `${CWD}/scripts/run.sh`, path: `${CWD}/scripts/run.sh`, name: "run.sh", dir: "scripts", root: "wt", kind: "S", isUrl: false, img: false, ts: now - 2 * 60000, turn: "t1" },
      { fk: "url:https://example.com/guide", url: "https://example.com/guide", name: "example.com", dir: "/guide", root: "urls", kind: "T", isUrl: true, img: false, ts: now - 3 * 60000, turn: "t1" },
      { fk: `${CWD}/old.txt`, path: `${CWD}/old.txt`, name: "old.txt", dir: "", root: "wt", kind: "M", isUrl: false, img: false, gone: true, ts: now - 20 * 60000, turn: "t1" },
    ],
  };
  const roots = buildFileBrowserRoots(sessionData);
  assert.deepEqual(plain(roots.map((r) => r.id)), ["r:wt", "r:urls", "gone"]);
  assert.equal(roots[0].subtitle, "workspace");
  assert.equal(roots[0].flat, false);

  const wtFiles = roots[0].children;
  const byName = Object.fromEntries(wtFiles.map((n) => [n.name, n]));
  assert.deepEqual(plain(byName["a.js"].badges), [{ text: "M", tone: "w" }]);
  assert.equal(byName["a.js"].meta, "×2 · 5m");
  assert.equal(byName["a.js"].subtitle, "src");
  assert.equal(byName["a.js"].line, 12);
  assert.deepEqual(plain(byName["spec.md"].badges), [{ text: "R", tone: "r" }]);
  assert.equal(byName["spec.md"].meta, "1h");
  assert.deepEqual(plain(byName["run.sh"].badges), [{ text: "$", tone: "x" }]);
  assert.equal(byName["run.sh"].meta, "2m");

  const linkNode = roots[1].children[0];
  assert.equal(linkNode.kind, "url");
  assert.equal(linkNode.url, "https://example.com/guide");
  assert.deepEqual(plain(linkNode.badges), []);
  assert.equal(linkNode.icon, "external-link");

  const goneNode = roots[2].children[0];
  assert.equal(goneNode.exists, false);
  assert.equal(goneNode.data.gone, true);
  assert.deepEqual(plain(buildFileBrowserRoots({ entries: [] })), []);
});


// ---- preview Prev/Next: the previous screen's filtered items, same kind only ----
{
  const now = Date.UTC(2026, 11, 14, 15, 0, 0), cwd = "/Users/u/dev/app";
  const e = (name, min, extra = {}) => ({ fk: `${cwd}/${name}`, path: `${cwd}/${name}`, name, dir: "", root: "wt", kind: "R", isUrl: false, img: /\.(png|jpe?g)$/.test(name), ts: now - min * 60000, turn: "t1", ...extra });
  const navData = {
    cwd, home: "/Users/u", now, roots: { wt: { label: "app", tag: "workspace" }, urls: { label: "Links", tag: "links" } },
    turns: [{ id: "t1", ts: now - 3600000, time: "14:00", label: "work", full: "work" }],
    entries: [e("a.png", 1), e("notes.md", 2), e("b.jpg", 3), e("page.html", 4), e("c.png", 5), e("spec.md", 6), e("d.png", 7), e("old.png", 8, { gone: true })],
  };
  const names = (seq) => seq.items.map((x) => x.name);

  check("previewSequence: an image opened from All steps only through images, in grid order", () => {
    const v = buildView(navData, { view: "artifacts", category: "all" });
    const b = v.rows.find((r) => r.name === "b.jpg");
    const seq = previewSequence(v.rows, b);
    assert.deepEqual(plain(names(seq)), ["a.png", "b.jpg", "c.png", "d.png"], "skips markdown, html and gone files");
    assert.equal(seq.index, 1);
    assert.equal(seq.total, 4);
    assert.equal(seq.prev.name, "a.png");
    assert.equal(seq.next.name, "c.png");
  });

  check("previewSequence: a document opened from All steps only through documents", () => {
    const v = buildView(navData, { view: "artifacts", category: "all" });
    const seq = previewSequence(v.rows, v.rows.find((r) => r.name === "notes.md"));
    assert.deepEqual(plain(names(seq)), ["notes.md", "spec.md"]);
    assert.equal(seq.prev, null, "first has no prev");
    assert.equal(seq.next.name, "spec.md");
  });

  check("previewSequence: text filter + category narrow the list", () => {
    for (const category of ["all", "images"]) {
      const v = buildView(navData, { view: "artifacts", category, q: ".png" });
      const seq = previewSequence(v.rows, v.rows.find((r) => r.name === "c.png"));
      assert.deepEqual(plain(names(seq)), ["a.png", "c.png", "d.png"], `.png in ${category} drops b.jpg`);
      assert.equal(seq.index, 1);
    }
    const docs = buildView(navData, { view: "artifacts", category: "documents", q: "spec" });
    const one = previewSequence(docs.rows, docs.rows.find((r) => r.name === "spec.md"));
    assert.equal(one.total, 1, "a single match leaves nothing to step to");
    assert.equal(one.prev, null);
    assert.equal(one.next, null);
  });

  check("previewSequence: Files tree rows (shared browser shape) keep tree order, same kind, filter applied", () => {
    // Shared file-browser rows wrap the Mentions row in node.data; folders are skipped.
    const roots = buildFileBrowserRoots(navData);
    const flat = [];
    const walk = (n) => { flat.push({ id: n.id, isFolder: n.kind === "folder", node: n }); for (const c of n.children ?? []) walk(c); };
    roots.forEach(walk);
    const rows = flat.filter((r) => r.isFolder || /png/.test(r.node.name)); // what a `png` filter leaves visible
    const cur = rows.find((r) => r.node.name === "d.png").node.data;
    const seq = previewSequence(rows, cur);
    const treeOrder = flat.filter((r) => !r.isFolder && /png/.test(r.node.name) && !r.node.data.gone).map((r) => r.node.name);
    assert.deepEqual(plain(names(seq)), treeOrder, "same order as the tree");
    assert.ok(!names(seq).includes("b.jpg") && !names(seq).includes("old.png"));
    assert.equal(seq.index, treeOrder.indexOf("d.png"));
  });

  check("previewSequence: boundaries, skip, duplicates and a missing item", () => {
    const v = buildView(navData, { view: "artifacts" });
    const imgs = previewSequence(v.rows, v.rows.find((r) => r.name === "a.png"));
    assert.equal(imgs.index, 0);
    assert.equal(imgs.prev, null, "index 0 prev is null");
    const last = previewSequence(v.rows, imgs.items.at(-1));
    assert.equal(last.index, last.total - 1);
    assert.equal(last.next, null, "last next is null");
    const skipped = previewSequence(v.rows, imgs.items[0], { skip: (x) => x.name === "b.jpg" });
    assert.deepEqual(plain(names(skipped)), ["a.png", "c.png", "d.png"]);
    const dup = previewSequence([...v.rows, ...v.rows], imgs.items[0]);
    assert.equal(dup.total, 4, "a file listed twice counts once");
    const lost = previewSequence(v.rows, { id: "nope", name: "x.png", path: "/x.png" });
    assert.equal(lost.index, -1);
    assert.equal(lost.next, null);
    assert.equal(previewSequence(v.rows, null).total, 0);
  });
}

// ---- no half emoji ever reaches Herdr (its string copy to UTF-8 throws on one) ----
{
  const CROWN = "👑", HI = "\uD83D", LO = "\uDC51", BAD = "\uFFFD";
  const strings = (x) => typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).flatMap(strings) : [];
  // encodeURIComponent throws on a lone surrogate, as Herdr's conversion does.
  const wellFormed = (x, what) => { for (const s of strings(x)) assert.doesNotThrow(() => encodeURIComponent(s), `${what}: ${JSON.stringify(s)}`); };
  // `make(text)` must stay well formed wherever a cut lands: the crown starts at every index around it.
  const sweep = (what, max, make) => {
    for (let pad = Math.max(0, max - 4); pad <= max + 2; pad++) wellFormed(make("x".repeat(pad) + CROWN + "tail ".repeat(60)), `${what}, crown at ${pad}`);
  };

  check("sanitizeUtf16: lone halves become U+FFFD, pairs and plain text stay", () => {
    assert.equal(sanitizeUtf16(`a${HI}b`), `a${BAD}b`);
    assert.equal(sanitizeUtf16(`a${LO}b`), `a${BAD}b`);
    assert.equal(sanitizeUtf16(LO + HI), BAD + BAD, "halves in the wrong order");
    assert.equal(sanitizeUtf16(HI + CROWN + LO), BAD + CROWN + BAD, "a pair between halves");
    assert.equal(sanitizeUtf16(`né ${CROWN}👨‍👩‍👧`), `né ${CROWN}👨‍👩‍👧`);
    assert.equal(sanitizeUtf16(null), "");
    assert.equal(sanitizeUtf16(undefined), "");
    assert.equal(sanitizeUtf16(12), "12");
  });

  check("safeSlice and safeRange never split a pair", () => {
    const s = "x".repeat(119) + CROWN + "yz";
    assert.equal(safeSlice(s, 119), "x".repeat(119));
    assert.equal(safeSlice(s, 120), "x".repeat(119), "the crown straddles 119-120: left out whole");
    assert.equal(safeSlice(s, 121), "x".repeat(119) + CROWN);
    assert.equal(safeSlice(s, 999), s);
    assert.equal(safeSlice(CROWN, 1), "");
    assert.equal(safeSlice(CROWN, 0), "");
    assert.equal(safeSlice(null, 5), "");
    assert.equal(safeSlice(`ab${HI}cd`, 3), `ab${BAD}`, "a half already in the text");
    assert.equal(safeRange(`a${CROWN}b`, 2, 4), "b", "a start inside the pair skips it");
    assert.equal(safeRange(`a${CROWN}b`, 0, 2), "a");
    assert.equal(safeRange(`a${CROWN}b`, 2, 2), "", "an empty range inside a pair");
    assert.equal(safeRange(CROWN + CROWN, 1, 3), "");
  });

  check("parseJson: escaped halves are replaced, everything else reads as JSON.parse", () => {
    assert.deepEqual(plain(parseJson('{"a":["\\ud83d",{"b":"x\\uDC51"}],"n":1,"z":null}')), { a: [BAD, { b: `x${BAD}` }], n: 1, z: null });
    assert.equal(parseJson('"\\ud83d\\udc51"'), CROWN, "an escaped pair stays");
    assert.deepEqual(plain(parseJson('{"a":1}')), { a: 1 });
    assert.throws(() => parseJson('{"a":'));
  });

  check("textFace: code, table and page faces survive an emoji at the cut", () => {
    const line = "x".repeat(119) + CROWN + " end";
    assert.equal(textFace("a.js", line).lines[0], "x".repeat(119), "the reported crash: index 119 of a code line");
    sweep("code line", 120, (s) => textFace("a.ts", s));
    sweep("code line after tabs", 120, (s) => textFace("a.ts", "\t" + s.slice(2)));
    sweep("csv cell", 23, (s) => textFace("a.csv", `h,"${s}"\n${s},1`));
    sweep("tsv cell", 23, (s) => textFace("a.tsv", `h\t${s}`));
    sweep("plain text line", 160, (s) => textFace("a.txt", s));
    for (const [what, max, mark] of [["h1", 120, "# "], ["h2", 120, "## "], ["list item", 160, "- "], ["task", 160, "- [x] "], ["paragraph", 200, ""], ["quote", 200, "> "]]) {
      sweep(what, max, (s) => textFace("a.md", mark + s));
    }
    sweep("front matter title", 120, (s) => textFace("a.md", `---\ntitle: ${s}\n---\n`));
    sweep("front matter about", 200, (s) => textFace("a.md", `---\nname: n\ndescription: ${s}\n---\n`));
    sweep("front matter value", 240, (s) => frontMatter(`---\ndescription: ${s}\n---\n`));
    for (const half of [HI, LO]) for (const f of ["a.ts", "a.csv", "a.tsv", "a.txt", "a.md"]) wellFormed(textFace(f, `a${half}b`), `half in ${f}`);
  });

  check("titles, labels, snippets, paths, links and problems survive an emoji at the cut", () => {
    sweep("html title", 80, (s) => extractHtmlTitle(`<title>${s}</title>`));
    sweep("label", 47, (s) => labelOf(s));
    sweep("full label", 239, (s) => labelOf(s, 240));
    wellFormed(labelOf(`a${HI}b`), "short label with a half");
    // The snippet runs from 60 characters before a mention to 100 after it.
    for (let n = 55; n <= 63; n++) wellFormed(scan(`lead ${CROWN}${"x".repeat(n)} /tmp/a.png https://e.com/x`), `snippet start ${n}`);
    for (let n = 95; n <= 103; n++) wellFormed(scan(`/tmp/a.png ${"x".repeat(n)}${CROWN} more`), `snippet end ${n}`);
    for (let n = 0; n < 60; n++) wellFormed(shortPath(`/${"x".repeat(n)}${CROWN}${"y".repeat(59 - n)}`), `path crown at ${n}`);
    wellFormed(shortPath(`/a${LO}`), "short path with a half");
    sweep("commit", 7, (s) => linkCard(`https://github.com/o/r/commit/${encodeURIComponent(s)}`));
    sweep("hc problem", 120, (s) => describeProblem(new Error(`hc get failed: ${s}`)));
    sweep("read problem", 120, (s) => describeProblem(new Error(`Cannot read ${s}`)));
    sweep("other problem", 160, (s) => describeProblem(new Error(s)));
    for (const msg of [`Unsupported agent in t1 (${HI}).`, `No ${LO} session found for /a.`, `Session file not found: /a${HI}`]) wellFormed(describeProblem(msg), msg);
  });

  check("a session record with escaped halves gives well-formed rows", () => {
    const rec = (role, content) => `{"type":"message","timestamp":"${at(1)}","message":{"role":"${role}","content":${content}}}`;
    const raw = [
      rec("user", '[{"type":"text","text":"hi \\ud83d there"}]'),
      rec("assistant", '[{"type":"toolCall","name":"write","arguments":{"path":"/tmp/a\\udc51.md"}},{"type":"text","text":"[cap \\ud83d](https://e.com/x)"}]'),
    ].join("\n");
    const d = parseSession(raw, { cwd: CWD, home: HOME, now: NOW });
    assert.equal(d.entries.length, 2);
    wellFormed(d, "session");
    // Values that are JSON inside JSON are parsed a second time.
    assert.equal(unwrapAgyArg('"/tmp/\\ud83d.md"'), `/tmp/${BAD}.md`);
    wellFormed(parsePlannotatorResult('{"decision":"annotated","message":"\\ud83d"}'), "Plannotator result");
  });

  // A cut by a fixed length is only fine on text that is known to be ASCII.
  check("no bare fixed-length cuts creep back in", () => {
    const ok = [/toISOString\(\)\.slice\(/, /seg\.slice\(0, 8\)/, /raw\.slice\(0, 40\)/, /m\[7\]\.slice\(0, 3\)/, /m\[1\]\.slice\(0, 2\)/, /hex\.slice\(0, 6\)/, /blocks\.slice\(0, 8\)/, /rows\.slice\(0, 6\)/, /lines\.slice\(0, 7\)/, /split\([^)]*\)\.slice\(0, 8\)/];
    for (const f of ["model.js", "artifact-index.js", "artifact-search.js", "artifact-calendar.js", "main.js"]) {
      fs.readFileSync(path.join(__dirname, f), "utf8").split("\n").forEach((l, i) => {
        if (/\.(?:slice|substring|substr)\(0, *(?:\d+|\w*[mM]ax\b)/.test(l)) assert.ok(ok.some((re) => re.test(l)), `${f}:${i + 1} use safeSlice: ${l.trim()}`);
      });
    }
  });
}

console.log(`\n${passed} checks passed`);
