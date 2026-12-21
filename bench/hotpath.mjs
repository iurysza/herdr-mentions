// Hot-path benchmark: the real main.js view, loaded in Node with the host stubbed, fed a real session.
//
//   node bench/hotpath.mjs [--rev <git rev>] [--file <session.jsonl>] [--json]
//   node --jitless bench/hotpath.mjs ...   # closer to an interpreter such as Herdr's QuickJS
//
// What it measures, per scenario: wall time, elements built, buildView calls, cx.notify calls and every subprocess
// the view starts (grouped by what it runs). Subprocesses answer at once from a fake disk, so their count is the
// cost, not their time: on a real Mac a qlmanage is ~150 ms, a sips ~40 ms and a headless Chrome shot ~1.5 s.
//
//   render.<view>   one frame of the Artifacts / Turns / Files view
//   hover           the pointer crossing 20 artifact cards (each crossing repaints)
//   keys            20 j presses in Artifacts
//   poll            a poll that brought new data (show + sync + a frame)
//   open            a fresh view opens Artifacts and makes every thumbnail it will make; then a second view opens on the
//                   same disk (a reopen, or Herdr restarted)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const here = path.dirname(new URL(import.meta.url).pathname), repo = path.resolve(here, "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = (k) => { const i = args.indexOf(k); if (i < 0) return false; args.splice(i, 1); return true; };
const rev = opt("--rev", null), asJson = flag("--json");
let file = opt("--file", null);

const read = (rel) => rev
  ? execFileSync("git", ["-C", repo, "show", `${rev}:mod/mentions/${rel}`], { encoding: "utf8", maxBuffer: 64 << 20 })
  : fs.readFileSync(path.join(repo, "mod/mentions", rel), "utf8");
const strip = (src) => src.replace(/^import [^;]*;\r?\n/gm, "").replace(/^export (?!default )/gm, "");
const { elements } = createRequire(import.meta.url)(path.join(repo, "mod/mentions/check-kit.js"));

// ---- a session to show ----
function pickSession() {
  const h = os.homedir(), out = [];
  const walk = (d, depth) => {
    let n = []; try { n = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const x of n) { const p = path.join(d, x.name); if (x.isDirectory() && depth > 0) walk(p, depth - 1); else if (x.isFile() && x.name.endsWith(".jsonl")) out.push(p); }
  };
  walk(`${h}/.pi/agent/sessions`, 1);
  return out.map((f) => ({ f, s: fs.statSync(f) })).filter((x) => x.s.size > 500000).sort((a, b) => b.s.size - a.s.size)[0]?.f;
}
file ??= process.env.MENTIONS_BENCH_FILE || "/Users/iurysouza/.pi/agent/sessions/--Users-iurysouza-.projects-proj--/2026-12-14T12-00-00-938Z_01a2746c-8da9-753b-8aea-7a4b811d34a4.jsonl";
if (!fs.existsSync(file)) file = pickSession();
const size = fs.statSync(file).size, n = Math.min(size, 2000000), buf = Buffer.alloc(n), fd = fs.openSync(file, "r");
fs.readSync(fd, buf, 0, n, size - n); fs.closeSync(fd);
const HOME = os.homedir(), NOW = 1797800000000;

