// Mentions' pure logic (model.js) in plain Node: `node mod/mentions/check-mentions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8").replace(/^export (function|const) /gm, "$1 ");
const ctx = vm.createContext({});
vm.runInContext(src + "\nglobalThis.m = { parseSession, buildView, stepKey, softPaths, keepExisting, classify, scan, labelOf, ageOf, resolvePath, pickRow, KINDS, AGENTS, detectAgent, extractFlag, piSessionDir, claudeProjectDir, cursorProjectDir, unwrapAgyArg, parseApplyPatchPaths, parseCursorTimestamp, sessionStartOf };", ctx);
const { parseSession, buildView, stepKey, softPaths, keepExisting, classify, scan, labelOf, ageOf, resolvePath, pickRow, detectAgent, extractFlag, piSessionDir, claudeProjectDir, cursorProjectDir, unwrapAgyArg, parseApplyPatchPaths, parseCursorTimestamp, sessionStartOf } = ctx.m;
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
const allRootOpen = () => Object.fromEntries(Object.keys(data.roots).map((id) => [`r:${id}`, true]));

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
  assert.deepEqual(plain(heads.map((h) => h.num)), [1, 2]);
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

check("By root: wt first, live second, links last, deduped with ×N and best kind", () => {
  const v = buildView(data, { view: "root", opened: allRootOpen() });
  const heads = v.rows.filter((r) => r.isHeader).map((h) => h.gid);
  assert.equal(heads[0], "r:wt");
  assert.equal(heads[1], "r:live");
  assert.equal(heads.at(-1), "r:urls");
  const rv = v.rows.filter((r) => r.name === "row-view.js" && r.root === "wt");
  assert.equal(rv.length, 1);
  assert.equal(rv[0].kind, "M");
  assert.equal(rv[0].meta, "×2 · 4m");
  assert.equal(rv[0].where, "mods/inbox");
  assert.equal(v.rows.find((r) => r.name === "after.png").meta, "4m");
});

check("filter matches name, dir, root label, tag and URL, auto-expanding collapsed groups", () => {
  const names = (q) => buildView(data, { view: "root", q }).rows.filter((r) => !r.isHeader).map((r) => r.name).sort();
  assert.deepEqual(plain(names("store")), ["store.js"]);
  assert.deepEqual(plain(names("SCRATCH")), ["after.png", "shot.png"]);
  assert.deepEqual(plain(names("pull/2")), ["github.com"]);
  assert.deepEqual(plain(names("live setup")), ["row-view.js"]);
  assert.equal(buildView(data, { q: "zzz" }).empty, true);
  assert.equal(buildView(data, { q: "zzz" }).detail, null);
});

check("opening one group shows only its rows", () => {
  const v = buildView(data, { view: "root", opened: { "r:live": true } });
  const wt = v.rows.find((r) => r.gid === "r:wt");
  const live = v.rows.find((r) => r.gid === "r:live");
  assert.equal(wt.isHeader && wt.isClosed, true);
  assert.equal(live.isHeader && live.isClosed, false);
  assert.equal(v.rows.filter((r) => r.gid === "r:wt").length, 1);
  assert.ok(v.rows.filter((r) => r.gid === "r:live").length > 1);
  assert.equal(v.selId, v.rows.find((r) => !r.isHeader).id);
});

check("selection follows the file across view switches", () => {
  const turn = buildView(data, { view: "turn", opened: allTurnOpen() });
  const store = turn.rows.find((r) => r.name === "store.js");
  const ui = pickRow(store, { view: "turn" });
  const root = buildView(data, { ...ui, view: "root", opened: allRootOpen() });
  assert.equal(root.cur.name, "store.js");
  assert.equal(root.cur.id, store.fk);
  const back = buildView(data, { ...ui, view: "turn", opened: allTurnOpen(), sel: root.selId, selFile: root.selFile });
  assert.equal(back.selId, store.id);
  const head = buildView(data, { view: "turn", sel: turn.rows[0].id });
  assert.equal(head.cur.isHeader, true);
  assert.equal(head.detail.meta, `${turn.rows[0].count} files`);
});

// ---- stepKey ----
check("j/k/Home/End move and clamp", () => {
  const opened = allRootOpen();
  const v = buildView(data, { view: "root", opened }), r = v.rows, ids = r.map((x) => x.id);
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

check("[ ] and 1–9 jump to groups (expanding collapsed ones on 1–9)", () => {
  const opened = allRootOpen();
  const r = buildView(data, { view: "root", opened }).rows;
  const heads = r.map((x, i) => (x.isHeader ? i : -1)).filter((i) => i >= 0);
  assert.equal(stepKey("]", r, r[1].id, opened).sel, r[heads[1] + 1].id);
  assert.equal(stepKey("[", r, r[heads[1] + 1].id, opened).sel, r[heads[0] + 1].id);
  assert.equal(stepKey("[", r, r[1].id, opened).sel, r[1].id);
  assert.equal(stepKey("2", r, r[0].id, opened).sel, r[heads[1] + 1].id);
  assert.equal(stepKey("9", r, r[0].id, opened).sel, r[0].id);
  const last = heads.at(-1);
  assert.equal(stepKey("]", r, r[last + 1].id, opened).sel, r[last + 1].id);
  // Collapsed by default: 1-9 requests expand
  const collapsed = buildView(data, { view: "root" }).rows;
  assert.deepEqual(plain(stepKey("2", collapsed, collapsed[0].id, {})), { expand: collapsed[1].gid });
});

check("h/l fold, unfold, step out and in", () => {
  const opened = allRootOpen();
  const r = buildView(data, { view: "root", opened }).rows;
  assert.deepEqual(plain(stepKey("h", r, r[0].id, opened)), { toggle: r[0].gid });
  assert.equal(stepKey("h", r, r[2].id, opened).sel, r[0].id);
  assert.equal(stepKey("l", r, r[0].id, opened).sel, r[1].id);
  assert.equal(stepKey("l", r, r[1].id, opened), null);
  const shut = {}, r2 = buildView(data, { view: "root", opened: shut }).rows;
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

console.log(`\n${passed} checks passed`);
