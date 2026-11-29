// Mentions: files and URLs the focused agent touched or mentioned.
// Supports Pi, Antigravity CLI (agy), Claude Code, Codex, Cursor and OpenCode.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { focused, agents, hc, exec, home, appHome, theme, settings, run, notify, checking, closeOverlay, props, nextCommand } from "herdr";

import { askPanelFocus, watchPanelFocus } from "./panel-focus.js";
import { AGENTS, baseName, buildView, claudeProjectDir, clock, cursorProjectDir, detectAgent, extractFlag, keepExisting, parseSession, pickRow, piSessionDir, sessionStartOf, softPaths, stepKey } from "./model.js";

const TAIL = 2000000;
const sh = (script, args = []) => exec("sh", ["-c", script, "sh", ...args]);
const sqlQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const cwdVariants = (cwd) => {
  if (!cwd) return [];
  if (cwd === "/tmp" || cwd.startsWith("/tmp/")) return [cwd, "/private" + cwd];
  if (cwd === "/private/tmp" || cwd.startsWith("/private/tmp/")) return [cwd, cwd.slice(8)];
  return [cwd];
};

async function procStartMs(pid) {
  if (!pid) return NaN;
  const r = await sh('date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p "$1" | sed "s/ *$//")" +%s 2>/dev/null', [String(pid)]);
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) && n > 0 ? n * 1000 : NaN;
}

async function lsofPaths(pid) {
  if (!pid) return [];
  const r = await exec("lsof", ["-Fn", "-p", String(pid)]);
  if (r.code !== 0) return [];
  return r.stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
}

async function sqliteQuery(db, sql) {
  return exec("sqlite3", ["-cmd", ".timeout 1000", `file:${db}?mode=ro`, sql]);
}

function pickByTime(items, start, maxDeltaMs = 15000) {
  if (!items.length) return null;
  if (Number.isFinite(start)) {
    const byCreated = items
      .filter((x) => Number.isFinite(x.created) && x.created > 0)
      .map((x) => ({ x, d: Math.abs(x.created - start) }))
      .sort((a, b) => a.d - b.d);
    if (byCreated[0] && byCreated[0].d <= maxDeltaMs) return { pick: byCreated[0].x, how: `start-time match (${byCreated[0].d} ms)` };
    const active = items
      .filter((x) => Number.isFinite(x.updated) && x.updated >= start - 2000)
      .sort((a, b) => b.updated - a.updated);
    if (active[0]) return { pick: active[0], how: "active session match" };
  }
  const newest = [...items].sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0))[0];
  return { pick: newest, how: "most recent session" };
}

// ---- per-agent session resolvers ----
async function resolvePi(info, argv, cwd, pid) {
  const legacy = info.labels?.["pi.session"];
  const labeled = info.labels?.["pi.session.file"] || (legacy?.startsWith("/") ? legacy : "");
  if (labeled) return { agent: "pi", cwd, pid, file: labeled, key: labeled, how: "pi.session.file label" };
  const flag = extractFlag(argv, ["--session"]);
  if (flag) return { agent: "pi", cwd, pid, file: flag, key: flag, how: "argv --session" };
  if (!pid || !cwd) throw new Error("no foreground pid/cwd (not an agent?)");
  const dir = piSessionDir(cwd, home());
  // process start epoch + candidate files (name carries UTC timestamp)
  const s = await sh('date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p "$1" | sed "s/ *$//")" +%s; ls -1 "$2"', [String(pid), dir]);
  if (s.code !== 0) throw new Error("no Pi session dir " + dir + " " + s.stderr.trim());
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
    const file = `${dir}/${pick.n}`;
    return { agent: "pi", cwd, pid, file, key: file, how };
  }
  throw new Error(`no Pi session within 4s of process start (cands ${cands.slice(0, 3).map(c => c.n.slice(0, 23) + "~" + c.d).join(", ")})`);
}

