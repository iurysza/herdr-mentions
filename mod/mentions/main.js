// Mentions: files and URLs the focused Pi agent touched or mentioned.
// Session file comes from the `pi.session.file` hc label (set by pi-herdr-attention), with a start-time fallback.
// Older pi-herdr-attention wrote the path to `pi.session`, which now holds the session name.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { focused, agents, spaces, shared, setShared, hc, exec, home, appHome, theme, run, checking, closeOverlay, props, nextCommand } from "herdr";

import { baseName, buildView, clock, keepExisting, parseSession, pickRow, softPaths, stepKey } from "./model.js";

const TAIL = 2000000;
const sh = (script, args = []) => exec("sh", ["-c", script, "sh", ...args]);

// ---- terminal -> Pi session file ----
async function resolveSession(terminal) {
  const r = await hc(["get", terminal, "--json"]);
  if (r.code !== 0) throw new Error("hc get failed: " + r.stderr.trim());
  const info = JSON.parse(r.stdout);
  const legacy = info.labels?.["pi.session"];
  const labeled = info.labels?.["pi.session.file"] || (legacy?.startsWith("/") ? legacy : "");
  if (labeled) return { cwd: info.cwd, pid: info.foreground?.pid, file: labeled, how: "pi.session.file label" };
  const argv = [...(info.argv ?? []), ...(info.foreground?.argv ?? [])];
  const pid = info.foreground?.pid, cwd = info.cwd;
  const i = argv.indexOf("--session");
  if (i >= 0 && argv[i + 1]) return { cwd, pid, file: argv[i + 1], how: "argv --session" };
  if (!pid || !cwd) throw new Error("no foreground pid/cwd (not an agent?)");
  const dir = `${home()}/.pi/agent/sessions/--${cwd.replace(/^\//, "").replace(/\//g, "-")}--`;
  // process start epoch + candidate files (name carries UTC timestamp)
  const s = await sh('date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p "$1" | sed "s/ *$//")" +%s; ls -1 "$2"', [String(pid), dir]);
  if (s.code !== 0) throw new Error("no session dir " + dir + " " + s.stderr.trim());
  const [startS, ...names] = s.stdout.split("\n").filter(Boolean);
  const start = Number(startS) * 1000;
  const cands = [];
  for (const n of names) {
    const m = n.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z_/);
    if (!m) continue;
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7].slice(0, 3));
    cands.push({ n, d: Math.abs(t - start) });
  }
  cands.sort((a, b) => a.d - b.d);
  const roots = [];
  for (const c of cands.slice(0, 8)) {
    if (c.d > 4000) break;
    const h = await sh('head -n1 "$1"', [`${dir}/${c.n}`]);
    let hd; try { hd = JSON.parse(h.stdout); } catch { continue; }
    if (hd.type === "session" && !hd.parentSession) roots.push(c);
  }
  if (roots.length) {
    let pick = roots[0], how = `start-time match (${pick.d} ms)`;
    if (roots.length > 1) {
      // process start has 1 s resolution: break ties by the launch prompt in argv == first user message
      const hay = argv.join("\n");
      for (const c of roots) {
        const g = await sh('grep -m1 \'"role":"user"\' "$1"', [`${dir}/${c.n}`]);
        let um; try { um = JSON.parse(g.stdout).message; } catch { continue; }
        const txt = (Array.isArray(um.content) ? um.content.map(x => x.text ?? "").join("") : String(um.content ?? "")).trim().slice(0, 80);
        if (txt && hay.includes(txt)) { pick = c; how = `start-time ${c.d} ms + prompt match among ${roots.length}`; break; }
      }
      if (how.startsWith("start-time match")) how += ` AMBIGUOUS (${roots.length} candidates)`;
    }
    return { cwd, pid, file: `${dir}/${pick.n}`, how };
  }
  throw new Error(`no session within 4s of process start (cands ${cands.slice(0, 3).map(c => c.n.slice(0, 23) + "~" + c.d).join(", ")})`);
}

