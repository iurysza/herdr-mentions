// Mentions' pure logic (model.js) in plain Node: `node mod/mentions/check-mentions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8").replace(/^export (function|const) /gm, "$1 ");
const ctx = vm.createContext({});
vm.runInContext(src + "\nglobalThis.m = { parseSession, buildView, stepKey, softPaths, keepExisting, classify, scan, labelOf, ageOf, resolvePath, pickRow, KINDS };", ctx);
const { parseSession, buildView, stepKey, softPaths, keepExisting, classify, scan, labelOf, ageOf, resolvePath, pickRow } = ctx.m;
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

console.log(`\n${passed} checks passed`);