async function resolveAgy(argv, cwd, pid) {
  const agyHome = `${home()}/.gemini/antigravity-cli`;
  const make = (id, how) => {
    const file = `${agyHome}/brain/${id}/.system_generated/logs/transcript.jsonl`;
    return { agent: "agy", cwd, pid, file, key: file, how, mayBeEmpty: true };
  };
  const open = await lsofPaths(pid);
  for (const p of open) {
    const m = /\/\.gemini\/antigravity-cli\/presence\/([0-9a-f-]{36})\.lock$/i.exec(p);
    if (m) return make(m[1], "presence lock");
  }
  for (const p of open) {
    const m = /\/\.gemini\/antigravity-cli\/conversations\/([0-9a-f-]{36})\.db(?:-wal|-shm)?$/i.exec(p);
    if (m) return make(m[1], "open conversation db");
  }
  const flag = extractFlag(argv, ["--conversation", "--resume", "-r"]);
  if (flag) return make(flag, "argv --conversation");
  if (cwd) {
    const db = `${agyHome}/conversation_summaries.db`;
    const uris = [...new Set(cwdVariants(cwd).flatMap((c) => [c, encodeURI(c)]))];
    const likes = uris.map((c) => `workspace_uris LIKE ${sqlQuote(`%"file://${c}"%`)}`).join(" OR ");
    const q = await sqliteQuery(db, `SELECT conversation_id FROM conversation_summaries WHERE parent_conversation_id = '' AND (${likes}) ORDER BY last_modified_time DESC LIMIT 1;`);
    const id = q.code === 0 ? q.stdout.trim() : "";
    if (id) return make(id, "conversation_summaries.db");
  }
  throw new Error("No Antigravity CLI session found for this terminal.");
}

async function resolveClaude(argv, cwd, pid) {
  const claudeHome = `${home()}/.claude`;
  const findById = async (id, prefCwd, how, created = NaN) => {
    for (const c of [...cwdVariants(prefCwd), ...cwdVariants(cwd)]) {
      const cand = `${claudeProjectDir(c, home())}/${id}.jsonl`;
      const chk = await sh('[ -f "$1" ]', [cand]);
      if (chk.code === 0) return { agent: "claude", cwd: prefCwd || cwd, pid, file: cand, key: cand, created, how };
    }
    const found = await sh('find "$1" -maxdepth 2 -name "$2.jsonl" -print -quit 2>/dev/null', [`${claudeHome}/projects`, id]);
    const path = found.stdout.trim();
    if (path) return { agent: "claude", cwd: prefCwd || cwd, pid, file: path, key: path, created, how };
    const fallback = `${claudeProjectDir(prefCwd || cwd || "", home())}/${id}.jsonl`;
    return { agent: "claude", cwd: prefCwd || cwd, pid, file: fallback, key: fallback, created, how, mayBeEmpty: true };
  };
  if (pid) {
    const s = await sh('cat "$1" 2>/dev/null', [`${claudeHome}/sessions/${pid}.json`]);
    if (s.code === 0 && s.stdout.trim()) {
      try {
        const meta = JSON.parse(s.stdout);
        if (meta.sessionId) return findById(meta.sessionId, meta.cwd, "claude pid session", Number(meta.startedAt));
      } catch { /* fall through */ }
    }
  }
  const flag = extractFlag(argv, ["--resume", "--session-id"]);
  if (flag) return findById(flag, cwd, "argv --resume");
  if (!cwd) throw new Error("No Claude Code session found (missing cwd).");
  const start = await procStartMs(pid);
  for (const c of cwdVariants(cwd)) {
    const dir = claudeProjectDir(c, home());
    const st = await sh('stat -f "%B %m %N" "$1"/*.jsonl 2>/dev/null', [dir]);
    const items = st.stdout.split("\n").filter(Boolean).map((line) => {
      const m = /^(\d+) (\d+) (.+)$/.exec(line);
      return m ? { created: Number(m[1]) * 1000, updated: Number(m[2]) * 1000, file: m[3] } : null;
    }).filter(Boolean);
    const chosen = pickByTime(items, start);
    if (chosen) return { agent: "claude", cwd: c, pid, file: chosen.pick.file, key: chosen.pick.file, how: chosen.how };
  }
  throw new Error(`No Claude Code session found for ${cwd}.`);
}