// ---- session I/O ----
async function load(s, branch) {
  const r = await sh('head -n1 "$1"; tail -c "$2" "$1"', [s.file, String(TAIL)]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read Pi session.");
  const nl = r.stdout.indexOf("\n");
  let start;
  try { start = Date.parse(JSON.parse(r.stdout.slice(0, nl)).timestamp); } catch { /* use the file name below */ }
  if (!Number.isFinite(start)) {
    const match = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z_/.exec(baseName(s.file));
    if (match) start = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`);
  }
  const data = parseSession(r.stdout.slice(nl + 1), { cwd: s.cwd, home: home(), now: Date.now(), branch });
  const paths = softPaths(data), exists = new Set();
  for (let i = 0; i < paths.length; i += 200) {
    const p = await sh('for p; do [ -f "$p" ] && printf "%s\\0" "$p"; done', paths.slice(i, i + 200));
    for (const path of p.stdout.split("\0")) if (path) exists.add(path);
  }
  return { data: keepExisting(data, exists), time: Number.isFinite(start) ? clock(start) : "—" };
}

const isAgent = (id) => agents().some((a) => a.address === id);
const KIND_COLOR = { M: "ansi3", R: "ansi4", S: "ansi5", T: "dim" };
const EMPTY = { roots: {}, turns: [], entries: [], now: 0 };
const CACHE = "cache/mentions";
const MONO = "Menlo";
const freshUI = () => ({ view: "turn", q: "", opened: {}, sel: null, selFile: null });
const mono = (el) => el.font_family(MONO);
const label = (s) => div().min_w(0).truncate().child(s);
const cap = (s, t, onSolid = false) => mono(div().flex_none().px(4).rounded(3).border_1()
  .border_color(onSolid ? t.solid_foreground : t.border)
  .text_color(onSolid ? t.solid_foreground : t.muted).text_size(10).child(s));
const button = (id, s, key, t, click, tone = "quiet") => {
  const active = tone === "active", primary = tone === "primary";
  return h_flex().id(`m-btn-${id}`).items_center().flex_none().gap(5).px(7).py(3).rounded(4).border_1()
    .border_color(active ? t.solid : primary ? t.accent : t.border)
    .bg(active ? t.solid : primary ? t.accent : t.surface)
    .text_color(active ? t.solid_foreground : primary ? t.accent_foreground : t.foreground)
    .cursor_pointer().hover(el => el.opacity(0.85)).on_click(click)
    .child(div().when(active || primary, el => el.font_semibold()).child(s))
    .when(Boolean(key), el => el.child(primary ? mono(div().text_size(10).child(key)) : cap(key, t, active)));
};

// ScrollHandle indexes direct children. Each 4-up strip is one such child.
function listItems(rows) {
  const items = [];
  for (const r of rows) {
    const prev = items[items.length - 1];
    if (r.isImg && prev?.[0].isImg && prev[0].gid === r.gid && prev.length < 4) prev.push(r);
    else items.push([r]);
  }
  return items;
}

export default class Mentions extends View {
  init(p, cx) {
    this.last = this.lastPane = null;
    this.state = {};
    this.ui = freshUI();
    this.copied = false;
    this.copiedSeq = 0;
    this.branches = new Map();
    this.cached = new Map();
    this.cacheId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    this.cacheSerial = 0;
    this.listFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.filterInput = InputState.new({ placeholder: "Filter" });
    if (checking()) return;
    if (p?.overlay) cx.timer.after(0, () => this.listFocus.focus());
    this.filterInput.on("change", (_e, cx) => this.setFilter(this.filterInput.value(), cx));
    this.filterInput.on("submit", () => this.listFocus.focus());
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) this.command(await nextCommand(), cx);
    });
    cx.timer.every(4000, (cx) => this.refresh(cx));
  }

  async close() {
    this.closed = true;
    try { this.listFocus?.release(); } catch { /* ignore */ }
    try { this.scroll?.release(); } catch { /* ignore */ }
    try { this.filterInput?.release(); } catch { /* ignore */ }
    // Drop only this view's files. An embedded and an overlay copy may coexist.
    await sh('for f in "$1"/"$2"-*; do [ ! -f "$f" ] || rm -f "$f"; done', [`${appHome()}/${CACHE}`, this.cacheId]);
  }

  follow() {
    const f = focused();
    if (f?.terminal && isAgent(f.terminal)) {
      this.last = f.terminal;
      this.lastPane = f.pane;
    }
  }

  refresh(cx) {
    this.follow();
    const terminal = this.last;
    if (!terminal || this.loading || this.closed) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const session = await resolveSession(terminal);
        if (!this.branches.has(session.cwd)) {
          const b = await exec("git", ["-C", session.cwd, "rev-parse", "--abbrev-ref", "HEAD"]);
          this.branches.set(session.cwd, b.code === 0 ? b.stdout.trim() : null);
        }
        const st = await load(session, this.branches.get(session.cwd));
        if (this.closed || this.last !== terminal) return;
        if (this.state.file !== session.file) {
          this.ui = { ...freshUI(), view: this.ui.view, q: this.ui.q };
        }
        this.state = { ...st, terminal, file: session.file };
        this.sync(cx);
      } catch (e) {
        if (this.closed || this.last !== terminal) return;
        this.state = { terminal, error: String(e?.message ?? e) };
        this.sync(cx);
      } finally {
        this.loading = false;
        if (!this.closed && this.last !== terminal) this.refresh(cx);
      }
    });
  }

  view() { return buildView(this.state.data ?? EMPTY, this.ui); }

  sync(cx, reveal = false) {
    const v = this.view();
    this.ui = { ...this.ui, sel: v.selId, selFile: v.selFile };
    if (reveal && v.selId) this.scroll.scroll_to_item(listItems(v.rows).findIndex(rs => rs.some(r => r.id === v.selId)));
    this.cacheImages(v, cx);
    cx.notify();
  }

  cacheImages(v, cx) {
    const paths = new Map();
    for (const r of [v.cur, ...v.rows]) {
      if (r?.isImg) paths.set(r.path, r.name);
      if (paths.size === 24) break;
    }
    this.wanted = paths;
    if (this.caching || this.closed) return;
    this.caching = true;
    cx.spawn(async (cx) => {
      const dir = `${appHome()}/${CACHE}`;
      const remove = (names) => names.length ? exec("rm", ["-f", ...names.map(n => `${appHome()}/${n}`)]) : null;
      try {
        while (!this.closed && this.wanted !== this.processedImages) {
          const want = this.processedImages = this.wanted;
          const stale = [];
          for (const [path, name] of this.cached) if (!want.has(path)) { stale.push(name); this.cached.delete(path); }
          await remove(stale);
          if (this.closed) break;
          const todo = [...want].filter(([p]) => !this.cached.has(p));
          if (!todo.length) continue;
          const args = todo.flatMap(([src, name]) => [src, `${this.cacheId}-${++this.cacheSerial}-${name.replace(/[^\w.-]/g, "_").slice(-80)}`]);
          const out = await sh(`mkdir -p "$1" || exit; d=$1; shift
            while [ "$#" -ge 2 ]; do
              if [ -f "$1" ] && { ln -f "$1" "$d/$2" 2>/dev/null || cp -f "$1" "$d/$2"; }; then printf '%s\\n' "$2"; fi
              shift 2
            done`, [dir, ...args]);
          const copied = new Set(out.stdout.split("\n"));
          for (let i = 0; i < args.length; i += 2) {
            if (copied.has(args[i + 1])) this.cached.set(args[i], `${CACHE}/${args[i + 1]}`);
          }
          if (this.closed) { await remove([...this.cached.values()]); break; }
          cx.notify();
        }
      } finally { this.caching = false; }
    });
  }

  pick(r, cx, reveal = false) {
    if (!r) return;
    this.ui = pickRow(r, this.ui);
    this.sync(cx, reveal);
  }

  toggle(gid, cx) {
    const r = this.view().rows.find(r => r.isHeader && r.gid === gid);
    if (!r) return;
    this.ui = { ...pickRow(r, this.ui), opened: { ...this.ui.opened, [gid]: r.isClosed } };
    this.sync(cx, true);
  }

  expand(gid, cx) {
    this.ui = { ...this.ui, opened: { ...this.ui.opened, [gid]: true } };
    const rows = this.view().rows;
    const child = rows.find(r => !r.isHeader && r.gid === gid) ?? rows.find(r => r.isHeader && r.gid === gid);
    if (child) this.ui = pickRow(child, this.ui);
    this.sync(cx, true);
  }

  setView(view, cx) {
    this.ui = { ...this.ui, view };
    this.sync(cx, true);
  }

  setFilter(q, cx) {
    this.ui = { ...this.ui, q };
    this.sync(cx, true);
  }

  split(argv) {
    run("pane.split", { direction: "right", ...(this.lastPane ? { pane: this.lastPane } : {}), argv });
  }

  nvim(r) {
    const line = Number.isSafeInteger(r.line) && r.line > 0 ? [`+${r.line}`] : [];
    this.split(["nvim", ...line, "--", r.path]);
  }

  back() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
    if (this.lastPane) run("pane.focus", { pane: this.lastPane });
  }

  openInFiles(absPath) {
    const sp = spaces().find(s => s.active);
    if (!sp) { exec("open", [absPath]); return; }
    const root = sp.folder?.replace(/\/$/, "");
    const rel = root && absPath.startsWith(root + "/") ? absPath.slice(root.length + 1) : absPath;
    const all = shared("t3.panels") ?? {}, was = all[sp.id] ?? {}, tabs = was.tabs ?? [];
    const maxBorn = tabs.reduce((m, t) => Math.max(m, Number(t.born) || 0), 0);
    const born = (globalThis.t3LastBorn = Math.max(Date.now(), globalThis.t3LastBorn ?? 0, maxBorn) + 1);
    const id = `file:${rel}`, had = tabs.find(t => t.id === id);
    const tab = had && !had.folder
      ? { ...had, reveal: (had.reveal ?? 0) + 1 }
      : { id, path: rel, born: had?.born ?? born, reveal: had ? (had.reveal ?? 0) + 1 : 0 };
    const generic = tabs.findIndex(t => t.id === "files");
    const nextTabs = tabs.flatMap((t, i) => t.id === id ? [tab] : i === generic ? (had ? [] : [tab]) : [t]);
    const finalTabs = had || generic >= 0 ? nextTabs : [...nextTabs, tab];
    setShared("t3.panels", { ...all, [sp.id]: { tabs: finalTabs, active: id, open: true, wide: Boolean(was.wide) } });
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
  }

  act(key, r, cx) {
    if (!r) return false;
    if (r.isHeader) {
      if (key !== "enter") return false;
      this.toggle(r.gid, cx);
      return true;
    }
    if (key === "enter") {
      if (r.isUrl) exec("open", [r.url]);
      else this.openInFiles(r.path);
    } else if (key === "e" && !r.isUrl && !r.isImg) this.nvim(r);
    else if (key === "o" && !r.isUrl) exec("open", ["-R", r.path]);
    else if (key === "y") {
      cx.write_to_clipboard(r.url ?? r.path);
      const seq = ++this.copiedSeq;
      this.copied = true;
      cx.notify();
      cx.timer.after(1200, (cx) => { if (!this.closed && this.copiedSeq === seq) { this.copied = false; cx.notify(); } });
    } else if (key === "d" && r.kind === "M" && !r.isUrl) {
      this.split(["sh", "-c", 'git -C "$(dirname "$1")" diff -- "$1" | less -R', "diff", r.path]);
    } else return false;
    return true;
  }

  key(key, cx) {
    if (key === "/") { this.filterInput.focus(); return true; }
    if (key === "escape") { this.back(); return true; }
    if (key === "t" || key === "r") { this.setView(key === "t" ? "turn" : "root", cx); return true; }
    const v = this.view(), move = stepKey(key, v.rows, v.selId, this.ui.opened, Boolean(this.ui.q.trim()));
    if (!move) return this.act(key, v.cur, cx);
    if (move.toggle) this.toggle(move.toggle, cx);
    else if (move.expand) this.expand(move.expand, cx);
    else this.pick(v.rows.find(r => r.id === move.sel), cx, true);
    return true;
  }

  command(c, cx) {
    if (c === "view-turn" || c === "view-root") this.setView(c.slice(5), cx);
    else if (c.startsWith("filter:")) { this.filterInput.set_value(c.slice(7)); this.setFilter(c.slice(7), cx); }
    else if (/^select:\d+$/.test(c)) this.pick(this.view().rows[Number(c.slice(7))], cx, true);
    else if (c.startsWith("toggle:")) this.toggle(c.slice(7), cx);
    else if (c.startsWith("key:")) this.key(c.slice(4), cx);
  }

  header(v, t) {
    return h_flex().flex_none().items_center().gap(8).px(10).py(7).border_b(1).border_color(t.border)
      .child(h_flex().flex_none().items_center().gap(7).px(9).py(4).rounded(6).bg(t.raised).font_semibold()
        .child(div().child("Mentions")).child(mono(div().text_size(11).text_color(t.accent).child(String(v.count)))))
      .child(mono(label(this.last ? `${this.last} · session ${this.state.time ?? "—"}` : "No Pi session").flex_1().text_right().text_size(11).text_color(t.dim)))
      .when(Boolean(props()?.overlay), el => el.child(div().id("m-close").flex_none().px(5).cursor_pointer()
        .accessibility_label("Close Mentions").text_color(t.muted).on_click(() => this.back()).child("✕")));
  }

  toolbar(t) {
    return h_flex().flex_none().items_center().gap(8).px(10).py(8).border_b(1).border_color(t.border)
      .child(h_flex().id("m-filter").flex_1().min_w(0).h(30).px(7).gap(6).items_center().bg(t.input).rounded(6).border_1().border_color(t.border)
        .on_key_down((e, cx) => {
          if (!["escape", "enter", "down", "ArrowDown"].includes(e.key)) return;
          this.listFocus.focus(); cx.stop_propagation();
        })
        .child(div().id("m-filter-key").cursor_pointer().on_click(() => this.filterInput.focus()).child(cap("/", t)))
        .child(Input.new(this.filterInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground).accessibility_label("Filter mentioned files")))
      .child(h_flex().flex_none().items_center().gap(3).p(2).border_1().border_color(t.border).rounded(6)
        .children([["turn", "t"], ["root", "r"]].map(([view, k]) => button(view, `By ${view}`, k, t,
          (_e, cx) => { this.listFocus.focus(); this.setView(view, cx); }, this.ui.view === view ? "active" : "quiet"))));
  }

  rowFrame(el, r, v, t) {
    return el.id(`m-row-${r.id}`).min_w(0).rounded(5).border_1().border_color(v.selId === r.id ? t.accent : "#00000000")
      .when(v.selId === r.id, el => el.bg(t.selected)).cursor_pointer()
      .hover(s => s.bg(v.selId === r.id ? t.selected : t.hover))
      .on_click((_e, cx) => { this.listFocus.focus(); if (r.isHeader) this.toggle(r.gid, cx); else this.pick(r, cx); });
  }

  row(r, v, t) {
    const el = this.rowFrame(h_flex().flex_none().h(r.isHeader ? 30 : 25).px(7).gap(7).items_center(), r, v, t);
    if (r.isHeader) return el
      .child(div().w(10).flex_none().text_color(t.muted).child(r.isClosed ? "▸" : "▾"))
      .child(label(r.title).max_w(235).font_bold())
      .child(label(r.sub).flex_1().text_size(11).text_color(t.dim))
      .child(div().flex_none().text_size(11).text_color(t.muted).child(String(r.count)))
      .child(r.num ? cap(String(r.num), t) : div().w(16).flex_none());
    return el.when(r.isUrl, el => el.tooltip(r.url))
      .child(div().w(12).flex_none().font_bold().text_color(t[KIND_COLOR[r.kind]]).child(r.letter))
      .child(h_flex().flex_1().min_w(0).gap(7).items_center().overflow_hidden()
        .child(label(r.name).font_medium()).when(Boolean(r.where), el => el.child(label(r.where).flex_1().text_size(11).text_color(t.dim))))
      .child(div().flex_none().text_size(11).text_color(t.muted).child(r.meta));
  }

  preview(r, height, t) {
    const cached = this.cached.get(r.path);
    return h_flex().relative().flex_none().h(height).w_full().min_w(0).items_center().justify_center().overflow_hidden()
      .rounded(4).border_1().border_color(t.border).bg(t.background)
      .child(cached ? image(cached).size_full() : div().text_size(10).text_color(t.dim).child("Preview unavailable"));
  }

  thumbs(rows, v, t) {
    return h_flex().gap(3).flex_none().children(Array.from({ length: 4 }, (_, i) => {
      const r = rows[i];
      if (!r) return div().flex_1().min_w(0);
      return this.rowFrame(v_flex().flex_1().p(3).gap(3), r, v, t)
        .child(this.preview(r, 54, t).child(div().absolute().top(3).left(3).px(4).rounded(3).bg(t.background)
          .text_size(10).font_bold().text_color(t[KIND_COLOR[r.kind]]).child(r.letter)))
        .child(label(r.name).w_full().text_size(10));
    }));
  }

  list(v, t) {
    const st = this.state;
    const empty = st.error || (this.ui.q ? "No mentioned file matches that filter." : st.data ? "No files or links mentioned yet." : this.last ? "Reading Pi session…" : "Focus a Pi agent to see its mentions.");
    return mono(v_flex().id("m-list").flex_1().min_h(0).w_full().p(6).text_size(12)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .on_mouse_down("left", () => this.listFocus.focus())
      .children(v.empty ? [div().p(10).text_color(st.error ? t.blocked : t.muted).child(empty)] :
        listItems(v.rows).map(rs => rs[0].isImg ? this.thumbs(rs, v, t) : this.row(rs[0], v, t))));
  }

  hints(t, pairs) {
    return h_flex().flex_wrap().items_center().gap(8).text_size(10).text_color(t.muted)
      .children(pairs.map(([keys, s]) => h_flex().flex_none().items_center().gap(3)
        .children(keys.map(k => cap(k, t))).child(div().child(s))));
  }

  inspector(v, t) {
    const d = v.detail, r = v.cur;
    if (!d) return null;
    const action = (name, key, shown = key) => button(key, name, shown, t,
      (_e, cx) => this.act(key, r, cx), key === "enter" ? "primary" : "quiet");
    return mono(v_flex().flex_none().gap(7).px(12).py(10).border_t(1).border_color(t.border).bg(t.chrome).text_size(11)
      .when(d.isImg && this.cached.has(r.path), el => el.child(this.preview(r, 132, t)))
      .child(h_flex().items_center().gap(7)
        .when(!d.isHeader, el => el.child(div().flex_none().font_bold().text_color(t[KIND_COLOR[d.kind]]).child(d.letter)))
        .child(label(d.name).flex_1().font_semibold().text_size(13))
        .child(div().flex_none().text_color(t.muted).child(d.meta)))
      .child(div().w_full().min_w(0).whitespace_normal().text_color(t.muted).child(d.path))
      .child(d.isHeader ? this.hints(t, [[["↵"], "fold or unfold"], [["l"], "step into the group"]]) :
        h_flex().flex_wrap().items_center().gap(5).child(action("Open", "enter", "↵"))
          .when(!d.isUrl && !d.isImg, el => el.child(action("Neovim", "e")))
          .when(!d.isUrl, el => el.child(action("Reveal", "o")))
          .child(action(this.copied ? "Copied" : "Copy path", "y"))
          .when(d.isM, el => el.child(action("Diff", "d")))));
  }

  render(cx) {
    const before = this.last;
    if (!checking()) {
      this.follow();
      if (this.last !== before) this.refresh(cx);
    }
    const t = theme(), v = this.view(), overlay = Boolean(props()?.overlay);
    const el = v_flex().id("m-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12)
      .when(overlay, s => s.border_1().border_color(t.border).rounded(9))
      .when(!overlay, s => s.border_l(1).border_color(t.border))
      .overflow_hidden().track_focus(this.listFocus).tab_index(0)
      .on_key_down((e, cx) => {
        if (!this.listFocus.is_focused() || e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
        const printable = /^[\x21-\x7e]$/.test(e.key_char ?? "") ? e.key_char : null;
        const key = printable || (e.key === "g" && e.modifiers?.shift ? "G" : e.key);
        if (this.key(key, cx)) cx.stop_propagation();
      })
      .child(this.header(v, t)).child(this.toolbar(t)).child(this.list(v, t));
    const detail = this.inspector(v, t);
    if (detail) el.child(detail);
    return el.child(div().flex_none().px(12).py(7).border_t(1).border_color(t.border).bg(t.chrome)
      .child(mono(this.hints(t, [[["j", "k"], "move"], [["h", "l"], "fold"], [["1–9"], "jump to group"],
        [["[", "]"], "prev, next group"], [["esc"], "back to terminal"]]))));
  }
}
