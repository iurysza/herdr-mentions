// Mentions: files and URLs the focused Pi agent touched or mentioned.
// Session file comes from the `pi.session.file` hc label (set by pi-herdr-attention), with a start-time fallback.
// Older pi-herdr-attention wrote the path to `pi.session`, which now holds the session name.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { focused, agents, hc, exec, home, theme, run, checking, closeOverlay, props, nextCommand } from "herdr";

const TAIL = 2000000, MAX = 30;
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

// ---- extraction (plain regexes; paths found in text must exist on disk) ----
const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g;
const PATH_RE = /(?:^|[\s"'`(=:])((?:~\/|\.{1,2}\/|\/)[\w.@+\-\/]+(?::\d+)?|[\w.\-]+(?:\/[\w.\-@+]+)+\.\w+(?::\d+)?)/g;
function scan(text, marker, out) {
  for (const m of text.matchAll(URL_RE)) out.push({ kind: "url", value: m[0].replace(/[.,;:]+$/, ""), marker });
  for (const m of text.matchAll(PATH_RE)) {
    const [p, line] = m[1].split(/:(\d+)$/);
    if (p.length > 2 && !/^https?:/.test(p)) out.push({ kind: "file", value: p, line: line ? Number(line) : null, marker, soft: true });
  }
}
function extract(tail, cwd) {
  const lines = tail.split("\n").slice(1); // first line is partial
  const out = [];
  for (const l of lines) {
    if (!l.startsWith("{")) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const m = o.message;
    if (o.type !== "message" || m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const it of m.content) {
      if (it.type === "toolCall") {
        const a = it.arguments ?? {};
        if (["read", "edit", "write"].includes(it.name) && typeof a.path === "string")
          out.push({ kind: "file", value: a.path, line: it.name === "read" ? a.offset ?? null : null, marker: it.name });
        else if (it.name === "bash" && typeof a.command === "string") scan(a.command, "bash", out);
      } else if (it.type === "text" && typeof it.text === "string") scan(it.text, "text", out);
    }
  }
  // newest first, dedupe
  const seen = new Set(), res = [];
  const abs = (p) => p.startsWith("~/") ? home() + p.slice(1) : p.startsWith("/") ? p : `${cwd}/${p.replace(/^\.\//, "")}`;
  for (let i = out.length - 1; i >= 0; i--) {
    const e = out[i]; if (e.kind === "file") e.path = abs(e.value);
    const k = e.kind + ":" + (e.path ?? e.value);
    if (seen.has(k)) continue; seen.add(k); res.push(e);
  }
  return res;
}

async function load(terminal) {
  const s = await resolveSession(terminal);
  const t = await exec("tail", ["-c", String(TAIL), s.file]);
  if (t.code !== 0) throw new Error("tail failed");
  let ents = extract(t.stdout, s.cwd);
  // soft (regex-found) paths must exist
  const soft = ents.filter(e => e.soft).slice(0, 200);
  if (soft.length) {
    const r = await sh('for p; do [ -f "$p" ] && printf "%s\\0" "$p"; done', soft.map(e => e.path));
    const ok = new Set(r.stdout.split("\0"));
    ents = ents.filter(e => !e.soft || ok.has(e.path));
  }
  return { session: s, ents: ents.slice(0, MAX) };
}

const isAgent = (t) => agents().some((a) => a.address === t);
const MARK = { read: "ansi4", edit: "ansi3", write: "ansi2", bash: "ansi5", text: "dim" };

export default class Mentions extends View {
  init(_p, cx) {
    this.state = { terminal: null }; this.last = null; this.lastPane = null; this.busy = false;
    if (checking()) return;
    this.refresh(cx);
    // test hook: `herdr-app do mentions.click-N` runs the same open() a click runs
    cx.spawn(async (cx) => { for (;;) { const c = await nextCommand(); const m = /^click-(\d+)$/.exec(c); const e = c === "click-url" ? this.state.ents?.find(x => x.kind === "url") : m && this.state.ents?.[+m[1]]; if (e) this.open(e, cx); } });
    cx.timer.every(4000, (cx) => this.refresh(cx));
  }

  refresh(cx) {
    const f = focused();
    if (f?.terminal && isAgent(f.terminal)) { this.last = f.terminal; this.lastPane = f.pane; }
    const terminal = this.last;
    if (!terminal || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { this.state = { terminal, ...(await load(terminal)) }; }
      catch (e) { this.state = { terminal, error: String(e?.message ?? e) }; }
      finally { this.busy = false; cx.notify(); }
    });
  }

  open(e, cx) {
    if (e.kind === "url") exec("open", [e.value]);
    else run("pane.split", { direction: "right", ...(this.lastPane ? { pane: this.lastPane } : {}), argv: ["nvim", ...(e.line ? [`+${e.line}`] : []), e.path] });
  }

  render(cx) {
    const f = focused();
    if (f?.terminal && isAgent(f.terminal) && f.terminal !== this.last) { this.last = f.terminal; this.lastPane = f.pane; this.refresh(cx); }
    const t = theme(), st = this.state;
    return v_flex().id("m-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12).border_1().border_color(t.border).rounded(10).overflow_hidden()
      .child(v_flex().flex_none().p(10).gap(2).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(div().font_semibold().child("Mentions"))
          .child(div().flex_1())
          .child(div().id("m-close").px(6).cursor_pointer().text_color(t.muted).on_click(() => closeOverlay(props().overlay)).child("✕")))
        .child(div().text_color(t.dim).child(`terminal: ${this.last ?? "none"}`))
        .child(div().text_color(t.dim).truncate().child(`session: ${st.session ? st.session.file.split("/").pop() : "—"}`))
        .child(div().text_color(t.dim).child(st.session ? `via ${st.session.how}` : "")))
      .child(v_flex().id("m-list").flex_1().min_h(0).overflow_y_scrollbar().p(4)
        .when(Boolean(st.error), el => el.child(div().p(8).text_color(t.blocked).child(st.error)))
        .children((st.ents ?? []).map((e, i) =>
          h_flex().id(`m-${i}`).h(24).flex_none().px(6).gap(8).items_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.open(e, cx))
            .child(div().w(44).flex_none().text_size(10).text_color(t[MARK[e.marker]]).child(e.marker))
            .child(div().w(26).flex_none().text_size(10).text_color(t.dim).child(e.kind === "url" ? "url" : "file"))
            .child(div().flex_1().min_w(0).truncate().child((e.kind === "url" ? e.value : e.path.replace(home(), "~")) + (e.line ? `:${e.line}` : ""))))));
  }
}