async function resolveCodex(argv, cwd, pid) {
  const codexHome = `${home()}/.codex`;
  const db = `${codexHome}/state_5.sqlite`;
  const byId = async (id, how) => {
    const q = await sqliteQuery(db, `SELECT rollout_path FROM threads WHERE id = ${sqlQuote(id)} LIMIT 1;`);
    const p = q.code === 0 ? q.stdout.trim() : "";
    if (p) return { agent: "codex", cwd, pid, file: p, key: p, how };
    const found = await sh('find "$1" -name "*$2.jsonl" -print -quit 2>/dev/null', [`${codexHome}/sessions`, id]);
    const fp = found.stdout.trim();
    if (fp) return { agent: "codex", cwd, pid, file: fp, key: fp, how };
    return null;
  };
  const open = await lsofPaths(pid);
  for (const p of open) {
    if (/\/\.codex\/sessions\/.*\.jsonl$/.test(p)) return { agent: "codex", cwd, pid, file: p, key: p, how: "open rollout" };
  }
  for (const p of open) {
    const m = /\/\.codex\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/i.exec(p);
    if (m) {
      const hit = await byId(m[1], "thread-writer-lock");
      if (hit) return hit;
    }
  }
  const ri = argv.indexOf("resume");
  const resumeId = (ri >= 0 && typeof argv[ri + 1] === "string" && !argv[ri + 1].startsWith("-")) ? argv[ri + 1] : extractFlag(argv, ["--session", "--thread"]);
  if (resumeId) {
    const hit = await byId(resumeId, "argv resume");
    if (hit) return hit;
  }
  if (cwd) {
    const start = await procStartMs(pid);
    const inList = cwdVariants(cwd).map(sqlQuote).join(", ");
    const q = await sqliteQuery(db, `SELECT rollout_path || char(9) || COALESCE(created_at_ms, created_at * 1000) || char(9) || COALESCE(updated_at_ms, updated_at * 1000) FROM threads WHERE cwd IN (${inList}) AND archived = 0 ORDER BY updated_at DESC LIMIT 20;`);
    if (q.code === 0 && q.stdout.trim()) {
      const items = q.stdout.trim().split("\n").map((line) => {
        const [file, c, u] = line.split("\t");
        return file ? { file, created: Number(c), updated: Number(u) } : null;
      }).filter(Boolean);
      const chosen = pickByTime(items, start);
      if (chosen) return { agent: "codex", cwd, pid, file: chosen.pick.file, key: chosen.pick.file, how: chosen.how };
    }
  }
  throw new Error(`No Codex session found${cwd ? ` for ${cwd}` : ""}.`);
}

async function resolveCursor(argv, cwd, pid) {
  const open = await lsofPaths(pid);
  for (const p of open) {
    if (/\/\.cursor\/projects\/.*\/agent-transcripts\/.*\.jsonl$/.test(p)) {
      return { agent: "cursor", cwd, pid, file: p, key: p, how: "open transcript" };
    }
  }
  const flag = extractFlag(argv, ["--resume"]);
  if (flag) {
    for (const c of cwdVariants(cwd)) {
      const base = `${cursorProjectDir(c, home())}/agent-transcripts`;
      for (const name of [flag, `agent-${flag}`]) {
        const cand = `${base}/${name}/${name}.jsonl`;
        const chk = await sh('[ -f "$1" ]', [cand]);
        if (chk.code === 0) return { agent: "cursor", cwd: c, pid, file: cand, key: cand, how: "argv --resume" };
      }
    }
    const found = await sh('find "$1" -path "*/agent-transcripts/*" \\( -name "$2.jsonl" -o -name "agent-$2.jsonl" \\) -print -quit 2>/dev/null', [`${home()}/.cursor/projects`, flag]);
    if (found.stdout.trim()) return { agent: "cursor", cwd, pid, file: found.stdout.trim(), key: found.stdout.trim(), how: "argv --resume" };
  }
  if (!cwd) throw new Error("No Cursor session found (missing cwd).");
  const start = await procStartMs(pid);
  for (const c of cwdVariants(cwd)) {
    const dir = `${cursorProjectDir(c, home())}/agent-transcripts`;
    const st = await sh('stat -f "%B %m %N" "$1"/*/*.jsonl "$1"/*.jsonl 2>/dev/null', [dir]);
    const items = st.stdout.split("\n").filter(Boolean).map((line) => {
      const m = /^(\d+) (\d+) (.+)$/.exec(line);
      return m ? { created: Number(m[1]) * 1000, updated: Number(m[2]) * 1000, file: m[3] } : null;
    }).filter(Boolean);
    const chosen = pickByTime(items, start);
    if (chosen) return { agent: "cursor", cwd: c, pid, file: chosen.pick.file, key: chosen.pick.file, how: chosen.how };
  }
  throw new Error(`No Cursor transcript found for ${cwd}.`);
}