// ---- the host ----
const counters = { elements: 0, buildView: 0, notify: 0, spawns: {} };
const reset = () => { counters.elements = 0; counters.buildView = 0; counters.notify = 0; counters.spawns = {}; };
const el = elements();
const make = (kind) => (...a) => { counters.elements++; return el(kind, a[0]); };
const disk = new Set(); // paths the fake disk holds (generated thumbnails)
const what = (command, argv) => {
  if (command !== "sh") return path.basename(command);
  const s = argv[1] ?? "";
  for (const [k, re] of [["qlmanage", /qlmanage/], ["sips-convert", /sips -s format/], ["sips-dims", /sips -g/], ["thumb-lookup", /THUMB_LOOKUP|Digest::MD5/], ["excerpts", /EXCERPTS/], ["head", /^head -c/], ["pdf", /\/Type \?\/Page/], ["link-images", /ln -f/], ["thumb-store", /mv -f "\$1" "\$2"/], ["mkdir", /^mkdir -p "\$1"$/], ["rm", /rm -rf|rm -f/], ["sweep", /find .* -delete/]]) if (re.test(s)) return k;
  return "sh:" + s.slice(0, 30).replace(/\n/g, " ");
};
function exec(command, argv = [], o) {
  const k = what(command, argv);
  counters.spawns[k] = (counters.spawns[k] ?? 0) + 1;
  const ok = (stdout = "") => Promise.resolve({ code: 0, stdout, stderr: "" });
  const s = argv[1] ?? "", rest = argv.slice(3);
  if (k === "sips-dims") return ok("pixelWidth: 1280\npixelHeight: 800\n");
  if (k === "qlmanage" || k === "sips-convert") { disk.add(rest[2] ?? rest[1]); return ok("ok"); }
  if (k === "thumb-lookup") {
    // $1 dir, then kind path pairs: answer "hit|miss<TAB>name" per pair from the fake disk.
    const outLines = [];
    for (let i = 1; i + 1 < rest.length; i += 2) {
      const name = Buffer.from(`${rest[i]}|${rest[i + 1]}`).toString("base64url").slice(-24) + ".png";
      outLines.push(`${disk.has(`${rest[0]}/${name}`) ? "hit" : "miss"}\t${name}`);
    }
    return ok(outLines.join("\n") + "\n");
  }
  if (k === "excerpts") return ok(rest.filter((_, i) => i % 2).map((p, i) => `\x1e${i}\x1f# ${path.basename(p)}\n\nSome text.\n`).join(""));
  if (k === "thumb-store") { disk.add(rest[1]); return ok("ok"); }
  if (k === "head") return ok("# Title\n\nSome text.\n");
  if (k === "link-images") return ok(rest.filter((_, i) => i > 0 && i % 2 === 0).join("\n") + "\n");
  if (path.basename(command) === "node") { const out = argv[argv.indexOf("--out") + 1]; disk.add(out); return ok("ok"); }
  if (command === "sips") return ok("");
  return ok("ok");
}
const theme = { background: "#141416", chrome: "#141416", raised: "#1e1e22", border: "#303036", input: "#303036", foreground: "#f0f0f2", muted: "#b0b0b8", dim: "#888890", solid: "#ffffff", solid_foreground: "#141416", accent: "#4c8dff", popover: "#1e1e22", blocked: "#ff5555", ansi1: "#f00", ansi2: "#0f0", ansi3: "#d4a656", ansi4: "#4c8dff", ansi5: "#b37feb", ansi6: "#0ff", working: "#4c8dff" };
const fakeInput = () => { let v = ""; return { value: () => v, set_value(x) { v = String(x ?? ""); }, focus() {}, release() {}, on() {} }; };
const host = {
  View: class {}, div: make("div"), svg: make("svg"), image: make("image"), h_flex: make("h_flex"), v_flex: make("v_flex"),
  list: (id, count, key, render) => { counters.elements++; return el("list", id); },
  Input: { new: make("input") }, InputState: { new: fakeInput }, ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {}, offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 420, height: 700 }), content_size: () => ({ width: 420, height: 700 }) }) },
  Editor: { new: make("editor") }, EditorState: { new: () => ({ release() {} }) }, TextView: { markdown: make("md") },
  focused: () => ({ terminal: "t1", pane: "p1" }), agents: () => [{ address: "t1", program: { name: "Pi" } }],
  hc: async () => ({ code: 1, stdout: "", stderr: "" }), exec, home: () => HOME, appHome: () => "/app", theme: () => theme,
  settings: () => ({ zoom: 1 }), run: () => null, notify: () => null, checking: () => false, closeOverlay: () => null,
  props: () => ({ overlay: "o" }), nextCommand: () => new Promise(() => {}), readTextFile: async () => "{}", writeTextFile: async () => null,
  shared: () => null, setShared: () => null, layout: () => ({}), net: {},
};
const ctxOf = (src, extra = {}) => { const c = vm.createContext({ ...host, ...extra }); vm.runInContext(src, c); return c; };
const fb = ctxOf(["fb/color.js", "fb/list.js", "fb/fb-model.js", "fb/fb-actions.js", "fb/fb-view.js"].map((f) => strip(read(f))).join("\n")
  + "\nglobalThis.__x = { FileBrowser, resolveNodeBin, startPlannotatorSession, stopPlannotatorSession };").__x;