async function resolveOpencode(argv, cwd, pid) {
  const db = `${home()}/.local/share/opencode/opencode.db`;
  const flag = extractFlag(argv, ["-s", "--session"]);
  if (flag) {
    const q = await sqliteQuery(db, `SELECT time_created FROM session_v2 WHERE id = ${sqlQuote(flag)} LIMIT 1;`);
    const created = q.code === 0 && q.stdout.trim() ? Number(q.stdout.trim()) : NaN;
    return { agent: "opencode", cwd, pid, db, sessionId: flag, created, key: `opencode:${flag}`, how: "argv --session" };
  }
  if (!cwd) throw new Error("No OpenCode session found (missing cwd).");
  const start = await procStartMs(pid);
  const inList = cwdVariants(cwd).map(sqlQuote).join(", ");
  const q = await sqliteQuery(db, `SELECT id || char(9) || time_created || char(9) || time_updated FROM session_v2 WHERE directory IN (${inList}) AND (parent_id IS NULL OR parent_id = '') ORDER BY time_updated DESC LIMIT 20;`);
  if (q.code === 0 && q.stdout.trim()) {
    const items = q.stdout.trim().split("\n").map((line) => {
      const [id, c, u] = line.split("\t");
      return id ? { id, created: Number(c), updated: Number(u) } : null;
    }).filter(Boolean);
    const chosen = pickByTime(items, start);
    if (chosen) return { agent: "opencode", cwd, pid, db, sessionId: chosen.pick.id, created: chosen.pick.created, key: `opencode:${chosen.pick.id}`, how: chosen.how };
  }
  throw new Error(`No OpenCode session found for ${cwd}.`);
}

// ---- terminal -> agent session ----
async function resolveSession(terminal, agentEntry = null) {
  const r = await hc(["get", terminal, "--json"]);
  if (r.code !== 0) throw new Error("hc get failed: " + r.stderr.trim());
  const info = JSON.parse(r.stdout);
  const agent = detectAgent(info, agentEntry);
  const argv = [...(info.argv ?? []), ...(info.foreground?.argv ?? [])];
  const pid = info.foreground?.pid, cwd = info.foreground?.cwd || info.cwd;
  if (agent === "agy") return resolveAgy(argv, cwd, pid);
  if (agent === "claude") return resolveClaude(argv, cwd, pid);
  if (agent === "codex") return resolveCodex(argv, cwd, pid);
  if (agent === "cursor") return resolveCursor(argv, cwd, pid);
  if (agent === "opencode") return resolveOpencode(argv, cwd, pid);
  if (agent === "pi") return resolvePi(info, argv, cwd, pid);
  throw new Error(`Unsupported agent in ${terminal} (${info.status?.app || info.foreground?.name || "unknown"}).`);
}