const modelSrc = strip(read("model.js"));
const modelNames = [...read("model.js").matchAll(/^export (?:async )?(?:function|const|class) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
  .concat([...read("model.js").matchAll(/^export const ([A-Za-z_$][\w$]*) = [^;]*, ([A-Za-z_$][\w$]*) =/gm)].map((m) => m[2]));
const model = ctxOf(modelSrc + `\nglobalThis.__m = { ${[...new Set(modelNames)].join(", ")} };`).__m;
const realBuildView = model.buildView;
// A row build is the expensive part: count buildView where main.js still calls it, else buildRows (selection is cheap).
model.buildView = (...a) => { counters.buildView++; return realBuildView(...a); };
if (model.buildRows) { const real = model.buildRows; model.buildRows = (...a) => { counters.buildView++; return real(...a); }; }
const main = ctxOf(strip(read("panel-focus.js")) + strip(read("main.js")).replace("export default class Mentions", "globalThis.Mentions = class Mentions"), { ...fb, ...model });

const data0 = model.parseSession(buf.toString("utf8"), { cwd: "/Users/iurysouza/.projects/proj", home: HOME, now: NOW, branch: "main" });
// Text paths count as files here, as a disk check would mostly find them.
const data = { ...data0, now: NOW };

const cx = () => {
  const tasks = [];
  const c = {
    notify() { counters.notify++; }, stop_propagation() {}, write_to_clipboard() {},
    focus_handle() { return { focus() {}, is_focused: () => true, release() {} }; },
    spawn(fn) { const p = { done: false }; tasks.push(p); Promise.resolve().then(() => fn(c)).finally(() => { p.done = true; }); return null; },
    timer: { after(ms, fn) { c.spawn(() => fn(c)); }, every() {} }, bind_keys() {},
    tasks,
  };
  return c;
};
// Until only tasks that never end (the command loop) are left.
async function settle(c) {
  let idle = 0;
  for (let i = 0; i < 5000 && idle < 5; i++) {
    const before = c.tasks.filter((t) => t.done).length + c.tasks.length * 1e6;
    await new Promise((r) => setImmediate(r));
    idle = c.tasks.filter((t) => t.done).length + c.tasks.length * 1e6 === before ? idle + 1 : 0;
  }
}
function newView(c, view = "artifacts") {
  const m = new main.Mentions();
  m.refresh = () => {}; // polls are driven by hand here (before init: its first refresh would ask hc)
  m.init({ overlay: "o" }, c);
  m.lastRefreshAt = Date.now() + 1e9;
  m.show("t1", { session: { key: "k1", file: "/s.jsonl", cwd: data.cwd, agent: "pi", title: "bench", home: HOME }, data, time: "12:00" }, c);
  if (view !== "artifacts") m.setView(view, c);
  return m;
}
const time = (fn, reps = 1) => { const t = performance.now(); for (let i = 0; i < reps; i++) fn(); return (performance.now() - t) / reps; };

const out = { build: rev ?? "worktree", session: { file: path.basename(file), turns: data.turns.length, entries: data.entries.length }, scenarios: {} };
const record = (name, ms, extra = {}) => { out.scenarios[name] = { ms: +ms.toFixed(3), elements: counters.elements, buildView: counters.buildView, notify: counters.notify, spawns: { ...counters.spawns }, ...extra }; };

// Render per view (warm: a few frames first).
for (const view of ["artifacts", "turn", "files"]) {
  const c = cx(); const m = newView(c, view); await settle(c);
  for (let i = 0; i < 5; i++) m.render(c);
  reset();
  const ms = time(() => m.render(c), 20);
  counters.elements = Math.round(counters.elements / 20); counters.buildView /= 20;
  const v = realBuildView(data, m.ui);
  record(`render.${view}`, ms, { rows: v.rows.length });
}
{ // hover across 20 cards: each crossing notifies and repaints
  const c = cx(); const m = newView(c); await settle(c); m.render(c);
  const rows = realBuildView(data, m.ui).rows.filter((r) => !r.isHeader).slice(0, 20);
  reset();
  const ms = time(() => { for (const r of rows) { if (m.hoverCard !== r.id) { m.hoverCard = r.id; c.notify(); } m.render(c); } });
  record("hover", ms);
}
{ // 20 j presses in Artifacts
  const c = cx(); const m = newView(c); await settle(c); m.render(c);
  reset();
  const ms = time(() => { for (let i = 0; i < 20; i++) { m.key("j", c); m.render(c); } });
  await settle(c);
  record("keys", ms);
}
{ // a poll with new data
  const c = cx(); const m = newView(c); await settle(c); m.render(c);
  reset();
  const ms = time(() => { m.show("t1", { session: { key: "k1", file: "/s.jsonl", cwd: data.cwd, agent: "pi", title: "bench", home: HOME }, data: { ...data, now: NOW + 4000 }, time: "12:00" }, c); m.render(c); });
  record("poll", ms);
}
// open/reopen: what a view does on its own (the first screen). open.all/reopen.all: the grid scrolled to its end, so
// every card gets its picture; the second view finds the first one's on disk.
for (const name of ["open", "reopen", "open.all", "reopen.all"]) {
  if (name === "open.all") disk.clear();
  const c = cx();
  reset();
  const t = performance.now();
  const m = newView(c); m.render(c);
  await settle(c);
  for (let i = 0; i < 50 && (m.makingQl || m.readingExcerpts); i++) await settle(c);
  if (name.endsWith(".all")) {
    m.artRows = 1e6; m.moreArtifacts?.(c);
    for (let i = 0; i < 200 && (m.makingQl || m.readingExcerpts); i++) await settle(c);
    await settle(c);
  }
  record(name, performance.now() - t, { thumbs: [...(m.qlThumbs?.values() ?? [])].filter(Boolean).length });
  if (process.env.DBG_WIN) { const v = m.view(); const k = (rs) => rs.reduce((a, r) => (a[r.previewKind] = (a[r.previewKind] ?? 0) + 1, a), {}); console.log(name, "all", JSON.stringify(k(v.rows.filter((r) => !r.isHeader && !r.gone))), "win", JSON.stringify(k(m.artWindow ? m.artWindow(v) : []))); }
}

if (process.env.DBG) { const c = cx(); const m = newView(c); await settle(c); const tree = m.render(c); const { walk, strings } = createRequire(import.meta.url)(path.join(repo, "mod/mentions/check-kit.js")); console.log("nodes", walk(tree).length, strings(tree).slice(0, 40)); console.log("ui", m.ui, "state", Object.keys(m.state), m.state.error); }
if (asJson) { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
console.log(`build ${out.build}; session ${out.session.file.slice(0, 50)}: ${out.session.turns} turns, ${out.session.entries} mentions; node ${process.version}${process.execArgv.includes("--jitless") ? " --jitless" : ""}`);
for (const [k, s] of Object.entries(out.scenarios)) {
  const sp = Object.entries(s.spawns).sort((a, b) => b[1] - a[1]).map(([x, y]) => `${x}×${y}`).join(" ");
  const total = Object.values(s.spawns).reduce((a, b) => a + b, 0);
  console.log(`${k.padEnd(18)} ${String(s.ms).padStart(9)} ms  el ${String(s.elements).padStart(6)}  buildView ${String(s.buildView).padStart(3)}  notify ${String(s.notify).padStart(3)}  spawns ${String(total).padStart(4)}${s.rows !== undefined ? `  rows ${s.rows}` : ""}${s.thumbs !== undefined ? `  thumbs ${s.thumbs}` : ""}  ${sp}`);
}