// ---- session I/O ----
async function load(s, branch) {
  let raw = "", start = NaN;
  if (s.agent === "opencode") {
    const sid = sqlQuote(s.sessionId);
    const sql = `SELECT line FROM (
      SELECT seq AS s, 0 AS o, json_object('oc_type', type, 'ts', time_created, 'data', json(data)) AS line
      FROM session_message WHERE session_id = ${sid} AND type IN ('user', 'assistant')
      UNION ALL
      SELECT m.seq AS s, p.ordinal + 1 AS o, json_object('oc_type', 'part', 'ts', p.time_created, 'data', json(p.data)) AS line
      FROM session_part p JOIN session_message m ON m.id = p.message_id
      WHERE p.session_id = ${sid} AND p.type IN ('tool', 'text')
    ) ORDER BY s ASC, o ASC;`;
    const q = await sqliteQuery(s.db, sql);
    if (q.code !== 0) throw new Error(q.stderr.trim() || "Cannot read OpenCode session.");
    raw = q.stdout;
    start = Number.isFinite(s.created) ? s.created : sessionStartOf(raw.slice(0, raw.indexOf("\n")));
  } else {
    const exists = await sh('[ -f "$1" ]', [s.file]);
    if (exists.code !== 0) {
      if (s.mayBeEmpty) return { data: { roots: {}, turns: [], entries: [], home: home(), cwd: s.cwd, now: Date.now() }, time: "—" };
      throw new Error(`Session file not found: ${s.file}`);
    }
    const r = await sh('head -n1 "$1"; printf "\\n"; tail -c "$2" "$1"', [s.file, String(TAIL)]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Cannot read ${AGENTS[s.agent]?.label ?? "agent"} session.`);
    const nl = r.stdout.indexOf("\n");
    const firstLine = nl >= 0 ? r.stdout.slice(0, nl) : r.stdout;
    start = sessionStartOf(firstLine, baseName(s.file));
    raw = nl >= 0 ? r.stdout.slice(nl + 1) : r.stdout;
  }
  const data = parseSession(raw, { cwd: s.cwd, home: home(), now: Date.now(), branch });
  if (!Number.isFinite(start) && Number.isFinite(s.created)) start = s.created;
  if (!Number.isFinite(start) && data.turns.length) start = data.turns[0].ts;
  const paths = softPaths(data), existing = new Set();
  for (let i = 0; i < paths.length; i += 200) {
    const p = await sh('for p; do [ -f "$p" ] && printf "%s\\0" "$p"; done', paths.slice(i, i + 200));
    for (const path of p.stdout.split("\0")) if (path) existing.add(path);
  }
  return { data: keepExisting(data, existing), time: Number.isFinite(start) ? clock(start) : "—" };
}

const MOD = "mods/mentions";
const KIND_COLOR = { M: "ansi3", R: "ansi4", S: "ansi5", T: "dim" };
const EMPTY = { roots: {}, turns: [], entries: [], now: 0 };
const CACHE = "cache/mentions";
const freshUI = () => ({ view: "turn", q: "", opened: {}, sel: null, selFile: null });
const monoFont = () => settings()?.font_family ?? "JetBrains Mono";
const mono = (el) => el.font_family(monoFont());
const label = (s) => div().min_w(0).truncate().child(s);

// Scale a theme color's alpha (#rgb, #rrggbb, #rrggbbaa), matching herdr-t3's shared/color.js.
function alpha(color, share) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color ?? "");
  if (!m) return color;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const own = hex.length === 8 ? parseInt(hex.slice(6), 16) : 255;
  return `#${hex.slice(0, 6)}${Math.round(own * parseInt(share, 16) / 255).toString(16).padStart(2, "0")}`;
}

// T3 Kbd pill: soft foreground wash, no heavy border.
const keycap = (s, t) => div().min_w(18).h(18).px(4).flex().flex_none().items_center().justify_center().rounded(4)
  .bg(alpha(t.foreground, "12")).text_size(10).font_medium().text_color(alpha(t.foreground, "bf")).child(s);

// T3 status badge: 18px tinted square pill (or external-link icon for URLs).
const kindBadge = (t, kind, letter, isUrl = false) => {
  const color = isUrl ? t.ansi4 : t[KIND_COLOR[kind]] ?? t.dim;
  const fill = isUrl || kind !== "T" ? alpha(color, "1a") : alpha(t.foreground, "10");
  return h_flex().size(18).flex_none().items_center().justify_center().rounded(4).bg(fill)
    .child(isUrl
      ? svg(`${MOD}/icons/external-link.svg`).size(11).flex_none().text_color(color)
      : mono(div().text_size(10).font_semibold().text_color(color).child(letter)));
};

// T3 action button: solid primary or outlined secondary, never accent fill.
const actionButton = (t, { id, text, icon, key, primary = false, onClick }) => h_flex()
  .id(`m-btn-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
  .text_size(11).font_medium().cursor_pointer().role("button").accessibility_label(text)
  .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.9)))
  .when(!primary, (el) => el.bg(t.raised).border_1().border_color(t.input).text_color(t.foreground).hover((s) => s.opacity(0.9)))
  .on_click(onClick)
  .when(Boolean(icon), (el) => el.child(svg(`${MOD}/icons/${icon}.svg`).size(12).flex_none().text_color(primary ? t.solid_foreground : t.muted)))
  .child(div().child(text))
  .when(Boolean(key), (el) => el.child(mono(div().text_size(10).text_color(primary ? alpha(t.solid_foreground, "bf") : t.dim).child(key))));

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
    this.last = this.lastPane = this.lastAgent = null;
    this.state = {};
    this.ui = freshUI();
    this.copied = false;
    this.copiedSeq = 0;
    this.filterFocused = false;
    this.usingKeys = false;
    this.branches = new Map();
    this.cached = new Map();
    this.cacheId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    this.cacheSerial = 0;
    this.listFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.filterInput = InputState.new({ placeholder: "Filter files and links…" });
    if (checking()) return;
    if (p?.overlay) cx.timer.after(0, () => this.listFocus.focus());
    else watchPanelFocus(this, "mentions", cx, () => this.listFocus);
    this.filterInput.on("change", (_e, cx) => this.setFilter(this.filterInput.value(), cx));
    this.filterInput.on("submit", () => { this.usingKeys = true; this.listFocus.focus(); });
    this.filterInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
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
    const agent = f?.terminal ? agents().find((a) => a.address === f.terminal) : null;
    if (agent) {
      this.last = f.terminal;
      this.lastPane = f.pane;
      this.lastAgent = agent;
    }
  }

  refresh(cx) {
    this.follow();
    const terminal = this.last, agentEntry = this.lastAgent;
    if (!terminal || this.loading || this.closed) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const session = await resolveSession(terminal, agentEntry);
        if (session.cwd && !this.branches.has(session.cwd)) {
          const b = await exec("git", ["-C", session.cwd, "rev-parse", "--abbrev-ref", "HEAD"]);
          this.branches.set(session.cwd, b.code === 0 ? b.stdout.trim() : null);
        }
        const st = await load(session, session.cwd ? this.branches.get(session.cwd) : null);
        if (this.closed || this.last !== terminal) return;
        if (this.state.key !== session.key) {
          this.ui = { ...freshUI(), view: this.ui.view, q: this.ui.q };
        }
        this.state = { ...st, terminal, key: session.key, file: session.file ?? null, agent: session.agent, agentLabel: AGENTS[session.agent]?.label ?? "" };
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
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
    run(`t3-files.open:${absPath}`);
    // Files comes to the front and takes the keyboard, so ⌃Tab goes on from there (as the layout's `mod:t3-files` keys).
    if (!props()?.overlay) askPanelFocus("files");
  }

  openDefault(absPath) {
    return exec("/usr/bin/open", ["--", absPath])
      .then(r => { if (r.code !== 0) throw new Error(r.stderr.trim() || `open exited with code ${r.code}`); })
      .catch(e => notify({ title: "Couldn't open this file", body: String(e), level: "error" }));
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
    else if (key === "o" && !r.isUrl) this.openDefault(r.path);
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
    const overlay = Boolean(props()?.overlay);
    const agent = this.state.agentLabel;
    const meta = this.last ? `${this.last} · ${this.state.time ?? "—"}` : "";
    const countPill = v.count > 0 && mono(div().h(18).px(5).flex().flex_none().items_center().justify_center().rounded(4)
      .bg(alpha(t.foreground, "12")).text_size(11).font_medium().text_color(t.muted).child(String(v.count)));
    const switcher = h_flex().flex_none().items_center().gap(2).p(2).rounded(6).bg(alpha(t.foreground, "0a"))
      .children([["turn", "By turn", "t"], ["root", "By root", "r"]].map(([view, title, k]) => {
        const active = this.ui.view === view;
        return h_flex().id(`m-btn-${view}`).h(22).px(7).gap(4).flex_none().items_center().rounded(4)
          .text_size(11).font_medium().role("button").accessibility_label(`${title} (${k})`)
          .when(active, (el) => el.bg(t.raised).text_color(t.foreground))
          .when(!active, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
          .on_click((_e, cx) => { this.usingKeys = false; this.listFocus.focus(); this.setView(view, cx); })
          .child(div().child(title));
      }));
    return v_flex().flex_none().px(12).pt(overlay ? 10 : 8).pb(8).gap(8).border_b(1).border_color(alpha(t.foreground, "12"))
      .when(overlay, (el) => el.child(h_flex().items_center().gap(8)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Mentions"))
        .when(Boolean(countPill), (e) => e.child(countPill))
        .child(div().flex_1())
        .child(h_flex().id("m-close").size(24).flex_none().items_center().justify_center().rounded(6)
          .role("button").accessibility_label("Close Mentions").hover((s) => s.bg(alpha(t.foreground, "0a")))
          .on_click(() => this.back()).child(svg(`${MOD}/icons/x.svg`).size(14).text_color(t.dim)))))
      .child(h_flex().items_center().gap(8).min_h(26)
        .child(h_flex().flex_1().min_w(0).items_center().gap(6)
          .when(Boolean(this.last), (e) => e
            .when(Boolean(agent), (a) => a.child(label(agent).text_size(12).font_medium().text_color(alpha(t.foreground, "e6"))))
            .child(mono(label(meta).text_size(11).text_color(t.dim)))
            .when(!overlay && Boolean(countPill), (c) => c.child(countPill)))
          .when(!this.last, (e) => e.child(label("No agent session").text_size(12).text_color(t.dim))))
        .child(switcher))
      .child(this.toolbar(t));
  }

  toolbar(t) {
    const hasQuery = Boolean(this.ui.q);
    return h_flex().id("m-filter").w_full().h(28).px(8).gap(6).items_center().rounded(6).border_1()
      .border_color(this.filterFocused ? t.accent : alpha(t.foreground, "14"))
      .bg(this.filterFocused ? t.background : alpha(t.foreground, "0a"))
      .on_mouse_down("left", (_e, cx) => { this.filterInput.focus(); cx.stop_propagation(); })
      .on_key_down((e, cx) => {
        if (!["escape", "enter", "down", "ArrowDown"].includes(e.key)) return;
        this.usingKeys = true;
        this.listFocus.focus();
        cx.stop_propagation();
      })
      .child(svg(`${MOD}/icons/search.svg`).size(13).flex_none().text_color(this.filterFocused ? t.foreground : t.dim))
      .child(Input.new(this.filterInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground).accessibility_label("Filter mentioned files"))
      .when(hasQuery, (el) => el.child(h_flex().id("m-filter-clear").size(18).flex_none().items_center().justify_center().rounded(4)
        .cursor_pointer().role("button").accessibility_label("Clear filter").hover((s) => s.bg(alpha(t.foreground, "12")))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.filterInput.set_value(""); this.setFilter("", cx); this.listFocus.focus(); })
        .child(svg(`${MOD}/icons/x.svg`).size(11).text_color(t.dim))))
      .when(!hasQuery && !this.filterFocused, (el) => el.child(div().id("m-filter-key").flex_none().cursor_pointer()
        .on_click(() => this.filterInput.focus()).child(keycap("/", t))));
  }

  rowFrame(el, r, v, t) {
    const selected = v.selId === r.id;
    const ringed = selected && this.usingKeys && this.listFocus?.is_focused();
    return el.id(`m-row-${r.id}`).min_w(0).rounded(6).border_1()
      .border_color(ringed ? t.accent : "#00000000")
      .when(selected, (s) => s.bg(alpha(t.foreground, "16")))
      .when(!selected, (s) => s.hover((h) => h.bg(alpha(t.foreground, "0a"))))
      .cursor_pointer()
      .on_click((_e, cx) => {
        this.usingKeys = false;
        this.listFocus.focus();
        if (r.isHeader) this.toggle(r.gid, cx);
        else this.pick(r, cx);
      });
  }

  row(r, v, t, first = false) {
    if (r.isHeader) {
      const byTurn = this.ui.view === "turn";
      return this.rowFrame(h_flex().flex_none().h(28).px(6).gap(6).items_center().when(!first, (el) => el.mt(6)), r, v, t)
        .child(svg(`${MOD}/icons/chevron-${r.isClosed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .when(byTurn, (el) => el
          .child(mono(div().flex_none().text_size(11).text_color(t.dim).child(r.title)))
          .child(label(r.sub).flex_1().text_size(12).font_medium().text_color(alpha(t.foreground, "e6"))))
        .when(!byTurn, (el) => el
          .child(label(r.title).max_w(220).text_size(12).font_medium().text_color(alpha(t.foreground, "e6")))
          .child(label(r.sub).flex_1().text_size(11).text_color(t.dim)))
        .child(mono(div().flex_none().text_size(11).text_color(t.dim).child(String(r.count))))
        .when(Boolean(r.num), (el) => el.child(div().opacity(0.75).child(keycap(String(r.num), t))));
    }
    return this.rowFrame(h_flex().flex_none().h(28).pl(24).pr(6).gap(8).items_center(), r, v, t)
      .when(r.isUrl, (el) => el.tooltip(r.url))
      .child(kindBadge(t, r.kind, r.letter, r.isUrl))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().overflow_hidden()
        .child(label(r.name).text_size(12).font_medium().text_color(t.foreground))
        .when(Boolean(r.where), (el) => el.child(label(r.where).flex_1().text_size(11).text_color(t.dim))))
      .child(mono(div().flex_none().text_size(11).text_color(t.dim).child(r.meta)));
  }

  preview(r, height, t) {
    const cached = this.cached.get(r.path);
    return h_flex().relative().flex_none().h(height).w_full().min_w(0).items_center().justify_center().overflow_hidden()
      .rounded(4).border_1().border_color(alpha(t.foreground, "1a")).bg(t.background)
      .child(cached ? image(cached).size_full() : div().text_size(10).text_color(t.dim).child("Preview unavailable"));
  }

  thumbs(rows, v, t) {
    return h_flex().pl(24).pr(6).py(3).gap(6).flex_none().children(Array.from({ length: 4 }, (_, i) => {
      const r = rows[i];
      if (!r) return div().flex_1().min_w(0);
      return this.rowFrame(v_flex().flex_1().p(3).gap(4), r, v, t)
        .child(this.preview(r, 56, t).child(div().absolute().top(4).left(4).child(kindBadge(t, r.kind, r.letter, false))))
        .child(label(r.name).w_full().text_size(10).text_color(t.muted));
    }));
  }

  list(v, t) {
    const st = this.state;
    const empty = st.error || (this.ui.q ? "No mentioned file matches that filter." : st.data ? "No files or links mentioned yet." : this.last ? "Reading session…" : "Focus an agent to see its mentions.");
    const items = listItems(v.rows);
    return v_flex().id("m-list").flex_1().min_h(0).w_full().px(6).py(6).gap(1).text_size(12)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .on_mouse_down("left", () => { this.usingKeys = false; this.listFocus.focus(); })
      .children(v.empty
        ? [div().px(12).py(28).text_center().text_size(12).whitespace_normal().text_color(st.error ? t.ansi1 : t.dim).child(empty)]
        : items.map((rs, i) => rs[0].isImg ? this.thumbs(rs, v, t) : this.row(rs[0], v, t, i === 0)));
  }

  hints(t, pairs) {
    return h_flex().flex_wrap().items_center().gap(10).text_size(11).text_color(t.dim)
      .children(pairs.map(([keys, s]) => h_flex().flex_none().items_center().gap(4)
        .children(keys.map((k) => keycap(k, t))).child(div().child(s))));
  }

  inspector(v, t) {
    const d = v.detail, r = v.cur;
    if (!d) return null;
    const actBtn = (text, key, icon, shown = key) => actionButton(t, {
      id: key, text, icon, key: shown, primary: key === "enter",
      onClick: (_e, cx) => this.act(key, r, cx),
    });
    return v_flex().flex_none().gap(8).px(12).py(10)
      .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "05")).text_size(12)
      .when(d.isImg && this.cached.has(r.path), (el) => el.child(this.preview(r, 128, t)))
      .child(h_flex().items_center().gap(8)
        .when(!d.isHeader, (el) => el.child(kindBadge(t, d.kind, d.letter, d.isUrl)))
        .child(label(d.name).flex_1().font_semibold().text_size(13).text_color(t.foreground))
        .child(mono(div().flex_none().text_size(11).text_color(t.dim).child(d.meta))))
      .child(mono(div().w_full().min_w(0).whitespace_normal().text_size(11).text_color(t.dim).child(d.path)))
      .child(d.isHeader ? this.hints(t, [[["↵"], "fold or unfold"], [["l"], "step in"]]) :
        h_flex().flex_wrap().items_center().gap(4)
          .child(actBtn(d.isUrl ? "Open" : "Herdr Files", "enter", d.isUrl ? "external-link" : "folder-tree", "↵"))
          .when(!d.isUrl && !d.isImg, (el) => el.child(actBtn("Neovim", "e", "square-pen")))
          .when(!d.isUrl, (el) => el.child(actBtn("Default app", "o", "app-window")))
          .child(actBtn(this.copied ? "Copied" : "Copy path", "y", this.copied ? "check" : "copy"))
          .when(d.isM, (el) => el.child(actBtn("Diff", "d", "git-branch"))));
  }

  render(cx) {
    const before = this.last;
    if (!checking()) {
      this.follow();
      if (this.last !== before) this.refresh(cx);
    }
    const t = theme(), v = this.view(), overlay = Boolean(props()?.overlay);
    const el = v_flex().id("m-root").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(13)
      .when(overlay, (s) => s.border_1().border_color(t.border).rounded(12))
      .overflow_hidden().track_focus(this.listFocus).tab_index(0)
      .on_key_down((e, cx) => {
        if (!this.listFocus.is_focused() || e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
        const printable = /^[\x21-\x7e]$/.test(e.key_char ?? "") ? e.key_char : null;
        const key = printable || (e.key === "g" && e.modifiers?.shift ? "G" : e.key);
        this.usingKeys = true;
        if (this.key(key, cx)) cx.stop_propagation();
      })
      .child(this.header(v, t)).child(this.list(v, t));
    const detail = this.inspector(v, t);
    if (detail) el.child(detail);
    return el.child(div().flex_none().px(12).py(7)
      .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "06"))
      .child(this.hints(t, [[["j", "k"], "move"], [["h", "l"], "fold"], [["1–9"], "group"], [["esc"], "terminal"]])));
  }
}
