// Artifacts (the mod id stays `mentions`): a project's saved artifacts, and the files and URLs the focused agent touched or
// mentioned this session, any of which can be saved to the project.
// Supports Pi, Antigravity CLI (agy), Claude Code, Codex, Cursor and OpenCode.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle, Editor, EditorState, TextView } from "gpui-base";
import { focused, agents, terminals, hc, exec, home, appHome, theme, settings, run, notify, checking, closeOverlay, props, nextCommand, readTextFile, writeTextFile } from "herdr";
import net from "net";
import { exists } from "fs/promises";

import { slotInFront, watchPanelFocus } from "./panel-focus.js";
import { FileBrowser } from "./fb/fb-view.js";
import { alpha } from "./fb/color.js";
import { button } from "./fb/button.js";
import { TEXT, RADIUS, ROW, BADGE } from "./fb/tokens.js";
import { badge, blank, clearButton, count, field, rowFill, sectionHead, sectionLabel, segmented } from "./fb/parts.js";
import { DEFAULT_ACTIONS, resolveNodeBin, startPlannotatorSession, stopPlannotatorSession } from "./fb/fb-actions.js";
import { isRemoteTerminal, remoteFeedbackLabel } from "./fb/fb-model.js";
import { AGENTS, ARTIFACT_CATEGORIES, splitAddress, remoteCachePath, DEFAULT_EXTERNAL_DOMAINS, addDomain, removeDomain, resetDomains, withExternalDomains, describePreviewProblem, describeProblem, shortPath, externalDomains, linkCard, opensExternally, canAnnotateInPlannotator, THUMB_H, THUMB_W, audioProgress, baseName, buildFileBrowserRoots, buildRows, selectIn, claudeProjectDir, clock, coverPlan, coverRect, createParser, SLIM_SKIP_PERL, cursorProjectDir, detectAgent, editorLanguage, extractFlag, extractHtmlTitle, formatAudioTime, nextAudioRate, pdfPageCount, textFace, fileTypeLabel, keepExisting, hardPaths, markGone, markdownExcerpt, GONE, parseJson, parseSession, pickRow, piSessionDir, previewKind, previewSequence, safeSlice, sessionStartOf, sessionTitle, softPaths, stepKey } from "./model.js";

import { AUDIENCES, KIND_FILTERS, PROJECT_LAYOUTS, addArgs, buildProjectRows, canSaveRow, detectProject, freshProjectUI, mergeIndexes, nexusError, nextLayout, parseCatalog, pinArgs, pressSubtitle, removeArgs, savedKeys, splitFiles, targetKey } from "./artifact-index.js";
import { INSIDE_FILE_MAX, INSIDE_TOTAL_MAX, READ_INSIDE, insideDoc, insideOf, insideSnippet, nextInside, splitInside } from "./artifact-search.js";
import { WEEKDAYS, buildCalendar, dayOf, dayTitle, freshCalendar, monthOf, monthTitle, rowSubtitle, shiftMonth, togglePick } from "./artifact-calendar.js";

const TAIL = 2000000;
// A shell script with literal argv, here or on a linked machine (`on`, e.g. "jetson-nano").
const sh = (script, args = [], on = null) => on ? exec("sh", ["-c", script, "sh", ...args], { on }) : exec("sh", ["-c", script, "sh", ...args]);
// macOS `open`, throwing when it fails. A page (`browser`) tries Zen Browser first, then the default app when Zen is missing or fails.
const ZEN_BUNDLE = "app.zen-browser.zen";
const isHtmlFile = (path) => /\.html?$/i.test(path ?? "");
// What may go to the browser: web links, and file URLs of HTML pages only (a plain open of any other file URL could launch an app).
const isBrowserUrl = (url) => /^https?:\/\//i.test(url ?? "") || /^file:\/\/\/[^?#]+\.html?(?:[?#]|$)/i.test(url ?? "");
async function macOpen(args, { browser = false } = {}) {
  if (browser && (await exec("/usr/bin/open", ["-b", ZEN_BUNDLE, ...args]).catch(() => null))?.code === 0) return;
  const r = await exec("/usr/bin/open", args);
  if (r?.code !== 0) throw new Error(r?.stderr?.trim() || `open exited with code ${r?.code}`);
}
const sqlQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const cwdVariants = (cwd) => {
  if (!cwd) return [];
  if (cwd === "/tmp" || cwd.startsWith("/tmp/")) return [cwd, "/private" + cwd];
  if (cwd === "/private/tmp" || cwd.startsWith("/private/tmp/")) return [cwd, cwd.slice(8)];
  return [cwd];
};

async function procStartMs(pid, on = null) {
  if (!pid) return NaN;
  const r = await sh('date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p "$1" | sed "s/ *$//")" +%s 2>/dev/null', [String(pid)], on);
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) && n > 0 ? n * 1000 : NaN;
}

async function lsofPaths(pid, on = null) {
  if (!pid) return [];
  const r = await exec("lsof", ["-Fn", "-p", String(pid)], ...(on ? [{ on }] : []));
  if (r.code !== 0) return [];
  return r.stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
}

async function sqliteQuery(db, sql, on = null) {
  return exec("sqlite3", ["-cmd", ".timeout 1000", `file:${db}?mode=ro`, sql], ...(on ? [{ on }] : []));
}

// Where a session lives: the machine (null here) and that machine's home, with the host calls bound to it.
function machineHost(on, homeDir) {
  return {
    on, home: homeDir,
    sh: (script, args = []) => sh(script, args, on),
    sqlite: (db, sql) => sqliteQuery(db, sql, on),
    lsof: (pid) => lsofPaths(pid, on),
    procStart: (pid) => procStartMs(pid, on),
  };
}

// A linked machine's $HOME, asked once per machine (an hc round trip is ~0.1 s).
const remoteHomes = new Map();
async function machineHome(on) {
  if (!on) return home();
  if (remoteHomes.has(on)) return remoteHomes.get(on);
  const r = await sh('printf %s "$HOME"', [], on);
  const h = r.code === 0 ? r.stdout.trim() : "";
  if (!h.startsWith("/")) throw new Error(`Cannot read ${on}'s home folder.`);
  remoteHomes.set(on, h);
  return h;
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
async function resolvePi(info, argv, cwd, pid, m = machineHost(null, home())) {
  const legacy = info.labels?.["pi.session"];
  const labeled = info.labels?.["pi.session.file"] || (legacy?.startsWith("/") ? legacy : "");
  if (labeled) return { agent: "pi", cwd, pid, file: labeled, key: labeled, how: "pi.session.file label" };
  const flag = extractFlag(argv, ["--session"]);
  if (flag) return { agent: "pi", cwd, pid, file: flag, key: flag, how: "argv --session" };
  if (!pid || !cwd) throw new Error("no foreground pid/cwd (not an agent?)");
  const dir = piSessionDir(cwd, m.home);
  // Pi names a session after the moment it starts it. The process start finds a fresh Pi; the terminal's own start
  // finds the session a Pi that quit and came back (`pi -c`, `pi -r`, an update) carried on, when no label says so.
  // One shell call: the process start, then the name and first line of every file named within 4 s of either.
  const created = Number(info.created_ms);
  const s = await m.sh(PI_CANDIDATES, [String(pid), dir, ...(Number.isFinite(created) && created > 0 ? secondsAround(created) : [])]);
  if (s.code !== 0) throw new Error("no Pi session dir " + dir + " " + s.stderr.trim());
  const [startS, ...rows] = s.stdout.split("\n").filter(Boolean);
  const start = Number(startS) * 1000;
  const files = new Map();
  for (const row of rows) {
    const tab = row.indexOf("\t"), n = tab < 0 ? row : row.slice(0, tab), t = piFileTime(n);
    if (Number.isFinite(t)) files.set(n, { n, t, head: tab < 0 ? "" : row.slice(tab + 1) });
  }
  const tried = [];
  for (const [what, at] of [["start-time", start], ["terminal start", created]]) {
    if (!Number.isFinite(at) || at <= 0) continue;
    const hit = await pickPiRoot([...files.values()], at, what, argv, dir, m);
    if (hit) return { agent: "pi", cwd, pid, file: `${dir}/${hit.n}`, key: `${dir}/${hit.n}`, how: hit.how };
    tried.push(what);
  }
  throw new Error(`no Pi session within 4s of ${tried.join(" or ") || "process start"} in ${dir}`);
}

// $1 pid, $2 session folder, then more name prefixes (YYYY-MM-DDTHH-MM-SS) to look for. Prints the process start
// (epoch seconds), then "name<TAB>first line" for each file named in the 9 seconds around it or with a given prefix.
const PI_CANDIDATES = [
  'pid=$1; dir=$2; shift 2',
  'st=$(date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p "$pid" | sed "s/ *$//")" +%s 2>/dev/null)',
  '[ -d "$dir" ] || { echo "no such folder" >&2; exit 1; }',
  'echo "${st:-0}"',
  'if [ -n "$st" ]; then for d in -4 -3 -2 -1 0 1 2 3 4; do set -- "$@" "$(date -u -r "$((st + d))" +%Y-%m-%dT%H-%M-%S)"; done; fi',
  'for p; do for f in "$dir/$p"-*Z_*.jsonl; do [ -f "$f" ] || continue; printf "%s\\t" "${f##*/}"; head -n1 "$f" | head -c 4096 | tr -d "\\n\\t"; printf "\\n"; done; done',
  'exit 0',
].join("\n");

// The UTC name prefixes (to the second) of the 9 seconds around `ms`.
function secondsAround(ms) {
  const out = [];
  for (let d = -4; d <= 4; d++) out.push(new Date(Math.floor(ms / 1000) * 1000 + d * 1000).toISOString().slice(0, 19).replace(/:/g, "-"));
  return out;
}

// A Pi session file's start time, from its name (`2026-12-01T12-00-58-023Z_<id>.jsonl`).
function piFileTime(name) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z_.*\.jsonl$/.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7].slice(0, 3)) : NaN;
}

// The root session (not a fork or subagent) started within 4 s of `at`, from the first lines already read; ties
// (1 s resolution) go to the session whose first prompt is the terminal's launch prompt.
async function pickPiRoot(files, at, what, argv, dir, m) {
  const roots = files.map((c) => ({ ...c, d: Math.abs(c.t - at) })).filter((c) => {
    if (c.d > 4000) return false;
    let hd; try { hd = JSON.parse(c.head); } catch { return false; }
    return hd.type === "session" && !hd.parentSession;
  }).sort((a, b) => a.d - b.d);
  if (!roots.length) return null;
  if (roots.length === 1) return { ...roots[0], how: `${what} match (${roots[0].d} ms)` };
  const hay = argv.join("\n");
  for (const c of roots) {
    const g = await m.sh('grep -m1 \'"role":"user"\' "$1"', [`${dir}/${c.n}`]);
    let um; try { um = parseJson(g.stdout).message; } catch { continue; }
    const txt = safeSlice((Array.isArray(um.content) ? um.content.map(x => x.text ?? "").join("") : String(um.content ?? "")).trim(), 80);
    if (txt && hay.includes(txt)) return { ...c, how: `${what} ${c.d} ms + prompt match among ${roots.length}` };
  }
  return { ...roots[0], how: `${what} match (${roots[0].d} ms) AMBIGUOUS (${roots.length} candidates)` };
}

async function resolveAgy(argv, cwd, pid, m = machineHost(null, home())) {
  const agyHome = `${m.home}/.gemini/antigravity-cli`;
  const make = (id, how) => {
    const file = `${agyHome}/brain/${id}/.system_generated/logs/transcript.jsonl`;
    return { agent: "agy", cwd, pid, file, key: file, how, mayBeEmpty: true };
  };
  const open = await m.lsof(pid);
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
    const q = await m.sqlite(db, `SELECT conversation_id FROM conversation_summaries WHERE parent_conversation_id = '' AND (${likes}) ORDER BY last_modified_time DESC LIMIT 1;`);
    const id = q.code === 0 ? q.stdout.trim() : "";
    if (id) return make(id, "conversation_summaries.db");
  }
  throw new Error("No Antigravity CLI session found for this terminal.");
}

async function resolveClaude(argv, cwd, pid, m = machineHost(null, home())) {
  const claudeHome = `${m.home}/.claude`;
  const findById = async (id, prefCwd, how, created = NaN) => {
    for (const c of [...cwdVariants(prefCwd), ...cwdVariants(cwd)]) {
      const cand = `${claudeProjectDir(c, m.home)}/${id}.jsonl`;
      const chk = await m.sh('[ -f "$1" ]', [cand]);
      if (chk.code === 0) return { agent: "claude", cwd: prefCwd || cwd, pid, file: cand, key: cand, created, how };
    }
    const found = await m.sh('find "$1" -maxdepth 2 -name "$2.jsonl" -print -quit 2>/dev/null', [`${claudeHome}/projects`, id]);
    const path = found.stdout.trim();
    if (path) return { agent: "claude", cwd: prefCwd || cwd, pid, file: path, key: path, created, how };
    const fallback = `${claudeProjectDir(prefCwd || cwd || "", m.home)}/${id}.jsonl`;
    return { agent: "claude", cwd: prefCwd || cwd, pid, file: fallback, key: fallback, created, how, mayBeEmpty: true };
  };
  if (pid) {
    const s = await m.sh('cat "$1" 2>/dev/null', [`${claudeHome}/sessions/${pid}.json`]);
    if (s.code === 0 && s.stdout.trim()) {
      try {
        const meta = parseJson(s.stdout);
        if (meta.sessionId) return findById(meta.sessionId, meta.cwd, "claude pid session", Number(meta.startedAt));
      } catch { /* fall through */ }
    }
  }
  const flag = extractFlag(argv, ["--resume", "--session-id"]);
  if (flag) return findById(flag, cwd, "argv --resume");
  if (!cwd) throw new Error("No Claude Code session found (missing cwd).");
  const start = await m.procStart(pid);
  for (const c of cwdVariants(cwd)) {
    const dir = claudeProjectDir(c, m.home);
    const st = await m.sh('stat -f "%B %m %N" "$1"/*.jsonl 2>/dev/null', [dir]);
    const items = st.stdout.split("\n").filter(Boolean).map((line) => {
      const m = /^(\d+) (\d+) (.+)$/.exec(line);
      return m ? { created: Number(m[1]) * 1000, updated: Number(m[2]) * 1000, file: m[3] } : null;
    }).filter(Boolean);
    const chosen = pickByTime(items, start);
    if (chosen) return { agent: "claude", cwd: c, pid, file: chosen.pick.file, key: chosen.pick.file, how: chosen.how };
  }
  throw new Error(`No Claude Code session found for ${cwd}.`);
}

async function resolveCodex(argv, cwd, pid, m = machineHost(null, home())) {
  const codexHome = `${m.home}/.codex`;
  const db = `${codexHome}/state_5.sqlite`;
  const byId = async (id, how) => {
    const q = await m.sqlite(db, `SELECT rollout_path FROM threads WHERE id = ${sqlQuote(id)} LIMIT 1;`);
    const p = q.code === 0 ? q.stdout.trim() : "";
    if (p) return { agent: "codex", cwd, pid, file: p, key: p, how };
    const found = await m.sh('find "$1" -name "*$2.jsonl" -print -quit 2>/dev/null', [`${codexHome}/sessions`, id]);
    const fp = found.stdout.trim();
    if (fp) return { agent: "codex", cwd, pid, file: fp, key: fp, how };
    return null;
  };
  const open = await m.lsof(pid);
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
    const start = await m.procStart(pid);
    const inList = cwdVariants(cwd).map(sqlQuote).join(", ");
    const q = await m.sqlite(db, `SELECT rollout_path || char(9) || COALESCE(created_at_ms, created_at * 1000) || char(9) || COALESCE(updated_at_ms, updated_at * 1000) FROM threads WHERE cwd IN (${inList}) AND archived = 0 ORDER BY updated_at DESC LIMIT 20;`);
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

async function resolveCursor(argv, cwd, pid, m = machineHost(null, home())) {
  const open = await m.lsof(pid);
  for (const p of open) {
    if (/\/\.cursor\/projects\/.*\/agent-transcripts\/.*\.jsonl$/.test(p)) {
      return { agent: "cursor", cwd, pid, file: p, key: p, how: "open transcript" };
    }
  }
  const flag = extractFlag(argv, ["--resume"]);
  if (flag) {
    for (const c of cwdVariants(cwd)) {
      const base = `${cursorProjectDir(c, m.home)}/agent-transcripts`;
      for (const name of [flag, `agent-${flag}`]) {
        const cand = `${base}/${name}/${name}.jsonl`;
        const chk = await m.sh('[ -f "$1" ]', [cand]);
        if (chk.code === 0) return { agent: "cursor", cwd: c, pid, file: cand, key: cand, how: "argv --resume" };
      }
    }
    const found = await m.sh('find "$1" -path "*/agent-transcripts/*" \\( -name "$2.jsonl" -o -name "agent-$2.jsonl" \\) -print -quit 2>/dev/null', [`${m.home}/.cursor/projects`, flag]);
    if (found.stdout.trim()) return { agent: "cursor", cwd, pid, file: found.stdout.trim(), key: found.stdout.trim(), how: "argv --resume" };
  }
  if (!cwd) throw new Error("No Cursor session found (missing cwd).");
  const start = await m.procStart(pid);
  for (const c of cwdVariants(cwd)) {
    const dir = `${cursorProjectDir(c, m.home)}/agent-transcripts`;
    const st = await m.sh('stat -f "%B %m %N" "$1"/*/*.jsonl "$1"/*.jsonl 2>/dev/null', [dir]);
    const items = st.stdout.split("\n").filter(Boolean).map((line) => {
      const m = /^(\d+) (\d+) (.+)$/.exec(line);
      return m ? { created: Number(m[1]) * 1000, updated: Number(m[2]) * 1000, file: m[3] } : null;
    }).filter(Boolean);
    const chosen = pickByTime(items, start);
    if (chosen) return { agent: "cursor", cwd: c, pid, file: chosen.pick.file, key: chosen.pick.file, how: chosen.how };
  }
  throw new Error(`No Cursor transcript found for ${cwd}.`);
}

async function resolveOpencode(argv, cwd, pid, m = machineHost(null, home())) {
  const db = `${m.home}/.local/share/opencode/opencode.db`;
  const flag = extractFlag(argv, ["-s", "--session"]);
  if (flag) {
    const q = await m.sqlite(db, `SELECT time_created FROM session_v2 WHERE id = ${sqlQuote(flag)} LIMIT 1;`);
    const created = q.code === 0 && q.stdout.trim() ? Number(q.stdout.trim()) : NaN;
    return { agent: "opencode", cwd, pid, db, sessionId: flag, created, key: `opencode:${flag}`, how: "argv --session" };
  }
  if (!cwd) throw new Error("No OpenCode session found (missing cwd).");
  const start = await m.procStart(pid);
  const inList = cwdVariants(cwd).map(sqlQuote).join(", ");
  const q = await m.sqlite(db, `SELECT id || char(9) || time_created || char(9) || time_updated FROM session_v2 WHERE directory IN (${inList}) AND (parent_id IS NULL OR parent_id = '') ORDER BY time_updated DESC LIMIT 20;`);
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
async function terminalInfo(terminal) {
  const r = await hc(["get", terminal, "--json"]); // the full address: hc routes jetson-nano/t101 to its machine
  if (r.code !== 0) throw new Error("hc get failed: " + r.stderr.trim());
  return parseJson(r.stdout);
}

// What decides which session a terminal holds. While none of it changes, a session resolved earlier still holds.
const resolveKey = (info) => JSON.stringify([
  info.foreground?.pid ?? null, info.labels?.["pi.session.file"] ?? null, info.labels?.["pi.session"] ?? null,
  info.argv ?? [], info.foreground?.argv ?? [], info.status?.app ?? null,
]);

async function resolveSession(terminal, agentEntry = null, info = null) {
  const { machine } = splitAddress(terminal);
  info ??= await terminalInfo(terminal);
  const agent = detectAgent(info, agentEntry);
  const argv = [...(info.argv ?? []), ...(info.foreground?.argv ?? [])];
  const pid = info.foreground?.pid, cwd = info.foreground?.cwd || info.cwd;
  const finish = async (p) => ({ ...(await p), on: machine, home: m.home, title: sessionTitle(agentEntry, info, AGENTS[agent]?.label ?? "") });
  const supported = ["agy", "claude", "codex", "cursor", "opencode", "pi"].includes(agent);
  const m = supported ? machineHost(machine, await machineHome(machine)) : null;
  if (agent === "agy") return finish(resolveAgy(argv, cwd, pid, m));
  if (agent === "claude") return finish(resolveClaude(argv, cwd, pid, m));
  if (agent === "codex") return finish(resolveCodex(argv, cwd, pid, m));
  if (agent === "cursor") return finish(resolveCursor(argv, cwd, pid, m));
  if (agent === "opencode") return finish(resolveOpencode(argv, cwd, pid, m));
  if (agent === "pi") return finish(resolvePi(info, argv, cwd, pid, m));
  throw new Error(`Unsupported agent in ${terminal} (${info.status?.app || info.foreground?.name || "unknown"}).`);
}

// ---- session I/O ----
// Every read is one round trip, which matters most on a linked Mac (~0.3 s each, and ~0.5 MB/s). Reads go through
// SPAN_PERL on the session's own Mac: it cuts only at line ends, so a record is never split between two reads (or a
// UTF-8 character between two decodes), reports the exact byte span it covers, and drops the records Mentions never
// uses (SLIM_SKIP_PERL: tool output, Pi bookkeeping). A first read sends only the newest FIRST_KEEP bytes of what
// it keeps, so the list paints quickly however large the tool output is; the rest of the TAIL window follows.
const FIRST_KEEP = 131072;
// perl -e SPAN_PERL file from to align keep: the complete lines of bytes [from, to) (after the first line end when
// `align` and from > 0) that SLIM_SKIP_PERL keeps; with `keep` > 0 only the newest of them, up to `keep` bytes
// (at least one line). Prints "start<TAB>end\n" (the byte span the lines sent stand for), then the lines.
const SPAN_PERL = [
  'my ($f, $from, $to, $align, $keep) = @ARGV;',
  'open(my $h, "<:raw", $f) or exit 3;',
  'my $buf = ""; if ($to > $from) { seek($h, $from, 0); read($h, $buf, $to - $from); }',
  'my $s = $from;',
  'if ($align && $from > 0) { my $i = index($buf, "\\n"); if ($i < 0) { $s += length($buf); $buf = ""; } else { $s += $i + 1; $buf = substr($buf, $i + 1); } }',
  'my $j = rindex($buf, "\\n"); $buf = $j < 0 ? "" : substr($buf, 0, $j + 1);',
  'my @k; my $pos = $s;',
  `for (split /(?<=\\n)/, $buf) { my $p = $pos; $pos += length($_); push @k, [$p, $_] unless (${SLIM_SKIP_PERL}); }`,
  'my $i = 0;',
  'if ($keep > 0 && @k) { my $n = 0; $i = scalar(@k); while ($i > 0 && $n + length($k[$i - 1][1]) <= $keep) { $i--; $n += length($k[$i][1]); } $i = $#k if $i > $#k; }',
  'print(($i > 0 ? $k[$i][0] : $s), "\\t", $s + length($buf), "\\n");',
  'print $k[$_][1] for $i .. $#k;',
].join("\n");
// $1 file, $2 window bytes, $3 folder for the branch, $4 keep: "size mtime<TAB>branch", the first line, the span.
const READ_FULL = [
  '[ -f "$1" ] || exit 3',
  "st=$(stat -f '%z %m' \"$1\") || exit 4",
  's=${st% *}; n=$2; [ "$s" -lt "$n" ] && n=$s',
  'b=""; [ -n "$3" ] && b=$(git -C "$3" rev-parse --abbrev-ref HEAD 2>/dev/null)',
  "printf '%s\\t%s\\n' \"$st\" \"$b\"",
  "head -n1 \"$1\" | head -c 65536 | tr -d '\\n'; printf '\\n'",
  'perl -e "$SPAN_PERL" "$1" "$((s - n))" "$s" 1 "$4"',
].join("\n");
// A poll, $2 the offset read up to, $3 the most it may bring: "size mtime", then the span appended since, if any.
const READ_MORE = [
  "st=$(stat -f '%z %m' \"$1\" 2>/dev/null) || exit 3",
  's=${st% *}',
  "printf '%s\\n' \"$st\"",
  '[ "$s" -gt "$2" ] && [ "$((s - $2))" -le "$3" ] && perl -e "$SPAN_PERL" "$1" "$2" "$s" 0 0',
  "exit 0",
].join("\n");
// The older part of the window: complete lines of bytes [$2, $3).
const READ_RANGE = 'perl -e "$SPAN_PERL" "$1" "$2" "$3" 1 0';
const CHECK_FILES = 'for p; do [ -f "$p" ] && printf "%s\\0" "$p"; done; exit 0';
// A path found in text that was not a file is asked about again after this long (the agent may create it).
const RECHECK_MISSING_MS = 30000;
// How often a poll of the shown terminal also asks which session the terminal holds (a /new, /resume, a restart).
const REVALIDATE_MS = 10000;
const spanSh = (script, args, on) => sh(`SPAN_PERL='${SPAN_PERL}'\n${script}`, args, on);
// A large read from a linked Mac travels gzipped (the link moves ~0.5 MB/s; session text packs ~2.5x) and is
// unpacked here. The script's exit code survives the packing.
const PACKED = (script) => `o=$(mktemp) || exit 5\n(\n${script}\n) > "$o"; rc=$?\ngzip -1 < "$o" | base64; rm -f "$o"; exit $rc`;
const UNPACK = 'base64 -d -i "$1" | gunzip; s=$?; rm -f "$1"; exit $s';
async function bulkSh(script, args, on) {
  if (!on) return spanSh(script, args, null);
  const r = await spanSh(PACKED(script), args, on);
  if (!r.stdout) return r;
  const dir = `${appHome()}/cache`, tmp = `${dir}/mentions-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.b64`;
  await writeTextFile(tmp, r.stdout, null).catch(async () => { await sh('mkdir -p "$1"', [dir]); return writeTextFile(tmp, r.stdout, null); });
  const u = await sh(UNPACK, [tmp]);
  if (u.code !== 0) throw new Error(u.stderr.trim() || `Cannot unpack the session read from ${on}.`);
  return { code: r.code, stdout: u.stdout, stderr: r.stderr };
}
// "start<TAB>end\n<lines>" from SPAN_PERL, read from `at` in `out`.
function span(out, at = 0) {
  const nl = out.indexOf("\n", at);
  if (nl < 0) return null;
  const [start, end] = out.slice(at, nl).split("\t").map(Number);
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end, text: out.slice(nl + 1) } : null;
}

const emptyData = (s) => ({ roots: {}, turns: [], entries: [], home: s.home ?? home(), cwd: s.cwd, now: Date.now() });

// Each terminal's session, kept between polls: where it is, how far it was read, its parser, which text paths
// exist, and the last result. A poll reads and parses only what the agent appended; going back to a terminal
// shows its last result at once and then catches up. A result with `partial` has more to do (older turns, paths
// still to check); fetching again finishes it.
class SessionReader {
  constructor() { this.entries = new Map(); }

  forget(terminal) { this.entries.delete(terminal); }
  cached(terminal) { return this.entries.get(terminal)?.last ?? null; }
  // Read another file as this terminal's session from now on (the benchmark appends to a copy).
  retarget(terminal, file) {
    const e = this.entries.get(terminal);
    if (e) this.entries.set(terminal, this.entry({ ...e.session, file, key: file }, e.sig));
  }

  entry(session, sig) {
    return { session, sig, checkedAt: Date.now(), parser: null, empty: false, offset: 0, start: NaN, branch: null, seen: new Map(), last: null, older: null, text: "" };
  }

  // { unchanged: true } when `shownKey` is this terminal's session and nothing new arrived, else
  // { session, data, time, partial }. `returning`: the view comes back to this terminal, so ask which session it holds.
  async fetch(terminal, agentEntry = null, { shownKey = null, returning = false } = {}) {
    let e = this.entries.get(terminal), info = null, fresh = null;
    if (e) {
      const recheck = returning || e.session.key !== shownKey || Date.now() - e.checkedAt > REVALIDATE_MS;
      const polling = Boolean(e.session.file && e.parser);
      const older = polling ? e.older : null;
      const [i, more, olderText] = await Promise.all([
        recheck ? terminalInfo(terminal) : null,
        polling ? this.readMore(e) : null,
        // A failed read of the older part is handled like a file that changed under us: read the window again.
        older ? this.readRange(e, older).catch(() => undefined) : null,
      ]);
      info = i;
      // Same terminal facts can still hold a new session (Claude /clear, Codex /new, OpenCode, a Pi whose file
      // appeared late): resolve again and compare. A failed resolve keeps what is shown.
      if (info && resolveKey(info) === e.sig) fresh = await resolveSession(terminal, agentEntry, info).catch(() => null);
      if (info && (resolveKey(info) !== e.sig || (fresh && fresh.key !== e.session.key))) {
        this.entries.delete(terminal);
        e = null;
      } else {
        let changed = !e.last || e.session.key !== shownKey || Boolean(e.last.partial);
        if (info) {
          e.checkedAt = Date.now();
          const title = fresh?.title ?? sessionTitle(agentEntry, info, AGENTS[e.session.agent]?.label ?? "");
          if (title !== e.session.title) { e.session = { ...e.session, title }; changed = true; }
        }
        if (!e.session.file) { await this.readDb(e); changed = true; }
        else if (!polling || more.reset || olderText === undefined) { await this.readFull(e); changed = true; }
        else {
          if (older) { this.prepend(e, olderText); changed = true; }
          e.offset = more.end;
          if (more.text) { this.feed(e, more.text); changed = true; }
        }
        if (!changed) return { unchanged: true };
        return this.result(e, true);
      }
    }
    if (!info) [info] = await Promise.all([terminalInfo(terminal), machineHome(splitAddress(terminal).machine).catch(() => null)]);
    const session = fresh ?? await resolveSession(terminal, agentEntry, info);
    e = this.entry(session, resolveKey(info));
    this.entries.set(terminal, e);
    if (session.file) await this.readFull(e, FIRST_KEEP);
    else await this.readDb(e);
    return this.result(e, false);
  }

  // The TAIL window; with `keep`, only its newest kept lines now and the rest on the next fetch.
  async readFull(e, keep = 0) {
    const s = e.session;
    const r = await bulkSh(READ_FULL, [s.file, String(TAIL), s.cwd ?? "", String(keep)], s.on ?? null);
    if (r.code === 3) {
      if (s.mayBeEmpty) { e.parser = null; e.empty = true; return; }
      throw new Error(`Session file not found: ${s.file}`);
    }
    const a = r.stdout.indexOf("\n"), b = a < 0 ? -1 : r.stdout.indexOf("\n", a + 1);
    const sp = b < 0 ? null : span(r.stdout, b + 1);
    if (r.code !== 0 || !sp) throw new Error(r.stderr.trim() || `Cannot read ${AGENTS[s.agent]?.label ?? "agent"} session.`);
    const [stat, branch] = r.stdout.slice(0, a).split("\t");
    const size = Number(stat.split(" ")[0]) || 0, from = Math.max(0, size - TAIL);
    e.empty = false;
    e.offset = sp.end;
    e.branch = s.cwd ? (branch || null) : null;
    e.start = sessionStartOf(r.stdout.slice(a + 1, b), baseName(s.file));
    // Older bytes inside the TAIL window that this read left for later.
    e.older = keep > 0 && sp.start > from ? { from, to: sp.start } : null;
    e.text = e.older ? sp.text : "";
    e.parser = createParser({ cwd: s.cwd, home: s.home ?? home(), now: Date.now(), branch: e.branch });
    e.parser.feed(sp.text);
  }

  // The complete lines of bytes `from` up to `to` of the file, the older part of the window.
  async readRange(e, { from, to }) {
    const s = e.session;
    const r = await bulkSh(READ_RANGE, [s.file, String(from), String(to)], s.on ?? null);
    const sp = span(r.stdout);
    if (r.code !== 0 || !sp) throw new Error(r.stderr.trim() || `Cannot read ${AGENTS[s.agent]?.label ?? "agent"} session.`);
    return sp.text;
  }

  // The older part of the window goes in front of everything read since: the parser starts over on the whole text.
  prepend(e, older) {
    const s = e.session;
    e.parser = createParser({ cwd: s.cwd, home: s.home ?? home(), now: Date.now(), branch: e.branch });
    e.parser.feed(older + e.text);
    e.older = null;
    e.text = "";
  }

  // { end, text } of the complete lines appended since the last read (text "" for none), or { reset } when the
  // file shrank, vanished or jumped. Nothing is committed here: fetch() moves the offset once every read succeeded.
  async readMore(e) {
    const r = await spanSh(READ_MORE, [e.session.file, String(e.offset), String(TAIL)], e.session.on ?? null);
    const nl = r.stdout.indexOf("\n");
    if (r.code !== 0 || nl < 0) return { reset: true };
    const size = Number(r.stdout.slice(0, nl).split(" ")[0]);
    if (!Number.isFinite(size) || size < e.offset || size - e.offset > TAIL) return { reset: true };
    const sp = size > e.offset ? span(r.stdout, nl + 1) : null;
    if (size > e.offset && (!sp || sp.start !== e.offset)) return { reset: true };
    return sp ? { end: sp.end, text: sp.text } : { end: e.offset, text: "" };
  }

  // New complete lines go to the parser. While older bytes are still to come, the text is kept so the parser can
  // start over with them in front.
  feed(e, text) {
    if (e.older) e.text += text;
    e.parser.feed(text);
  }

  async readDb(e) {
    const s = e.session, sid = sqlQuote(s.sessionId);
    const sql = `SELECT line FROM (
      SELECT seq AS s, 0 AS o, json_object('oc_type', type, 'ts', time_created, 'data', json(data)) AS line
      FROM session_message WHERE session_id = ${sid} AND type IN ('user', 'assistant')
      UNION ALL
      SELECT m.seq AS s, p.ordinal + 1 AS o, json_object('oc_type', 'part', 'ts', p.time_created, 'data', json(p.data)) AS line
      FROM session_part p JOIN session_message m ON m.id = p.message_id
      WHERE p.session_id = ${sid} AND p.type IN ('tool', 'text')
    ) ORDER BY s ASC, o ASC;`;
    const on = s.on ?? null;
    const [q, b] = await Promise.all([
      sqliteQuery(s.db, sql, on),
      s.cwd ? exec("git", ["-C", s.cwd, "rev-parse", "--abbrev-ref", "HEAD"], ...(on ? [{ on }] : [])) : null,
    ]);
    if (q.code !== 0) throw new Error(q.stderr.trim() || "Cannot read OpenCode session.");
    const raw = q.stdout;
    e.start = Number.isFinite(s.created) ? s.created : sessionStartOf(raw.slice(0, raw.indexOf("\n")));
    e.parser = createParser({ cwd: s.cwd, home: s.home ?? home(), now: Date.now(), branch: b?.code === 0 ? b.stdout.trim() : null }).feed(raw);
  }

  // The data to show. With `check` false, paths found in text that were never checked stay hidden (they are asked
  // about on the next fetch), so the first paint costs no extra round trip.
  async result(e, check) {
    const s = e.session;
    if (e.empty || !e.parser) return (e.last = { session: s, data: emptyData(s), time: "—", partial: false });
    const data = e.parser.snapshot({ now: Date.now() });
    let start = e.start;
    if (!Number.isFinite(start) && Number.isFinite(s.created)) start = s.created;
    if (!Number.isFinite(start) && data.turns.length) start = data.turns[0].ts;
    const soft = softPaths(data), hard = hardPaths(data);
    const exists = check ? await this.existing(e, [...soft, ...hard]) : new Set([...soft, ...hard].filter((p) => e.seen.get(p)?.ok));
    const unchecked = !check && [...soft, ...hard].some((p) => !e.seen.has(p));
    // A tool's file folds away only once a check said it is gone; one not yet asked about stays where it is.
    const missing = new Set(hard.filter((p) => e.seen.has(p) && !exists.has(p)));
    return (e.last = { session: s, data: markGone(keepExisting(data, exists), missing), time: Number.isFinite(start) ? clock(start) : "—", partial: Boolean(e.older) || unchecked });
  }

  // Which of `paths` are files. Each is asked once (a missing one again after RECHECK_MISSING_MS), all new ones in
  // a single round trip.
  async existing(e, paths) {
    const now = Date.now();
    const todo = paths.filter((p) => { const k = e.seen.get(p); return !k || (!k.ok && now - k.at > RECHECK_MISSING_MS); });
    const chunks = [];
    for (let i = 0; i < todo.length; i += 400) chunks.push(todo.slice(i, i + 400));
    const found = new Set();
    for (const r of await Promise.all(chunks.map((c) => sh(CHECK_FILES, c, e.session.on ?? null)))) {
      for (const p of r.stdout.split("\0")) if (p) found.add(p);
    }
    for (const p of todo) e.seen.set(p, { ok: found.has(p), at: now });
    return new Set(paths.filter((p) => e.seen.get(p)?.ok));
  }
}

// A session read once, start to finish (checks and tools).
async function load(s) {
  const r = new SessionReader(), e = r.entry(s, "");
  if (s.file) await r.readFull(e);
  else await r.readDb(e);
  const { data, time } = await r.result(e, true);
  return { data, time };
}

// $1 ~/.projects, $2 a file inside each project, then the projects to read (none: all). "\x1e<slug>\x1f<file>" for each one there is.
const READ_PROJECTS = `# READ_PROJECTS
cd "$1" 2>/dev/null || exit 0; f=$2; shift 2; [ $# -gt 0 ] || set -- *
for s; do [ -f "$s/$f" ] && [ -r "$s/$f" ] && { printf '\\036%s\\037' "$s"; cat "$s/$f"; }; done; exit 0`;
// "ok", then for each path its "mtime-size", the time in ms ("" when it is not on disk), NUL-ended. A bundle is a folder: its index.html's.
const DISK_STAMPS = `# DISK_STAMPS
perl -MTime::HiRes=stat -e 'print "ok\\0"; for (@ARGV) { my @s = stat(-d $_ ? "$_/index.html" : $_); print((@s ? int($s[9] * 1000) . "-$s[7]" : -e $_ ? "0-0" : ""), "\\0") }' -- "$@"`;
// One project's file, then those of the other projects that may hold a Press edition about every project (artifact-index.js).
const READ_PROJECT_AND_PRESS = `# READ_PROJECTS and Press
cd "$1" 2>/dev/null || exit 0; f=$2; own=$3
show() { [ -f "$1/$f" ] && [ -r "$1/$f" ] && { printf '\\036%s\\037' "$1"; cat "$1/$f"; }; }
show "$own"; grep -lE '"(front-page|weekly)"' */"$f" 2>/dev/null | while IFS= read -r p; do s=\${p%%/*}; [ "$s" = "$own" ] || show "$s"; done; exit 0`;
const CATALOG_MS = 60000, ON_DISK_MS = 30000;
const NEXUS_WAIT = 20000;
// The Project list draws this many rows at first, and as many more each time it is scrolled near its end.
const PROJECT_PAGE = 60;
// The same for its cards, which cost more to draw and each need a picture. Whole rows at 2, 3 or 4 across.
const PROJECT_CARD_PAGE = 24;
// How long Remove waits for its second press.
const ARM_MS = 4000;
// The Calendar's month never grows past this: a day stays about as wide as in a 420 px panel, however wide this one is.
const CAL_MAX_W = 440;
// From this width List and Calendar keep a rail this wide, divider included, and preview the selected artifact beside it.
const SPLIT_W = 900, RAIL_W = 392;
// A line of the Calendar's list. Fixed, so a bundle opens to exactly the height its lines take.
const CAL_ROW_H = 46;
// The Calendar moves only to answer a click, never a key: keys repeat too fast for it. A bigger bundle than this just opens.
const CAL_MOTION = { duration: 140, easing: "ease-out" }, CAL_REVEAL_MAX = 12;

const MOD = "mods/mentions";
const KIND_COLOR = { M: "ansi3", R: "ansi4", S: "ansi5", T: "dim" };
const NO_ARTIFACTS = [];
const EMPTY = { roots: {}, turns: [], entries: [], now: 0 };
const CACHE = "cache/mentions";
// A remote file's local copy (for Quick Look, sips, the image view and Open in app) reads at most this much.
const REMOTE_COPY_MAX = 8 * 1024 * 1024;
const freshUI = () => ({ view: "artifacts", q: "", category: "all", opened: {}, sel: null, selFile: null });
const monoFont = () => settings()?.font_family ?? "JetBrains Mono";
const mono = (el) => el.font_family(monoFont());
const label = (s) => div().min_w(0).truncate().child(s);
// An empty place in a row of cards, with a card's padding and border: without them the row's cards come out wider.
const cardGap = () => div().flex_1().min_w(0).p(6).border_1().border_color("#00000000");
const shortCard = (id) => (id.length > 12 ? `crd…${id.slice(-6)}` : id);

// A calm empty or problem state: the shared blank, with the technical detail (a shortened path) in small dim mono on one
// line under it. Never red, never a full-width paragraph.
function emptyState(t, info, action = null) {
  return blank(t, "m-blank", { icon: `${MOD}/icons/${info?.icon || "file"}.svg`, title: info?.title ?? "", hint: info?.help, inline: true }).w_full().min_w(0)
    .when(Boolean(info?.detail), (el) => el.child(mono(div().max_w(320).min_w(0).px(6).py(2).rounded(RADIUS.sm).bg(alpha(t.foreground, "06"))
      .text_size(TEXT.micro).line_height("14px").whitespace_nowrap().truncate().text_color(alpha(t.foreground, "73")).child(info.detail))))
    .when(Boolean(action), (el) => el.child(action));
}
const programIcon = (p, size, color) => {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
};
const THUMB_BOX_H = 112;
// Card-face line metrics: text size and a fixed line height, in px.
const DOC_LINE = { h1: { size: TEXT.label, lh: 15 }, h2: { size: TEXT.micro, lh: 13 }, li: { size: TEXT.micro, lh: 12 }, p: { size: TEXT.micro, lh: 12 } };
// The Artifacts grid builds this many rows of cards at first, and grows by as many when scrolled near its end.
const ART_PAGE_ROWS = 12;
// Card pictures shared by every view and kept across restarts, named by what they show (see lookupThumbs).
const THUMBS = "cache/mentions/thumbs";
const SHOT_POLL_MS = 60; // how often a running batch is asked which pictures are ready
// $1 the cache folder, then kind path pairs. One line per pair: "hit|miss<TAB>name", or "miss<TAB>" when it is gone.
const THUMB_LOOKUP = `# THUMB_LOOKUP
PATH=$PATH:/sbin # md5's home, which a short PATH leaves out
d=$1; shift; mkdir -p "$d" || exit 1
while [ $# -ge 2 ]; do
  k=$1; p=$2; shift 2
  m=$(stat -f '%m-%z' "$p" 2>/dev/null) || { printf 'miss\\t\\n'; continue; }
  n=$(printf '%s|%s|%s' "$k" "$p" "$m" | md5 -q)
  [ -n "$n" ] || { printf 'miss\\t\\n'; continue; } # unnamed, every picture would share one file
  n=$n.png
  if [ -s "$d/$n" ]; then touch "$d/$n"; printf 'hit\\t%s\\n' "$n"; else printf 'miss\\t%s\\n' "$n"; fi
done`;
// A link's picture is kept until the day ends, so reopening the panel doesn't visit every link again. The day is in the
// name, so a new picture never takes the path of one already drawn. $1 the cache folder, then URLs. One line per URL:
// "hit|miss<TAB>name". A page on this Mac changes as you work on it, so it is never kept.
const LINK_LOOKUP = `# LINK_LOOKUP
PATH=$PATH:/sbin
d=$1; shift; mkdir -p "$d" || exit 1
day=$(date +%F)
for u in "$@"; do
  case $u in http://localhost*|https://localhost*|http://127.*|https://127.*|http://\\[::1\\]*|https://\\[::1\\]*) printf 'miss\\t\\n'; continue;; esac
  n=$(printf '%s|%s' "$day" "$u" | md5 -q)
  [ -n "$n" ] || { printf 'miss\\t\\n'; continue; }
  n=link-$n.png
  if [ -s "$d/$n" ]; then printf 'hit\\t%s\\n' "$n"; else printf 'miss\\t%s\\n' "$n"; fi
done`;
// Size path pairs: each readable file's first bytes after a \\036<index>\\037 mark.
const READ_HEADS = `# EXCERPTS
i=0; while [ $# -ge 2 ]; do [ -r "$2" ] && [ -f "$2" ] && { printf '\\036%s\\037' "$i"; head -c "$1" "$2" 2>/dev/null; }; i=$((i+1)); shift 2; done; true`;
const TEXT_CARD_RE = /\.(md|markdown|mdx|txt|log|csv|tsv|xml|toml|env|json|jsonc|jsonl|ya?ml|[cm]?[jt]sx?|css|scss|py|rs|go|sh|bash|zsh|sql|rb|java|kts?|swift|c|h|cpp|cc|hpp|lua|php|gql|graphql|html?|rst|adoc|org|diff|patch)$/i;

function makeReadonlyEditor(name, text, t) {
  const lang = editorLanguage(name);
  return EditorState.new({
    language: lang || undefined,
    value: text,
    readonly: true,
    soft_wrap: true,
    font_family: monoFont(),
    font_size: 12,
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
  });
}

function readProblemMessage(error) {
  const e = String(error ?? "");
  if (e.includes("exceeds 1 MiB")) return "This file is larger than 1 MB, too large to preview inline.";
  if (e.includes("UTF-8")) return "This is a binary file, so there's no text to preview inline.";
  return "Couldn't read this file for preview.";
}

// ---- embedded browser helpers ----
const BROWSER_ZOOM_STEPS = [1, 0.75, 0.6, 0.5];
const themeScheme = (t) => {
  const m = /^#([0-9a-f]{6})/i.exec(t?.background ?? "");
  if (!m) return "dark";
  const r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 140 ? "dark" : "light";
};
const BROWSER_STACK = 2; // double-buffered frame stack: half the GPU overdraw, zero blank-frame flashes
const BROWSER_PROMOTE_MS = 18;
const BROWSER_KEYS = {
  enter: ["Enter", "Enter", 13], backspace: ["Backspace", "Backspace", 8], tab: ["Tab", "Tab", 9],
  delete: ["Delete", "Delete", 46], left: ["ArrowLeft", "ArrowLeft", 37], up: ["ArrowUp", "ArrowUp", 38],
  right: ["ArrowRight", "ArrowRight", 39], down: ["ArrowDown", "ArrowDown", 40], home: ["Home", "Home", 36],
  end: ["End", "End", 35], pageup: ["PageUp", "PageUp", 33], pagedown: ["PageDown", "PageDown", 34],
  space: [" ", "Space", 32], f5: ["F5", "F5", 116],
};
const BROWSER_CLAIMED = ["tab", "shift-tab", "up", "down", "left", "right", "shift-up", "shift-down", "shift-left", "shift-right", "home", "end", "pageup", "pagedown", "enter", "alt-left", "alt-right"];
const BROWSER_EDIT = { a: "selectAll", c: "copy", x: "cut", z: "undo", y: "redo" };
const BROWSER_CTX = "MentionsBrowser";
const utf8 = (bytes) => {
  try { return new TextDecoder().decode(bytes); } catch {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(s)); } catch { return s; }
  }
};
const fileUrl = (p) => "file://" + encodeURI(String(p || "")).replace(/#/g, "%23").replace(/\?/g, "%3F");
const browserMods = (m) => (m?.alt ? 1 : 0) | (m?.control ? 2 : 0) | (m?.platform ? 4 : 0) | (m?.shift ? 8 : 0);

// T3 Kbd pill: soft foreground wash, no heavy border.
const keycap = (s, t) => div().min_w(BADGE.sm.h).h(BADGE.sm.h).px(BADGE.sm.px).flex().flex_none().items_center().justify_center().rounded(RADIUS.sm)
  .bg(alpha(t.foreground, "12")).text_size(TEXT.micro).font_medium().text_color(alpha(t.foreground, "bf")).child(s);

// How a file was mentioned, as a tag: its letter, or an external-link icon for a URL.
const kindBadge = (t, kind, letter, isUrl = false) => isUrl
  ? h_flex().size(BADGE.sm.h).flex_none().items_center().justify_center().rounded(RADIUS.sm).bg(alpha(t.ansi4, "20"))
    .child(svg(`${MOD}/icons/external-link.svg`).size(BADGE.sm.icon).flex_none().text_color(t.ansi4))
  : badge(t, undefined, letter, { color: kind === "T" ? undefined : t[KIND_COLOR[kind]], mono: true, strong: true });

// The shared button with its key after the words: solid primary or outlined, never accent fill.
const actionButton = (t, { id, text, icon, key, primary = false, onClick }) =>
  button(t, `m-btn-${id}`, { variant: primary ? "primary" : "outline", text, icon: icon ? `${MOD}/icons/${icon}.svg` : undefined, surface: "card" })
    .cursor_pointer().on_click(onClick)
    .when(Boolean(key), (el) => el.child(mono(div().text_size(TEXT.micro).text_color(primary ? alpha(t.solid_foreground, "bf") : t.dim).child(key))));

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
    this.panelWidth = 420;
    this.cached = new Map();
    this.excerpts = new Map();
    this.htmlTitles = new Map();
    this.qlThumbs = new Map();
    this.pdfPages = new Map();
    this.externalDomains = DEFAULT_EXTERNAL_DOMAINS.slice();
    this.remoteCopies = new Map();
    this.hoverCard = null;
    this.previewItem = null;
    this.previewState = null;
    this.previewSeq = 0;
    this.bSock = null;
    this.bOut = null;
    this.bConnecting = null;
    this.bFrames = [];
    this.bIncoming = null;
    this.bLoading = false;
    this.bStatus = "";
    this.bError = "";
    this.bNav = { url: "", title: "", canBack: false, canForward: false };
    this.bCursor = "default";
    this.bButtons = 0;
    this.bLastPos = null;
    this.bLastCursorAt = 0;
    this.bDialog = null;
    this.bCssSize = { w: 460, h: 600 };
    this.bRawSize = { width: 460, height: 600 };
    this.bZoom = 1;
    this.bPendingMove = null;
    this.bPendingWheel = null;
    this.bFlushScheduled = false;
    this.bPausedForHide = false;
    this.reader = new SessionReader();
    this.lastRefreshAt = 0;
    this.cacheId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    this.cacheSerial = 0;
    this.listFocus = cx.focus_handle();
    this.browserFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.artScroll = ScrollHandle.new();
    this.artRows = ART_PAGE_ROWS;
    // The two scopes. Project outlives sessions: its filters, selection and open preview stay when the terminal changes.
    this.scope = "project";
    this.pui = freshProjectUI();
    this.at = { slug: null };
    this.catalog = [];
    this.catalogAt = 0;
    this.index = { slug: null, loaded: false, raw: null, artifacts: [], problems: [] };
    // What the saved files hold, by path (artifact-search.js); filled only while there is a search. `insideRev` counts the changes.
    this.inside = new Map();
    this.insideRev = 0;
    this.insideDone = null;
    this.saved = new Set();
    this.busy = new Set();
    this.armed = null;
    this.projectLayout = PROJECT_LAYOUTS[0].key;
    this.cal = freshCalendar();
    this.calFade = { gen: 0, dim: false };
    this.calReveal = null;
    this.projectRows = this.projectPage();
    this.projectScroll = ScrollHandle.new();
    this.projectInput = InputState.new({ placeholder: "Search saved artifacts…" });
    this.filterInput = InputState.new({ placeholder: "Filter files and links…" });
    this.dialogInput = InputState.new({ placeholder: "" });
    this.dialogInput.on("submit", () => this.answerBrowserDialog(true));
    // The "Open in browser" settings dialog: null, or { list, hint, error, saving } while it is open.
    this.settingsDlg = null;
    this.domainInput = InputState.new({ placeholder: "github.com or a pasted link" });
    this.domainInput.on("submit", (_e, cx) => this.addSettingsDomain(cx));
    this.browser = new FileBrowser({
      mod: MOD,
      id: "m-fb",
      flatten: false,
      placeholder: "Filter files and links…",
      actions: this.fileBrowserActions(),
      adapter: this.fileBrowserAdapter(),
    }, cx);
    if (checking()) return;
    // Bound the shared caches: card pictures nobody looked up for 30 days, link pictures after 7, and QuickLook scratch folders a crashed
    // view left behind. Per-view files stay: a live view may still draw them, and close() removes its own.
    sh('d="$1"; [ -d "$d" ] || exit 0; find "$d/thumbs" -type f \\( -name "*.png" -mtime +30 -o -name "link-*.png" -mtime +7 \\) -delete 2>/dev/null; find "$d" -maxdepth 1 -type d -name "*-ql" -mtime +1 -exec rm -rf {} + 2>/dev/null; true',
      [`${appHome()}/${CACHE}`]).catch(() => null);
    try { cx.bind_keys(BROWSER_CLAIMED.map((k) => ({ keystroke: k, action: `mentions-browser::${k}`, context: BROWSER_CTX }))); } catch { /* ignore */ }
    if (p?.overlay) cx.timer.after(0, () => this.activeFocus()?.focus());
    else watchPanelFocus(this, "mentions", cx, () => this.activeFocus());
    this.filterInput.on("change", (_e, cx) => this.setFilter(this.filterInput.value(), cx));
    this.filterInput.on("submit", () => { this.usingKeys = true; this.listFocus.focus(); });
    this.filterInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
    this.projectInput.on("change", (_e, cx) => this.setProjectUI({ q: this.projectInput.value() }, cx));
    this.projectInput.on("submit", () => { this.usingKeys = true; this.listFocus.focus(); });
    this.projectInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
    this.projectInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
    this.refresh(cx);
    this.refreshProject(cx);
    cx.spawn(async (cx) => {
      for (;;) this.command(await nextCommand(), cx);
    });
    cx.timer.every(4000, (cx) => {
      if (this.closed) return;
      if (!this.isVisible()) {
        // Auto-pause Chromium and audio if Mentions is hidden behind Files/Chats or panel is closed.
        if (this.previewItem && !this.bPausedForHide) {
          this.bPausedForHide = true;
          this.browserPause();
          if (this.previewState?.kind === "audio" && this.previewState.audio?.playing) this.audioSend({ t: "pause" });
        }
        return;
      }
      this.refresh(cx);
      this.refreshProject(cx);
    });
  }

  // settings.json's "mentions": { "open_externally": ["github.com", "*.atlassian.net", ...] }; read on every refresh,
  // so an edit applies within a few seconds. A missing or broken file keeps the defaults.
  async loadSettings() {
    try {
      const raw = await readTextFile(`${appHome()}/settings.json`);
      this.externalDomains = externalDomains(raw ? parseJson(raw) : {});
    } catch { this.externalDomains = DEFAULT_EXTERNAL_DOMAINS.slice(); }
  }

  // ---- the "Open in browser" settings dialog ----

  openSettings(cx) {
    this.settingsDlg = { list: this.externalDomains.slice(), hint: "", error: "", saving: false };
    this.domainInput.set_value("");
    this.domainInput.focus();
    cx.notify();
  }

  activeFocus() {
    if (this.inFiles() && this.browser?.listFocus && this.browser.roots.length > 0) {
      return this.browser.listFocus;
    }
    return this.listFocus;
  }

  // The file browser's built-in actions, with "open" going through ours: links and HTML files try Zen first.
  fileBrowserActions() {
    const open = (node) => node.kind === "url" ? this.openExternally(node.url) : this.openDefault(node.path);
    return DEFAULT_ACTIONS.map((a) => a.id === "open" ? { ...a, run: open } : a);
  }

  fileBrowserAdapter() {
    return {
      machine: () => this.machine(),
      terminal: () => this.state?.terminal || this.last || "",
      pane: () => this.lastPane ?? null,
      cwd: () => this.state?.cwd || this.state?.data?.cwd || "",
      homeDir: () => this.state?.home ?? home(),
      extraActions: [{ id: "save", label: "Save", key: "s", keyLabel: "s", icon: "bookmark", run: (node, { cx }) => this.save(node?.data ?? node, cx) }],
      localPath: async (node) => (node?.path ? this.localCopy(node.path) : null),
      canAct: (actionId, node) => {
        const r = node?.data ?? node;
        if (!r || node?.kind === "folder") return false;
        if (actionId === "save") return this.canSave(r) && !this.isSaved(r);
        if (actionId === "preview") return this.isExternal(r) ? false : undefined;
        if (actionId === "annotate") return !r.gone && this.canAnnotate(r);
        return undefined;
      },
      onAnnotate: (node, cx) => {
        const r = node?.data ?? node;
        if (!r || !this.canAnnotate(r)) return;
        this.browser.openPreview(node, cx, { expanded: true, mode: "plannotator" });
      },
      onPreviewOpen: (node, preview, cx) => {
        const r = node?.data ?? node;
        if (!r) return;
        if (preview?.mode === "plannotator") {
          this.openPlannotator(r, cx);
          return;
        }
        if (this.isExternal(r)) {
          this.openExternally(r.url);
          this.browser.closePreview(cx);
          return;
        }
        // Mentions draws every kind (not only live pages and media) so the Prev/Next controls show for images and documents too.
        this.openPreview(r, cx);
      },
      loadPreview: async (node) => {
        const r = node?.data ?? node;
        if (!r) return undefined;
        // Mentions' openPreview (via onPreviewOpen) loads every kind itself.
        return {};
      },
      renderPreview: (_node, { preview }, t) => {
        if (this.previewItem) return this.previewView(t, { inBrowser: true, expanded: Boolean(preview.expanded) });
        return null;
      },
      onClosePreview: () => {
        if (!this.previewItem) return;
        ++this.previewSeq;
        this.bPausedForHide = false;
        this.browserPause();
        this.releasePreviewState();
        this.previewItem = null;
        this.previewState = null;
      },
      handleKey: (e, state, cx) => {
        if (this.settingsDlg) {
          const k = typeof e === "string" ? e : e?.key;
          if (k === "escape") this.closeSettings(cx);
          return true;
        }
        if (this.browser?.filterFocused) return false;
        if (typeof e !== "string" && (e?.modifiers?.platform || e?.modifiers?.control || e?.modifiers?.alt)) return false;
        const k = typeof e === "string"
          ? e
          : (/^[\x21-\x7e]$/.test(e?.key_char ?? "") ? e.key_char : (e?.key === "g" && e?.modifiers?.shift ? "G" : e?.key ?? null));
        if (!k) return false;
        if (state.preview) {
          if (this.previewState?.kind === "audio" && !this.previewState.error) {
            if (k === "space" || k === " ") { this.audioToggle(cx); return true; }
            if (k === "left" || k === "h") { this.audioSkip(-5, cx); return true; }
            if (k === "right" || k === "l") { this.audioSkip(5, cx); return true; }
            if (k === "m") { this.audioToggleMute(cx); return true; }
            if (k === "r") { this.audioCycleRate(cx); return true; }
          }
          // Prev/Next through the same kind of file the tree shows (the shared browser's own step walks every file).
          if (k === "[" || k === "left") { this.stepPreview(-1, cx); return true; }
          if (k === "]" || k === "right") { this.stepPreview(1, cx); return true; }
          if ((this.previewState?.kind === "html" || this.previewState?.kind === "markdown") && k === "s") {
            this.togglePreviewSource(cx);
            return true;
          }
          if (this.previewState?.kind === "plannotator" && k === "a") return true;
          return false;
        }
        if (k === "0") { this.setScope("project", cx); return true; }
        if (k === "1") { this.setView("artifacts", cx); return true; }
        if (k === "2" || k === "t") { this.setView("turn", cx); return true; }
        if (k === "3" || k === "f" || k === "r") { this.setView("files", cx); return true; }
        return false;
      },
      onEscape: () => this.back(),
    };
  }

  closeSettings(cx) {
    this.settingsDlg = null;
    this.activeFocus()?.focus();
    cx.notify();
  }

  addSettingsDomain(cx) {
    const d = this.settingsDlg;
    if (!d) return;
    const r = addDomain(d.list, this.domainInput.value());
    this.settingsDlg = { ...d, list: r.list, hint: r.error ?? "", error: "" };
    if (!r.error) this.domainInput.set_value("");
    cx.notify();
  }

  // Read-modify-write settings.json: every other key stays, a file that doesn't parse is left alone,
  // and writeTextFile replaces it atomically only if nobody changed it since it was read.
  saveSettings(cx) {
    const d = this.settingsDlg;
    if (!d || d.saving) return;
    const list = d.list.slice();
    this.settingsDlg = { ...d, saving: true, error: "" };
    cx.notify();
    cx.spawn(async (cx) => {
      const file = `${appHome()}/settings.json`;
      let error = "";
      try {
        const raw = await readTextFile(file);
        const out = withExternalDomains(raw, list);
        if (out.error) error = out.error;
        else await writeTextFile(file, out.text, raw);
      } catch (e) {
        error = `Couldn't save settings.json: ${String(e?.message ?? e).split("\n")[0]}`;
      }
      if (this.closed || !this.settingsDlg) return;
      if (error) { this.settingsDlg = { ...this.settingsDlg, saving: false, error }; cx.notify(); return; }
      this.externalDomains = list;
      this.closeSettings(cx);
    });
  }

  settingsBox(t) {
    const d = this.settingsDlg;
    if (!d) return null;
    const btn = (id, text, primary, act, { disabled = false, size = /** @type {"xs" | "compact"} */ ("xs") } = {}) =>
      button(t, id, { variant: primary ? "primary" : "outline", text, size, surface: "card", disabled, act });
    const rows = d.list.map((dom, i) => rowFill(t, false, h_flex().id(`m-set-row-${i}`).h(ROW.sm).pl(8).pr(2).gap(6).items_center().rounded(RADIUS.md))
      .child(svg(`${MOD}/icons/globe.svg`).size(12).flex_none().text_color(t.dim))
      .child(mono(label(dom).flex_1().text_size(TEXT.body).text_color(t.foreground)))
      .child(button(t, `m-set-rm-${i}`, { icon: `${MOD}/icons/x.svg`, label: `Remove ${dom}`, size: "micro", surface: "card",
        act: (cx) => { this.settingsDlg = { ...this.settingsDlg, list: removeDomain(this.settingsDlg.list, dom), hint: "" }; cx.notify(); } }).tooltip(`Remove ${dom}`)));
    return div().id("m-settings-backdrop").absolute().top(0).left(0).size_full().flex().items_start().justify_center().pt(40).bg("#00000066")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(v_flex().id("m-settings").w(360).max_w("92%").p(14).gap(10).rounded(RADIUS.lg).bg(t.popover).border_1().border_color(t.border)
        .role("dialog").accessibility_label("Open in browser")
        .on_key_down((e, cx) => {
          if (e.key !== "escape") return;
          this.closeSettings(cx);
          cx.stop_propagation();
        })
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().text_size(TEXT.title).font_semibold().text_color(t.foreground).child("Open in browser"))
          .child(button(t, "m-settings-close", { icon: `${MOD}/icons/x.svg`, label: "Close", surface: "card", act: (cx) => this.closeSettings(cx) }).tooltip("Close (esc)")))
        .child(div().text_size(TEXT.label).text_color(t.muted).whitespace_normal().child("Links on these sites skip the preview and open in your browser."))
        .child(v_flex().id("m-settings-list").max_h(240).overflow_y_scrollbar().gap(1)
          .when(!rows.length, (el) => el.child(div().py(6).px(8).text_size(TEXT.label).text_color(t.dim).child("No sites. Every link gets a preview.")))
          .children(rows))
        .child(h_flex().gap(6).items_center()
          .child(field(t, "m-settings-field").flex_1().min_w(0).border_color(d.hint ? t.blocked : t.input).bg(t.background)
            .child(Input.new(this.domainInput).flex_1().min_w(0).h_full().text_size(TEXT.body).text_color(t.foreground).accessibility_label("Domain to add")))
          .child(btn("m-settings-add", "Add", false, (cx) => this.addSettingsDomain(cx), { size: "compact" })))
        .when(Boolean(d.hint), (el) => el.child(div().text_size(TEXT.label).text_color(t.blocked).child(d.hint)))
        .when(Boolean(d.error), (el) => el.child(div().text_size(TEXT.label).text_color(t.blocked).whitespace_normal().child(d.error)))
        .child(h_flex().gap(6).items_center()
          .child(div().id("m-settings-reset").text_size(TEXT.label).text_color(t.accent).cursor_pointer().role("button").accessibility_label("Reset to defaults")
            .hover((s) => s.underline())
            .on_click((_e, cx) => { this.settingsDlg = { ...this.settingsDlg, list: resetDomains(), hint: "" }; cx.notify(); })
            .child("Reset to defaults"))
          .child(div().flex_1())
          .child(btn("m-settings-cancel", "Cancel", false, (cx) => this.closeSettings(cx)))
          .child(btn("m-settings-save", d.saving ? "Saving…" : "Save", true, (cx) => this.saveSettings(cx), { disabled: d.saving }))));
  }

  // A link on a listed (sign-in) site: never shot headless, never previewed inline; it opens in the system browser.
  isExternal(r) {
    return Boolean(r?.isUrl) && opensExternally(r.url, this.externalDomains);
  }

  canAnnotate(r) {
    return canAnnotateInPlannotator(r, this.externalDomains);
  }

  stopPlannotator(p) {
    if (!p || p.detached || p.stopped) return;
    p.stopped = true;
    if (!p.stateFile && !p.pid) return;
    stopPlannotatorSession({
      scriptPath: `${appHome()}/${MOD}/fb/plannotator-session.mjs`,
      stateFile: p.stateFile || "",
      pid: p.pid || 0,
    }).catch(() => {});
  }

  openExternally(url) {
    if (!isBrowserUrl(url)) return null;
    return macOpen([url], { browser: true })
      .catch(e => notify({ title: "Couldn't open this link", body: String(e), level: "error" }));
  }

  isVisible() {
    return Boolean(props()?.overlay) || slotInFront("mentions");
  }

  releasePreviewState() {
    if (this.previewState?.plannotator) this.stopPlannotator(this.previewState.plannotator);
    if (this.previewState?.kind === "audio") this.audioStop();
    try { this.previewState?.editor?.release(); } catch { /* ignore */ }
  }

  async close() {
    this.closed = true;
    this.releasePreviewState();
    this.audioClose();
    try { this.bSock?.close(); } catch { /* ignore */ }
    this.bSock = null;
    this.bOut = null;
    try { this.browser?.release(); } catch { /* ignore */ }
    try { this.listFocus?.release(); } catch { /* ignore */ }
    try { this.browserFocus?.release(); } catch { /* ignore */ }
    try { this.scroll?.release(); } catch { /* ignore */ }
    try { this.artScroll?.release(); } catch { /* ignore */ }
    try { this.projectScroll?.release(); } catch { /* ignore */ }
    try { this.projectInput?.release(); } catch { /* ignore */ }
    try { this.filterInput?.release(); } catch { /* ignore */ }
    try { this.dialogInput?.release(); } catch { /* ignore */ }
    try { this.domainInput?.release(); } catch { /* ignore */ }
    // Drop only this view's files. An embedded and an overlay copy may coexist.
    await sh('rm -rf "$1"/"$2"-ql "$1"/"$2"-remote; for f in "$1"/"$2"-*; do [ ! -e "$f" ] || rm -f "$f"; done', [`${appHome()}/${CACHE}`, this.cacheId]);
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

  refresh(cx, force = false) {
    this.follow();
    const terminal = this.last, agentEntry = this.lastAgent;
    if (!terminal || this.loading || this.closed) return;
    if (!force && !this.isVisible()) return;
    this.loading = true;
    this.lastRefreshAt = Date.now();
    let again = false;
    cx.spawn(async (cx) => {
      try {
        await this.loadSettings();
        const shownKey = this.state.terminal === terminal ? this.state.key : null;
        // Back on a terminal read before: its last list shows at once while the poll catches up.
        const cached = shownKey ? null : this.reader.cached(terminal);
        if (cached) this.show(terminal, cached, cx);
        const r = await this.reader.fetch(terminal, agentEntry, { shownKey: cached ? cached.session.key : shownKey, returning: !shownKey });
        if (this.closed || this.last !== terminal || r.unchanged) return;
        this.show(terminal, r, cx);
        again = Boolean(r.partial);
      } catch (e) {
        if (this.closed || this.last !== terminal) return;
        this.refreshFailed(terminal, e, cx);
      } finally {
        this.loading = false;
        // A first paint leaves older turns and text paths for a second read right away.
        if (!this.closed && (this.last !== terminal || again)) this.refresh(cx, again);
      }
    });
  }

  // A session read (or its cached copy) becomes the view's state; a different session starts a fresh UI.
  show(terminal, { session, data, time }, cx) {
    if (this.state.key !== session.key) {
      this.ui = freshUI();
      this.artRows = ART_PAGE_ROWS;
      this.filterInput?.set_value("");
      if (this.browser) {
        this.browser.filterInput?.set_value("");
        this.browser.state = { ...this.browser.state, query: "" };
      }
      // A saved artifact on screen belongs to its project, not to the session that just changed.
      if (!this.previewItem?.artifact) {
        this.browser?.closePreview(cx);
        this.browserPause();
        this.releasePreviewState();
        this.previewItem = null;
        this.previewState = null;
      }
    }
    this.state = {
      data, time, terminal, key: session.key, file: session.file ?? null, cwd: session.cwd ?? data?.cwd ?? "",
      agent: session.agent, agentLabel: AGENTS[session.agent]?.label ?? "", sessionTitle: session.title ?? "",
      machine: session.on ?? null, home: session.home ?? home(),
    };
    this.sync(cx);
  }

  // A session that could not be read. A file not written yet (Pi writes lazily, and rotates on compaction) fixes
  // itself: keep the last good list and try again on the next sync. Anything else shows as a calm problem state.
  refreshFailed(terminal, e, cx) {
    this.reader.forget(terminal);
    const problem = describeProblem(e, this.state.home ?? home());
    if (problem.tone === "wait" && this.state.terminal === terminal && this.state.data) return;
    this.state = { terminal, error: String(e?.message ?? e), problem };
    this.sync(cx);
  }

  // The rows on screen, derived from the session data and the UI state. Both are replaced, never changed in place, so
  // one build serves every render, key and hover until either is replaced (a frame used to rebuild it 1-3 times).
  // Two levels: the rows (rebuilt when the data, view, filter, category or folds change) and the selection in them
  // (a key press or a click only re-selects).
  view() {
    const data = this.state.data ?? EMPTY, ui = this.ui, m = this.viewMemo;
    if (m && m.data === data && m.ui === ui) return m.v;
    const r = this.rowsMemo;
    const base = r && r.data === data && r.view === ui.view && r.q === ui.q && r.category === ui.category && r.opened === ui.opened
      ? r.base : buildRows(data, ui);
    if (base !== r?.base) this.rowsMemo = { data, view: ui.view, q: ui.q, category: ui.category, opened: ui.opened, base };
    const v = selectIn(base, data, ui);
    this.viewMemo = { data, ui, v };
    return v;
  }

  sync(cx, reveal = false) {
    const v = this.view();
    if (this.ui.sel !== v.selId || this.ui.selFile !== v.selFile) {
      this.ui = { ...this.ui, sel: v.selId, selFile: v.selFile };
      this.viewMemo = { ...this.viewMemo, ui: this.ui }; // the same view: the selection only names what it chose
    }
    this.syncBrowserRoots(cx);
    if (reveal && v.selId) this.revealSelection(v);
    this.cacheImages(v, cx);
    if (v.view === "artifacts" && !this.inProject()) this.cacheArtifacts(v, cx);
    cx.notify();
  }

  // Bring the selected row into view (the Turns list; the Artifacts grid scrolls itself).
  revealSelection(v) {
    if (v.view === "turn") this.scroll.scroll_to_item(listItems(v.rows).findIndex(rs => rs.some(r => r.id === v.selId)));
  }

  // The Files tab's tree, rebuilt only when the session data changed and only while that tab shows: a poll on the
  // Artifacts or Turns tab used to rebuild (and re-filter) the whole tree for a tab nobody was looking at.
  syncBrowserRoots(cx) {
    if (!this.browser) return;
    const data = this.state.data;
    if (!this.inFiles() && this.browser.roots.length) { this.browserRootsStale = true; return; }
    if (!this.browserRootsStale && this.browserRootsData === data) return;
    this.browserRootsData = data;
    this.browserRootsStale = false;
    this.browser.setRoots(buildFileBrowserRoots(data), cx);
  }

  // The cached copy's key: a saved artifact is this Mac's file, which a linked machine's file may share its path with.
  imageKey(r) { return r?.artifact ? `artifact\n${r.path}` : r?.path; }

  async ensureCachedImage(filePath, name, on = this.machine(), key = filePath) {
    if (!filePath) return null;
    if (this.cached.has(key)) return this.cached.get(key);
    const dir = `${appHome()}/${CACHE}`;
    const safeName = `${this.cacheId}-${++this.cacheSerial}-${String(name || baseName(filePath)).replace(/[^\w.-]/g, "_").slice(-80)}`;
    const src = await this.localCopy(filePath, on);
    const out = src ? await sh('mkdir -p "$1" && [ -f "$2" ] && { ln -f "$2" "$1/$3" 2>/dev/null || cp -f "$2" "$1/$3"; } && printf ok', [dir, src, safeName]) : { stdout: "" };
    if (out.stdout.trim() === "ok") this.cached.set(key, `${CACHE}/${safeName}`);
    return this.cached.get(key) ?? null;
  }

  cacheImages(v, cx) {
    const paths = new Map();
    if (this.previewItem?.isImg && this.previewItem.path && !this.previewItem.artifact) paths.set(this.previewItem.path, this.previewItem.name);
    for (const r of [v.cur, ...v.rows]) {
      if (r?.isImg && r.path && !r.gone) paths.set(r.path, r.name);
      if (paths.size === 32) break;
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
          const open = this.previewItem?.artifact ? this.imageKey(this.previewItem) : null;
          for (const [path, name] of this.cached) if (!want.has(path) && path !== open) { stale.push(name); this.cached.delete(path); }
          await remove(stale);
          if (this.closed) break;
          const todo = [...want].filter(([p]) => !this.cached.has(p));
          if (!todo.length) continue;
          const local = this.machine() ? await Promise.all(todo.map(([src]) => this.localCopy(src))) : todo.map(([src]) => src);
          const args = todo.flatMap(([src, name], i) => local[i] ? [local[i], `${this.cacheId}-${++this.cacheSerial}-${name.replace(/[^\w.-]/g, "_").slice(-80)}`] : []);
          const origin = new Map(todo.map(([src], i) => [local[i], src]));
          const out = await sh(`mkdir -p "$1" || exit; d=$1; shift
            while [ "$#" -ge 2 ]; do
              if [ -f "$1" ] && { ln -f "$1" "$d/$2" 2>/dev/null || cp -f "$1" "$d/$2"; }; then printf '%s\\n' "$2"; fi
              shift 2
            done`, [dir, ...args]);
          const copied = new Set(out.stdout.split("\n"));
          for (let i = 0; i < args.length; i += 2) {
            if (copied.has(args[i + 1])) this.cached.set(origin.get(args[i]) ?? args[i], `${CACHE}/${args[i + 1]}`);
          }
          if (this.closed) { await remove([...this.cached.values()]); break; }
          cx.notify();
        }
      } finally { this.caching = false; }
    });
  }

  // The linked machine the shown session runs on ("jetson-nano"), or null when it is this Mac.
  machine() { return this.state?.machine ?? null; }

  // The machine a mentioned file is on. An open preview outlives a failed refresh, which clears the session's machine
  // and may already be about another terminal, so its file keeps the machine it was opened from.
  // A saved artifact is always on this Mac, whichever machine the focused agent runs on.
  machineOf(r) {
    if (r?.artifact) return null;
    const p = this.previewItem;
    if (p && this.previewOn !== undefined && (p === r || (r.path && p.path === r.path))) return this.previewOn;
    return this.machine() ?? splitAddress(this.state?.terminal).machine;
  }

  // A mentioned file as a local path: itself here; for a remote session, a copy pulled once into the cache
  // (`hc exec --on M head -c 8MB`, bytes as they are), or null when the file is gone or unreachable.
  localCopy(path, on = this.machine()) {
    if (!on || !path) return Promise.resolve(path || null);
    const key = `${on}\n${path}`;
    if (!this.remoteCopies.has(key)) {
      const rel = remoteCachePath(CACHE, this.cacheId, on, path);
      const dest = `${appHome()}/${rel}`;
      const job = sh(`mkdir -p "$(dirname "$4")" || exit 1
        h=$(command -v hc 2>/dev/null || printf %s "$HC_BIN_PATH"); [ -x "$h" ] || exit 1
        "$h" exec --on "$1" head -c "$3" -- "$2" > "$4.part" 2>/dev/null && [ -s "$4.part" ] && mv -f "$4.part" "$4" && printf ok || { rm -f "$4.part"; exit 1; }`,
        [on, path, String(REMOTE_COPY_MAX), dest], null)
        .then((r) => r.code === 0 && r.stdout.trim() === "ok" ? dest : null)
        .catch(() => null)
        .then((got) => { if (!got) this.remoteCopies.delete(key); return got; });
      this.remoteCopies.set(key, job);
    }
    return this.remoteCopies.get(key);
  }

  // QuickLook's picture of a file. With `fill`, it is cropped to the card's THUMB_W x THUMB_H shape (top kept), so
  // the card draws it edge to edge; the large preview asks for the whole picture.
  async generateQuickLook(path, size = 480, fill = false, on = this.machine()) {
    const src = await this.localCopy(path, on);
    if (!src) return null;
    const dir = `${appHome()}/${CACHE}`;
    const tmp = `${dir}/${this.cacheId}-ql`;
    const destName = `${this.cacheId}-ql-${++this.cacheSerial}.png`;
    const out = await sh(`mkdir -p "$1" && qlmanage -t -s "$4" -o "$1" "$2" >/dev/null 2>&1
      bn=$(basename "$2")
      if [ -f "$1/$bn.png" ]; then mv -f "$1/$bn.png" "$3" && printf ok; fi`, [tmp, src, `${dir}/${destName}`, String(size)]);
    if (out.stdout.trim() !== "ok") return null;
    if (fill && !(await this.coverCrop(`${dir}/${destName}`, "top"))) return null;
    return `${CACHE}/${destName}`;
  }

  // Crop a picture in place to exactly THUMB_W x THUMB_H with no distortion (scale to cover, then crop).
  async coverCrop(file, anchor = "top") {
    const dims = await sh('sips -g pixelWidth -g pixelHeight "$1" 2>/dev/null', [file]);
    const w = Number(/pixelWidth:\s*(\d+)/.exec(dims.stdout)?.[1]), h = Number(/pixelHeight:\s*(\d+)/.exec(dims.stdout)?.[1]);
    const plan = coverPlan(w, h, THUMB_W, THUMB_H, anchor);
    if (!plan) return false;
    const res = await exec("sips", [...plan.args, file, "--out", file], { timeout: 15000 });
    return res.code === 0;
  }

  // An image's card picture: a centred THUMB_W x THUMB_H cover crop beside the original (which the preview keeps).
  async generateImageCover(path, on = this.machine()) {
    if (/\.svg$/i.test(path)) return null; // sips can't read SVG; the card keeps the whole picture
    const src = await this.localCopy(path, on);
    if (!src) return null;
    const dir = `${appHome()}/${CACHE}`;
    const destName = `${this.cacheId}-cover-${++this.cacheSerial}.png`;
    const out = await sh('mkdir -p "$1" && [ -f "$2" ] && sips -s format png "$2" --out "$3" >/dev/null 2>&1 && printf ok', [dir, src, `${dir}/${destName}`]);
    if (out.stdout.trim() !== "ok" || !(await this.coverCrop(`${dir}/${destName}`, "center"))) return null;
    return `${CACHE}/${destName}`;
  }

  // A saved SVG as it is, where image() can load it: the card draws the whole picture.
  async stageSvg(path) {
    const rel = `${CACHE}/${this.cacheId}-svg-${++this.cacheSerial}.svg`;
    const out = await sh('mkdir -p "$1" && cp -f "$2" "$3" && printf ok', [`${appHome()}/${CACHE}`, path, `${appHome()}/${rel}`]);
    return out.stdout.trim() === "ok" ? rel : null;
  }

  // A saved page's card picture, from the same Chrome as a link's: QuickLook runs no scripts, so what a page draws itself
  // would be blank. Without a Chrome, QuickLook's picture is still better than none.
  async generatePageShot(path) {
    return await this.generateLinkShot(fileUrl(path)).catch(() => null) ?? this.generateQuickLook(path, 960, true, null);
  }

  // What a card's picture, text and title are kept under. A saved artifact is this Mac's file, which a linked machine's file
  // may share its path with, and it outlives sessions, so its size and time are in the key: a rewritten file is read again.
  thumbKey(r) { return r.previewKind === "url" ? r.url : r.artifact ? `artifact\n${r.path}\n${r.artifact.stamp ?? ""}` : r.path; }

  // A PDF's page count from its first 4 MB, or null. The shell keeps only the page dictionaries, so little crosses over.
  async readPdfPages(src, on = this.machine()) {
    const res = await sh(`head -c 4194304 "$1" 2>/dev/null | LC_ALL=C tr -c '[:print:]\\n' ' ' | LC_ALL=C grep -oE '<<[^<>]*>>' | LC_ALL=C grep -E '/Type ?/Page' | head -n 5000; true`, [src], on).catch(() => null);
    return res?.code === 0 ? pdfPageCount(res.stdout) : null;
  }

  // A web link's card picture, from a one-off headless Chrome (browserd.mjs --shot); null when the link doesn't answer.
  async generateLinkShot(url, size = 480) {
    const destName = `${this.cacheId}-web-${++this.cacheSerial}.png`;
    const dir = `${appHome()}/${CACHE}`;
    await sh('mkdir -p "$1"', [dir]);
    const node = await resolveNodeBin();
    const res = await exec(node, [`${appHome()}/${MOD}/browserd.mjs`, "--shot", "--url", url, "--out", `${dir}/${destName}`,
      "--width", String(THUMB_W), "--height", String(THUMB_H)], { timeout: 30000 });
    return res.code === 0 && res.stdout.trim() === "ok" ? `${CACHE}/${destName}` : null;
  }

  // Several pages' card pictures from one Chrome (browserd.mjs --shots). `jobs` are {url, name}, name being the file to
  // make under CACHE. onReady(url, path) runs for each as its file appears. Resolves to a Map url -> path, or null when
  // the page can't be drawn; a url that is missing was never tried.
  async generateShots(jobs, cx, onReady) {
    const out = new Map(), dir = `${appHome()}/${CACHE}`, seen = new Set();
    await sh('mkdir -p "$1"', [`${appHome()}/${THUMBS}`]);
    const node = await resolveNodeBin();
    let running = true;
    const look = async () => {
      for (const j of jobs) {
        if (!running || this.closed) return;
        if (!seen.has(j.url) && await exists(`${dir}/${j.name}`) && running) { seen.add(j.url); onReady(j.url, `${CACHE}/${j.name}`); }
      }
      if (running && !this.closed) cx.timer.after(SHOT_POLL_MS, () => { look().catch(() => null); });
    };
    cx.timer.after(SHOT_POLL_MS, () => { look().catch(() => null); }); // without it, all are drawn at the end
    const res = await exec(node, [`${appHome()}/${MOD}/browserd.mjs`, "--shots", "--width", String(THUMB_W), "--height", String(THUMB_H),
      ...jobs.flatMap((j) => [j.url, `${dir}/${j.name}`])], { timeout: 60000 }).catch(() => null);
    running = false;
    for (const line of (res?.stdout ?? "").split("\n")) {
      const [, state, n] = /^(ok|fail) (\d+)$/.exec(line) ?? [];
      if (jobs[n]) out.set(jobs[n].url, state === "ok" ? `${CACHE}/${jobs[n].name}` : null);
    }
    return out;
  }

  // The cards the grid draws now (its window), so thumbnails are made for what is on screen first, not all of them.
  artWindow(v) {
    if (v.view === "project") return v.rows.slice(0, this.projectRows);
    if (!v.sections) return v.rows;
    const cols = this.gridCols();
    let left = Math.max(this.artRows ?? ART_PAGE_ROWS, this.artRowsFor(v) + 2) * cols;
    const out = [];
    for (const sec of v.sections) {
      if (left <= 0) break;
      const take = sec.items.slice(0, Math.ceil(Math.min(sec.items.length, left) / cols) * cols);
      out.push(...take);
      left -= Math.ceil(take.length / cols) * cols;
    }
    return out;
  }

  // Look card pictures up in the shared thumbnail cache, named by the file's path, kind, mtime and size: a reopened
  // view (or Herdr restarted) reuses them instead of running qlmanage/sips again. Returns Map key -> {hit, name}.
  async lookupThumbs(rows) {
    const out = new Map();
    if (!rows.length) return out;
    const dir = `${appHome()}/${THUMBS}`;
    const res = await sh(THUMB_LOOKUP, [dir, ...rows.flatMap((r) => [r.artifact && r.previewKind === "html" ? "page" : r.previewKind, r.path])]).catch(() => null);
    const lines = res?.code === 0 ? res.stdout.split("\n") : [];
    rows.forEach((r, i) => {
      const [state, name] = (lines[i] ?? "").split("\t");
      if (name) out.set(r.path, { hit: state === "hit", name: `${THUMBS}/${name}`.slice(CACHE.length + 1) });
    });
    return out;
  }

  // The same for web links, by URL. Returns Map url -> {hit, name}.
  async lookupLinks(rows) {
    const out = new Map();
    if (!rows.length) return out;
    const res = await sh(LINK_LOOKUP, [`${appHome()}/${THUMBS}`, ...rows.map((r) => r.url)]).catch(() => null);
    const lines = res?.code === 0 ? res.stdout.split("\n") : [];
    rows.forEach((r, i) => {
      const [state, name] = (lines[i] ?? "").split("\t");
      if (/^link-[0-9a-f]+\.png$/.test(name ?? "")) out.set(r.url, { hit: state === "hit", name: `${THUMBS}/${name}`.slice(CACHE.length + 1) });
    });
    return out;
  }

  // Read the head of several text/HTML files in one shell: one process per batch, not one per card.
  async readHeads(rows, on = this.machine()) {
    const res = await sh(READ_HEADS, rows.flatMap((r) => [String(r.previewKind === "html" ? 8192 : 16384), r.path]), on).catch(() => null);
    const out = new Map();
    if (res?.code !== 0) return out;
    for (const part of res.stdout.split("\x1e").slice(1)) {
      const cut = part.indexOf("\x1f"), i = Number(part.slice(0, cut));
      if (cut > 0 && rows[i]) out.set(rows[i].path, part.slice(cut + 1));
    }
    return out;
  }

  cacheArtifacts(v, cx) {
    if (this.closed) return;
    const textTodo = [], qlTodo = [], on = v.view === "project" ? null : this.machine();
    for (const r of this.artWindow(v)) {
      if (r.gone || (r.previewKind === "url" && this.isExternal(r))) continue;
      if (r.previewKind === "url" && /^https?:\/\//i.test(r.url ?? "") && !this.qlThumbs.has(r.url)) {
        if (qlTodo.length < 12) qlTodo.push(r);
        continue;
      }
      if (!r.path) continue;
      const key = this.thumbKey(r);
      if (r.previewKind === "image" && !this.qlThumbs.has(key)) {
        if (qlTodo.length < 12) qlTodo.push(r);
        continue;
      }
      if (r.previewKind === "pdf" && !this.pdfPages.has(key) && textTodo.length < 24) textTodo.push(r);
      if ((r.previewKind === "markdown" || r.previewKind === "text") && (TEXT_CARD_RE.test(r.path) || ["markdown", "text", "json"].includes(r.artifact?.previewMode)) && !this.excerpts.has(key)) {
        if (textTodo.length < 24) textTodo.push(r);
      } else if (r.previewKind === "html" && !this.htmlTitles.has(key)) {
        if (textTodo.length < 24) textTodo.push(r);
      }
      if ((r.previewKind === "html" || r.previewKind === "pdf" || r.previewKind === "video") && !this.qlThumbs.has(key)) {
        if (qlTodo.length < 12) qlTodo.push(r);
      }
    }
    // A link may take seconds to answer, so files go first.
    qlTodo.sort((a, b) => Number(a.previewKind === "url") - Number(b.previewKind === "url"));
    if (textTodo.length && !this.readingExcerpts) {
      this.readingExcerpts = true;
      cx.spawn(async (cx) => {
        try {
          const heads = [];
          for (const r of textTodo) {
            if (this.closed) break;
            const key = this.thumbKey(r);
            if (r.previewKind === "pdf") {
              if (this.pdfPages.has(key)) continue;
              this.pdfPages.set(key, null); // tried once
              this.pdfPages.set(key, await this.readPdfPages(r.path, on).catch(() => null));
            } else {
              const seen = r.previewKind === "html" ? this.htmlTitles : this.excerpts;
              if (seen.has(key)) continue;
              seen.set(key, r.previewKind === "html" ? "" : null); // tried once, even if the read fails
              heads.push(r);
            }
          }
          const got = heads.length && !this.closed ? await this.readHeads(heads, on) : new Map();
          for (const r of heads) {
            const text = got.get(r.path);
            if (text === undefined) continue;
            try {
              if (r.previewKind === "html") this.htmlTitles.set(this.thumbKey(r), extractHtmlTitle(text));
              // A saved artifact's name is its title, so its path says what kind of text it is.
              else this.excerpts.set(this.thumbKey(r), !r.artifact ? textFace(r.name || r.path, text)
                : r.previewKind === "markdown" ? { kind: "markdown", source: markdownExcerpt(text) } : textFace(r.path, text));
            } catch { /* keep the tried-once mark */ }
          }
          if (!this.closed) cx.notify();
        } finally {
          this.readingExcerpts = false;
          this.moreArtifacts(cx);
        }
      });
    }
    if (qlTodo.length && !this.makingQl) {
      this.makingQl = true;
      cx.spawn(async (cx) => {
        try {
          // Local files first ask the shared cache (one shell for the batch); hits draw at once, one notify for all.
          const local = on ? [] : qlTodo.filter((r) => r.previewKind !== "url" && r.path && !this.qlThumbs.has(this.thumbKey(r)) && !(r.artifact && /\.svg$/i.test(r.path)));
          const links = qlTodo.filter((r) => r.previewKind === "url" && !this.qlThumbs.has(this.thumbKey(r)));
          const [known, knownLinks] = await Promise.all([this.lookupThumbs(local), this.lookupLinks(links)]);
          const cachedAs = (r) => r.previewKind === "url" ? knownLinks.get(r.url) : known.get(r.path);
          let hits = 0;
          for (const r of [...local, ...links]) {
            const t = cachedAs(r);
            if (t?.hit) { this.qlThumbs.set(this.thumbKey(r), `${CACHE}/${t.name}`); hits++; }
          }
          if (hits && !this.closed) cx.notify();
          // Pages Chrome draws share one Chrome. Files and links go separately: a link may take seconds to answer.
          const chromeUrl = (r) => r.previewKind === "url" ? r.url : r.artifact && r.previewKind === "html" ? fileUrl(r.path) : null;
          const failed = new Set(), batched = { url: false, file: false };
          const shootAll = async (isLink) => {
            const byUrl = new Map(); // two cards may show one page
            for (const r of qlTodo) {
              if ((r.previewKind === "url") !== isLink || !chromeUrl(r) || this.qlThumbs.has(this.thumbKey(r))) continue;
              byUrl.set(chromeUrl(r), [...(byUrl.get(chromeUrl(r)) ?? []), r]);
            }
            if (byUrl.size < 2) return;
            const draw = (url, rel) => { for (const r of byUrl.get(url)) this.qlThumbs.set(this.thumbKey(r), rel); if (!this.closed) cx.notify(); };
            const jobs = [...byUrl].map(([url, [r]]) => ({ url, name: cachedAs(r)?.name ?? `${this.cacheId}-web-${++this.cacheSerial}.png` }));
            for (const [url, rel] of await this.generateShots(jobs, cx, draw)) {
              if (rel) draw(url, rel);
              else failed.add(url);
            }
          };
          for (const r of qlTodo) {
            if (this.closed) break;
            const key = this.thumbKey(r), page = chromeUrl(r), kind = r.previewKind === "url" ? "url" : "file";
            if (this.qlThumbs.has(key)) continue;
            if (page && !batched[kind]) { batched[kind] = true; await shootAll(kind === "url"); }
            if (this.closed) break;
            if (this.qlThumbs.has(key)) continue;
            this.qlThumbs.set(key, null); // tried once, even if making it fails
            if (kind === "url" && failed.has(page)) continue; // the batch asked, and it didn't answer
            let rel = await (r.previewKind === "url" ? this.generateLinkShot(r.url)
              : r.artifact && r.previewKind === "html" ? this.generatePageShot(r.path)
              : r.artifact && /\.svg$/i.test(r.path) ? this.stageSvg(r.path)
              : r.previewKind === "image" ? this.generateImageCover(r.path, on)
              : this.generateQuickLook(r.path, 960, true, on)).catch(() => null);
            // Made under this view's name, then moved into the shared cache whole, so another view never draws half a crop.
            const dest = cachedAs(r)?.name;
            if (rel && dest) {
              const dir = `${appHome()}/${CACHE}`;
              const res = await sh('mkdir -p "$(dirname "$2")" && mv -f "$1" "$2" && printf ok', [`${appHome()}/${rel}`, `${dir}/${dest}`]).catch(() => null);
              if (res?.stdout?.trim() === "ok") rel = `${CACHE}/${dest}`;
            }
            this.qlThumbs.set(key, rel);
            if (!this.closed) cx.notify();
          }
        } finally {
          this.makingQl = false;
          this.moreArtifacts(cx);
        }
      });
    }
  }

  // A batch is capped, so the next one starts when it ends: each card is tried once (a failure is kept as null/""),
  // so this stops once every card in view has its thumbnail and title.
  moreArtifacts(cx) {
    if (this.closed) return;
    if (this.inProject()) {
      if (this.inProjectCards()) this.cacheArtifacts(this.projectView(), cx);
      return;
    }
    const v = this.view();
    if (v.view === "artifacts") this.cacheArtifacts(v, cx);
  }

  // ---- the Project scope: this project's saved artifacts ----

  inProject() { return this.scope === "project"; }
  // The Session scope's Files tree, which keeps its own keyboard, filter and preview.
  inFiles() { return !this.inProject() && this.ui?.view === "files"; }

  setScope(scope, cx) {
    if (scope !== this.scope) {
      if (this.previewItem) this.closePreview(cx);
      this.scope = scope;
    }
    this.sync(cx, true);
    if (scope === "project") this.refreshProject(cx);
    this.activeFocus()?.focus();
  }

  inProjectCards() { return this.inProject() && this.projectLayout === "cards"; }
  // Cards across at this width, the same in both scopes.
  gridCols() { return this.panelWidth >= 880 ? 4 : this.panelWidth >= 620 ? 3 : 2; }
  projectPage() { return this.projectLayout === "cards" ? PROJECT_CARD_PAGE : PROJECT_PAGE; }

  inCalendar() { return this.inProject() && this.projectLayout === "calendar"; }

  splitView() { return this.inProject() && this.projectLayout !== "cards" && this.panelWidth >= SPLIT_W; }
  projectWidth() { return this.splitView() ? RAIL_W : this.panelWidth; }

  // Cards, List or Calendar: the filters and the selected artifact stay.
  setProjectLayout(layout, cx) {
    if (layout === this.projectLayout) return;
    const split = this.splitView();
    this.projectLayout = layout;
    // List and Calendar share the preview beside them; Cards has none.
    if (split && !this.splitView() && this.previewItem) this.closePreview(cx);
    this.cal = { ...this.cal, sel: null }; // the artifact chosen in the other layout, not the last fold
    this.projectRows = this.projectPage();
    this.hoverCard = null;
    this.revealArtifact(this.projectView().selId);
    cx.notify();
  }

  // Draw far enough to hold an artifact, and scroll to it: a card's scroll item is its whole row.
  revealArtifact(id, scroll = true) {
    if (this.projectLayout === "calendar") { this.revealEntry(this.calendarView().entry?.id, scroll); return; }
    const i = this.projectView().rows.findIndex((x) => x.id === id);
    if (i < 0) return;
    if (i >= this.projectRows) this.projectRows = i + this.projectPage();
    if (scroll) this.projectScroll?.scroll_to_item(this.projectLayout === "cards" ? Math.floor(i / this.gridCols()) : i);
  }

  setProjectUI(patch, cx) {
    if (patch.q?.trim() && !this.pui.q.trim()) this.startSearch(cx);
    this.pui = { ...this.pui, ...patch };
    this.projectRows = this.projectPage();
    // Not left to the next render: a covered window draws none.
    if (this.pui.q.trim()) this.searchInside(cx);
    cx.notify();
  }

  // A new search asks the disk what changed, and tries again what could not be read.
  startSearch(cx) {
    for (const [path, doc] of this.inside) if (doc.unread) this.inside.delete(path);
    this.insideDone = null;
    this.index.checkedAt = 0;
    this.refreshProject(cx);
  }

  // Read what the search still needs, a batch at a time in another process, and filter again after each. Asked on every render
  // with a search; once all is read it costs one comparison. Clearing the search stops it.
  searchInside(cx) {
    const all = this.projectArtifacts();
    if (this.searching || this.insideDone === all || checking()) return;
    if (!nextInside(all, this.inside).length) { this.insideDone = all; return; }
    this.searching = true;
    cx.spawn(async (cx) => {
      let alone = false;
      try {
        while (!this.closed && this.inProject() && this.pui.q.trim()) {
          const artifacts = this.projectArtifacts(), next = nextInside(artifacts, this.inside), batch = alone && next.length ? [next[0]] : next;
          if (!batch.length) { this.insideDone = artifacts; break; }
          const room = this.insideRoom(artifacts);
          const answers = room ? await exec("perl", ["-e", READ_INSIDE, "--", String(INSIDE_FILE_MAX), ...batch.map((a) => a.path)]).catch(() => null) : null;
          if (this.closed) return;
          const records = answers?.code === 0 ? splitInside(answers.stdout) : [];
          // One file can spoil a batch: ask for each on its own.
          if (room && !records.length && batch.length > 1) { alone = true; continue; }
          let since = Date.now();
          for (const [i, record] of records) {
            if (batch[i]) this.inside.set(batch[i].path, insideDoc(batch[i], record));
            if (Date.now() - since > 4) { await cx.sleep(1); since = Date.now(); }
          }
          // No answer, or no room: don't ask for these forever.
          if (!records.length) for (const a of batch) this.inside.set(a.path, insideDoc(a));
          this.insideRev++;
          cx.notify();
        }
      } finally {
        this.searching = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  // Whether another file's text fits in memory, after letting go of other projects' when it doesn't.
  insideRoom(artifacts) {
    const size = () => { let n = 0; for (const doc of this.inside.values()) n += doc.text.length; return n; };
    if (size() < INSIDE_TOTAL_MAX) return true;
    const mine = new Set(artifacts.map((a) => a.path));
    for (const path of [...this.inside.keys()]) if (!mine.has(path)) this.inside.delete(path);
    return size() < INSIDE_TOTAL_MAX;
  }

  // Why a row matched, when only its file says so: that line of the file, with the words found in it brighter. Null otherwise.
  matchLine(r, t, lead) {
    const s = r.inside && insideSnippet(insideOf(this.inside, r.artifact), r.inside, lead);
    if (!s) return null;
    const part = (text) => div().flex_none().whitespace_nowrap().child(text);
    const line = h_flex().id(`m-match-${r.id}`).w_full().min_w(0).h(16).items_center().overflow_hidden().text_size(TEXT.label).text_color(t.dim)
      .accessibility_label(`Found in the file: ${s.before}${s.hit}${s.after}`)
      .when(Boolean(s.before), (el) => el.child(part(s.before)))
      .child(part(s.hit).font_medium().text_color(t.foreground))
      .when(Boolean(s.after), (el) => el.child(label(s.after).flex_1()));
    return s.code ? mono(line).text_size(TEXT.micro) : line;
  }

  // The project a terminal works in, or null: none, or a linked machine's terminal, whose projects are not this Mac's.
  projectOf(address) {
    if (!address || splitAddress(address).machine) return null;
    const term = terminals().find((x) => x.address === address), agent = agents().find((a) => a.address === address);
    return detectProject({
      label: typeof term?.labels?.project === "string" ? term.labels.project.trim() : "", spaceName: agent?.space_name ?? "",
      cwd: term?.cwd || (this.state?.terminal === address ? this.state.cwd : "") || "", projects: this.catalog ?? [], root: `${home()}/.projects`,
    });
  }

  // Follow the focused terminal's project (a shell's too); true when it changed. With the panel focused, the last one stays.
  followProject() {
    const terminal = focused()?.terminal || this.at.terminal || this.last || null;
    const slug = this.projectOf(terminal), moved = slug !== this.at.slug;
    this.at = { terminal, slug };
    // A tag, a selection or a half-pressed Remove of one project means nothing in the next.
    if (moved) { this.pui = { ...this.pui, tag: null, sel: null }; this.armed = null; }
    return moved;
  }

  projectName(slug) { return this.catalog.find((p) => p.slug === slug)?.name ?? slug; }

  // Every project's file, or one project's with the Press editions kept elsewhere.
  async readProjects(file, slug = null) {
    const r = await sh(slug ? READ_PROJECT_AND_PRESS : READ_PROJECTS, [`${home()}/.projects`, file, ...(slug ? [slug] : [])]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read ~/.projects.");
    return r.stdout;
  }

  // Read the index again. Asked for while a read is under way, it runs once more after it, so a change just made always shows.
  refreshProject(cx) {
    if (this.closed) return;
    this.projectReadAt = Date.now();
    if (this.readingProject) { this.readProjectAgain = true; return; }
    this.readingProject = true;
    cx.spawn(async (cx) => {
      try {
        do {
          this.readProjectAgain = false;
          await this.readProject(cx);
        } while (this.readProjectAgain && !this.closed);
      } catch { /* keep what is shown; the next tick reads again */ } finally { this.readingProject = false; }
    });
  }

  async readProject(cx) {
    if (Date.now() - this.catalogAt > CATALOG_MS) {
      this.catalog = parseCatalog(splitFiles(await this.readProjects("project.json")));
      this.catalogAt = Date.now();
    }
    this.followProject();
    const slug = this.at.slug, was = this.index;
    const raw = await this.readProjects("artifacts/index.json", slug);
    if (this.closed) return;
    // The terminal moved to another project meanwhile: that one is read instead.
    if (this.at.slug !== slug) { this.readProjectAgain = true; return; }
    const same = was.loaded && was.slug === slug && was.raw === raw;
    if (same && Date.now() - was.checkedAt < ON_DISK_MS) return;
    const { artifacts, problems } = same ? was : mergeIndexes(splitFiles(raw), slug);
    const checked = await this.onDisk(artifacts);
    if (this.closed) return;
    if (this.at.slug !== slug) { this.readProjectAgain = true; return; }
    if (was.slug !== slug) this.projectRows = this.projectPage();
    // From here the index itself says what is saved there (nexus may have removed something since).
    if (!same) for (const key of [...this.saved]) if (!slug || key.startsWith(`${slug}\n`)) this.saved.delete(key);
    this.index = { slug, loaded: true, raw, artifacts: checked, problems, checkedAt: Date.now() };
    // Before the next frame asks, so the first one drawn may already have its pictures.
    if (this.isVisible()) this.moreArtifacts(cx);
    cx.notify();
  }

  // `exists` in the index is from its last write, so ask the disk, and for each file's time and size (see thumbKey). What it
  // can't answer keeps the recorded value, and the last stamp read: losing it would look like an edit and reload an open page.
  async onDisk(artifacts) {
    const paths = [...new Set(artifacts.filter((a) => a.path).map((a) => a.path))], stamps = new Map();
    for (let i = 0; i < paths.length; i += 400) {
      const part = paths.slice(i, i + 400), r = await sh(DISK_STAMPS, part).catch(() => null);
      const [ok, ...got] = (r?.code === 0 ? r.stdout : "").split("\0");
      if (ok === "ok") part.forEach((p, j) => stamps.set(p, got[j] ?? ""));
    }
    const last = new Map(this.index.artifacts.filter((a) => a.path && a.stamp !== undefined).map((a) => [a.path, a.stamp]));
    return artifacts.map((a) => {
      const stamp = a.path ? stamps.get(a.path) ?? last.get(a.path) : undefined;
      return stamp === undefined || (a.exists === Boolean(stamp) && a.stamp === stamp) ? a : { ...a, exists: Boolean(stamp), stamp };
    });
  }

  // Another project's artifacts never show under this one's name. The Press editions about every project are here too, marked by
  // their own project; buildProjectRows shows them only under Press.
  projectArtifacts() { return this.index.slug === this.at.slug ? this.index.artifacts : NO_ARTIFACTS; }

  // The Project rows for the filters as they stand; rebuilt when the index or a filter changes, and each minute for the ages.
  projectView() {
    const artifacts = this.projectArtifacts(), rev = this.insideRev;
    const ui = this.pui, minute = Math.floor(Date.now() / 60000), m = this.projectMemo;
    if (m && m.artifacts === artifacts && m.ui === ui && m.minute === minute && m.rev === rev) return m.v;
    const base = buildProjectRows(artifacts, ui, Date.now(), this.inside, this.at.slug);
    const cur = base.rows.find((r) => r.id === ui.sel) ?? base.rows[0] ?? null;
    const v = { ...base, view: "project", cur, detail: cur, selId: cur?.id ?? null, empty: !base.rows.length };
    this.projectMemo = { artifacts, ui, minute, rev, v };
    return v;
  }

  // ---- the Calendar ----

  // The Project rows laid out by date. `entry` is the line the keyboard is on and `cur` its artifact, null on a fold.
  calendarView() {
    const base = this.projectView(), cal = this.cal, today = dayOf(Date.now()), m = this.calendarMemo, split = this.splitView();
    if (m && m.split === split && m.base === base && m.cal === cal && m.today === today) return m.v;
    const c = buildCalendar(base.rows, cal, { projectName: this.at.slug ? null : (slug) => this.projectName(slug), unfold: Boolean(this.pui.q.trim()),
      pressLine: this.pui.kind === "press" ? (r) => this.pressLine(r) : null });
    // A preview may have stepped on to another artifact since the line was chosen: the artifact wins.
    const at = c.entries.find((e) => e.id === cal.sel && (e.isHeader || e.row.id === base.selId));
    const selected = c.entries.find((e) => e.row && e.row.id === this.pui.sel);
    // The cursor may rest on a fold while the page stays open, even inside that fold.
    const detail = selected?.row ?? (c.inView.has(this.pui.sel) ? base.cur : c.entries.find((e) => e.row)?.row);
    const preferred = split ? detail : base.cur;
    const entry = at ?? (preferred && c.entries.find((e) => e.row === preferred)) ?? c.entries.find((e) => e.type !== "section") ?? c.entries[0] ?? null;
    const active = entry?.row && entry.row === detail ? entry : selected;
    const v = { ...base, cal: c, entry, detail, active, cur: entry?.row ?? null, selId: entry?.id ?? null };
    this.calendarMemo = { base, cal, today, split, v };
    return v;
  }

  // What the preview beside List or Calendar follows.
  splitRows() { return this.inCalendar() ? this.calendarView() : this.projectView(); }

  // Reconcile on render so disk refreshes and removals follow the same rules as filters and clicks.
  syncDetail(v, cx) {
    const old = this.previewItem, r = v.detail;
    // On a day made up entirely of bundles, reveal the first one unless the user closed it.
    const first = !r && v.cal?.entries.find((e) => e.type === "bundle" && this.cal.open[e.id] === undefined);
    if (!r && !old && !first) return;
    if (r && old?.id === r.id && (this.previewState?.kind === "plannotator" ||
      (old.gone === r.gone && old.path === r.path && old.url === r.url && old.artifact.stamp === r.artifact.stamp &&
       old.previewKind === r.previewKind && Boolean(this.previewState?.external) === this.isExternal(r)))) return;
    // GPUI forbids notify during render. Recheck the selection when the task runs.
    if (this.detailQueued) return;
    this.detailQueued = true;
    cx.timer.after(0, (cx) => {
      this.detailQueued = false;
      if (this.closed || !this.splitView() || this.previewItem !== old) return;
      if (first && this.splitRows() === v) {
        this.cal = { ...this.cal, open: { ...this.cal.open, [first.id]: true } };
      }
      const next = this.splitRows().detail;
      if (next) this.openPreview(next, cx);
      else this.closePreview(cx, false);
    });
  }

  // Herdr eases only later changes to an element: draw the first frame as it starts, then let it go.
  settle(step, cx) { cx.timer.after(16, (cx) => { if (this.closed) return; step(); cx.notify(); }); }

  // Another month, day or week: its list starts at the top. After a click it settles in from half strength, readable throughout.
  setCalendar(patch, cx) {
    this.cal = { ...this.cal, ...patch, sel: null };
    this.hoverCard = this.calReveal = null;
    if (!this.usingKeys) {
      const fade = this.calFade = { gen: this.calFade.gen + 1, dim: true };
      this.settle(() => { fade.dim = false; }, cx);
    }
    this.projectRows = this.projectPage();
    this.projectScroll?.scroll_to_item(0);
    cx.notify();
  }

  pickPeriod(pick, cx) { this.setCalendar(togglePick(this.cal, pick, this.calendarView().cal.month), cx); }
  turnMonth(by, cx) { this.setCalendar({ month: shiftMonth(this.calendarView().cal.month, by), pick: null }, cx); }
  showToday(cx) { const day = dayOf(Date.now()); this.setCalendar({ month: monthOf(day), pick: day }, cx); }

  foldEntry(e, cx) {
    this.cal = { ...this.cal, sel: e.id, open: { ...this.cal.open, [e.gid]: e.isClosed } };
    this.calReveal = null;
    // Opening shows where its lines came from; closing just closes.
    if (!this.usingKeys && e.type === "bundle" && e.isClosed && e.count <= CAL_REVEAL_MAX) {
      const reveal = this.calReveal = { gid: e.gid, shown: false };
      this.settle(() => { reveal.shown = true; }, cx);
      cx.timer.after(CAL_MOTION.duration + 60, (cx) => { if (!this.closed && this.calReveal === reveal) { this.calReveal = null; cx.notify(); } });
    }
    cx.notify();
  }

  pickEntry(e, cx, reveal = false) {
    if (!e) return;
    this.cal = { ...this.cal, sel: e.id };
    if (e.row) {
      if (this.splitView() && this.previewItem?.id !== e.row.id) this.openPreview(e.row, cx);
      else this.choose(e.row);
    }
    this.revealEntry(e.id, reveal);
    cx.notify();
  }

  revealEntry(id, scroll) {
    const i = this.calendarView().cal.entries.findIndex((e) => e.id === id);
    if (i < 0) return;
    if (i >= this.projectRows) this.projectRows = i + this.projectPage();
    if (scroll) this.projectScroll?.scroll_to_item(i);
  }

  // A click on a line: a section or bundle folds, an artifact opens.
  pressEntry(e, cx) {
    if (e.isHeader) { this.foldEntry(e, cx); return; }
    this.pickEntry(e, cx);
    if (!this.splitView()) {
      this.hoverCard = null; // the pointer never leaves the line when the preview takes the panel
      if (!e.row.gone) this.openPreview(e.row, cx);
    }
  }

  calendarKey(key, cx) {
    this.hoverCard = null; // the line the keys are on shows the actions, not the one under a resting pointer
    if (key === "<" || key === ">") { this.turnMonth(key === "<" ? -1 : 1, cx); return true; }
    const v = this.calendarView(), { entries, opened } = v.cal, move = stepKey(key, entries, v.selId, opened);
    if (move) {
      const e = entries.find((x) => x.id === (move.toggle ?? move.sel));
      if (move.toggle) this.foldEntry(e, cx);
      else this.pickEntry(e, cx, true);
      return true;
    }
    if (this.splitKey(key, v.cur, cx)) return true;
    if (!v.entry?.isHeader) return this.act(key, v.cur, cx);
    if (key !== "enter" && key !== "space") return false;
    this.foldEntry(v.entry, cx);
    return true;
  }

  // The keys for the preview beside the list, while the list has the keyboard. Enter goes into a web page.
  splitKey(key, r, cx) {
    if (!this.splitView() || !this.previewItem) return false;
    if (key === "[" || key === "]") return this.stepPreview(key === "[" ? -1 : 1, cx);
    if (key === "s") { this.togglePreviewSource(cx); return true; }
    if (key !== "enter" || !r || this.isExternal(r)) return false;
    if (this.previewState?.mode === "preview" && ["html", "url", "plannotator"].includes(this.previewState.kind)) this.browserFocus.focus();
    return true;
  }

  // Remember the row a preview or a click is on, in the scope it belongs to.
  choose(r) {
    if (r.artifact) this.pui = { ...this.pui, sel: r.id };
    else this.ui = pickRow(r, this.ui);
  }

  // One `nexus artifact` call at a time per target, then the index is read again. True when it worked.
  async nexus(key, args, problem, cx) {
    if (this.busy.has(key)) return false;
    this.busy.add(key);
    cx.notify();
    try {
      const r = await exec("nexus", args, { timeout: NEXUS_WAIT }).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      if (r.code !== 0) { notify({ title: problem, body: nexusError(r), level: "error" }); return false; }
      return true;
    } finally {
      this.busy.delete(key);
      if (!this.closed) { this.refreshProject(cx); cx.notify(); }
    }
  }

  // A preview keeps the row it was opened from; the index may have changed since.
  liveArtifact(r) {
    return this.index?.artifacts.find((a) => a.id === r.artifact.id && a.project === r.artifact.project) ?? r.artifact;
  }

  togglePin(r, cx) {
    const a = this.liveArtifact(r);
    cx.spawn((cx) => this.nexus(r.id, pinArgs(a), a.pinned ? "Couldn't unpin this artifact" : "Couldn't pin this artifact", cx));
  }

  // Off the list only: `nexus artifact rm` never touches the file. The first press asks, as its tags and pin go with it.
  removeArtifact(r, cx) {
    if (this.armed !== r.id) {
      this.armed = r.id;
      cx.notify();
      cx.timer.after(ARM_MS, (cx) => { if (!this.closed && this.armed === r.id) { this.armed = null; cx.notify(); } });
      return;
    }
    this.armed = null;
    cx.spawn(async (cx) => {
      if (await this.nexus(r.id, removeArgs(r.artifact), "Couldn't remove this artifact", cx)) this.saved.delete(targetKey(r.artifact.project, r.artifact));
    });
  }

  // A linked machine's files and projects are not this Mac's, so nothing of theirs can be saved here.
  canSave(r) { return canSaveRow(r) && !this.machineOf(r); }

  // The shown session's project. Every card asks on every frame, so the answer holds for a second.
  sessionProject() {
    const terminal = this.state?.terminal ?? null, m = this.sessionProjectMemo;
    if (m && m.terminal === terminal && m.catalog === this.catalog && Date.now() - m.at < 1000) return m.slug;
    const slug = this.projectOf(terminal);
    this.sessionProjectMemo = { terminal, catalog: this.catalog, at: Date.now(), slug };
    return slug;
  }

  isSaved(r) {
    const slug = this.sessionProject();
    if (!slug) return false;
    const artifacts = this.index?.artifacts;
    if (artifacts && this.savedMemo?.artifacts !== artifacts) this.savedMemo = { artifacts, keys: savedKeys(artifacts) };
    const key = targetKey(slug, r);
    return Boolean(this.saved?.has(key) || this.savedMemo?.keys.has(key));
  }

  // Save a session's file or link to the project its terminal works in.
  save(r, cx) {
    if (!this.canSave(r) || this.isSaved(r)) return;
    const slug = this.projectOf(this.state.terminal);
    if (!slug) {
      notify({ title: "No project to save to", body: "This terminal isn't in a project. Focus one that is, then save again.", level: "warning" });
      return;
    }
    const key = targetKey(slug, r);
    cx.spawn(async (cx) => {
      if (await this.nexus(key, addArgs(slug, r), "Couldn't save this artifact", cx)) { this.saved.add(key); cx.notify(); }
    });
  }

  // The rows behind a preview: what Prev and Next step through.
  shownRows() { return this.inCalendar() ? this.calendarView().cal.entries.flatMap((e) => e.row ?? []) : this.inProject() ? this.projectView().rows : this.view().rows; }

  pick(r, cx, reveal = false) {
    if (!r) return;
    if (r.artifact && this.splitView() && this.previewItem?.id !== r.id) this.openPreview(r, cx);
    else this.choose(r);
    if (r.artifact) {
      this.revealArtifact(r.id, reveal);
      cx.notify();
      return;
    }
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
    const child = rows.find((r) => r.parentId === gid) ?? rows.find((r) => !r.isHeader && r.gid === gid) ?? rows.find((r) => r.isHeader && r.gid === gid);
    if (child) this.ui = pickRow(child, this.ui);
    this.sync(cx, true);
  }

  // One of the Session scope's three views.
  setView(view, cx) {
    if (this.inProject()) {
      if (this.previewItem) this.closePreview(cx);
      this.scope = "session";
    }
    if (this.ui.view === "files" && view !== "files" && this.browser?.isPreviewOpen()) {
      this.browser.closePreview(cx);
    }
    this.ui = { ...this.ui, view };
    this.sync(cx, true);
    this.activeFocus()?.focus();
  }

  setCategory(category, cx) {
    this.ui = { ...this.ui, category };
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

  openDefault(absPath, on = this.machine()) {
    if (on) {
      return this.localCopy(absPath, on).then((local) => local
        ? macOpen(["--", local], { browser: isHtmlFile(absPath) })
        : Promise.reject(new Error(`Couldn't copy it from ${on}.`)))
        .catch(e => notify({ title: "Couldn't open this file", body: String(e), level: "error" }));
    }
    return macOpen(["--", absPath], { browser: isHtmlFile(absPath) })
      .catch(e => notify({ title: "Couldn't open this file", body: String(e), level: "error" }));
  }

  // ---- embedded live browser client (browserd.mjs) ----
  browserSend(msg) {
    const out = this.bOut;
    if (!out) return;
    const last = out.queue[out.queue.length - 1];
    if ((msg.t === "resize" && last?.t === "resize") || (msg.t === "mouse" && msg.type === "mouseMoved" && last?.t === "mouse" && last.type === "mouseMoved")) {
      out.queue[out.queue.length - 1] = msg;
    } else if (msg.t === "wheel" && last?.t === "wheel") {
      last.dx += msg.dx; last.dy += msg.dy; last.x = msg.x; last.y = msg.y;
    } else {
      out.queue.push(msg);
    }
    if (!out.writing) void this.browserFlush(out);
  }

  async browserFlush(out) {
    out.writing = true;
    try {
      while (this.bOut === out && out.queue.length) {
        await out.sock.write(JSON.stringify(out.queue.shift()) + "\n");
      }
    } catch {
      try { out.sock.close(); } catch { /* ignore */ }
    } finally {
      out.writing = false;
    }
  }

  scheduleBrowserInputFlush(cx) {
    if (this.bFlushScheduled) return;
    this.bFlushScheduled = true;
    cx.timer.after(16, () => {
      this.bFlushScheduled = false;
      if (this.closed) return;
      if (this.bPendingMove) { const m = this.bPendingMove; this.bPendingMove = null; this.browserSend(m); }
      if (this.bPendingWheel) { const w = this.bPendingWheel; this.bPendingWheel = null; this.browserSend(w); }
    });
  }

  async ensureBrowser(cx) {
    if (this.bSock && this.bOut) return true;
    if (this.bConnecting) return this.bConnecting;
    this.bConnecting = (async () => {
      this.bError = "";
      const connectWith = async (port, token) => {
        const sock = await net.connect("127.0.0.1", port);
        if (this.closed) { try { sock.close(); } catch { /* ignore */ } return false; }
        await sock.write(JSON.stringify({ t: "hello", token }) + "\n");
        this.bSock = sock;
        this.bOut = { sock, queue: [], writing: false };
        this.bStatus = "Loading page…";
        cx.spawn(async (cx) => this.browserReadLoop(sock, cx));
        return true;
      };
      try {
        // Fast path (~2ms, zero subprocess): connect directly if daemon is already warm.
        try {
          const [rawSt, rawTok] = await Promise.all([
            readTextFile(`${appHome()}/data/mentions-browser/state.json`).catch(() => null),
            readTextFile(`${appHome()}/data/mentions-browser/token`).catch(() => null),
          ]);
          const st = rawSt ? JSON.parse(rawSt) : null;
          const tok = (rawTok || "").trim();
          if (st?.port && st?.version === 9 && tok && await connectWith(st.port, tok)) return true;
        } catch { /* fall through to cold start */ }
        this.bStatus = "Starting browser…";
        cx.notify();
        const node = await resolveNodeBin();
        const script = `${appHome()}/${MOD}/browserd.mjs`;
        const res = await exec(node, [script, "--detach", "--app-home", appHome()], { timeout: 25000 });
        if (this.closed) return false;
        if (res.code !== 0) throw new Error((res.stderr || res.stdout || `exit ${res.code}`).trim());
        const info = parseJson(res.stdout.trim());
        return await connectWith(info.port, info.token);
      } catch (e) {
        if (!this.closed) {
          this.bError = String(e?.message ?? e);
          this.bStatus = "";
          this.bLoading = false;
          cx.notify();
        }
        return false;
      } finally {
        this.bConnecting = null;
      }
    })();
    return this.bConnecting;
  }

  async browserReadLoop(sock, cx) {
    let buf = "";
    try {
      for (;;) {
        const chunk = await sock.read(1 << 18).catch(() => null);
        if (!chunk || this.closed || this.bSock !== sock) return;
        buf += utf8(chunk);
        let i, any = false, newestFrame = null;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line) continue;
          let m;
          try { m = parseJson(line); } catch { continue; }
          if (m.t === "ping" || m.t === "hello") continue;
          any = true;
          if (m.t === "frame") newestFrame = m;
          else this.onBrowserMsg(m, cx);
        }
        if (newestFrame) this.onBrowserMsg(newestFrame, cx);
        if (any && !this.closed) cx.notify();
      }
    } finally {
      if (this.bSock === sock) {
        this.bSock = null;
        this.bOut = null;
        this.bLoading = false;
        try { sock.close(); } catch { /* ignore */ }
      }
    }
  }

  promoteBrowserFrame() {
    if (!this.bIncoming) return;
    this.bFrames.push(this.bIncoming);
    this.bIncoming = null;
    while (this.bFrames.length > BROWSER_STACK) this.bFrames.shift();
  }

  onBrowserMsg(m, cx) {
    switch (m.t) {
      case "frame": {
        const f = { file: m.file, w: m.w, h: m.h };
        if (this.bIncoming) this.promoteBrowserFrame();
        this.bIncoming = f;
        this.bStatus = "";
        cx.timer.after(BROWSER_PROMOTE_MS, (cx) => {
          if (!this.closed && this.bIncoming === f) { this.promoteBrowserFrame(); cx.notify(); }
        });
        break;
      }
      case "nav":
        this.bNav = { url: m.url || this.bNav.url, title: m.title || this.bNav.title, canBack: Boolean(m.canBack), canForward: Boolean(m.canForward) };
        break;
      case "loading":
        this.bLoading = Boolean(m.on);
        break;
      case "cursor":
        this.bCursor = m.cursor || "default";
        break;
      case "copied":
        if (m.text) cx.write_to_clipboard(m.text);
        break;
      case "dialog":
        this.bDialog = m;
        if (m.kind === "prompt") { this.dialogInput.set_value(m.value || ""); this.dialogInput.focus(); }
        break;
      case "dialog_closed":
        this.bDialog = null;
        break;
      case "error":
        this.bError = m.message || "Browser error";
        this.bLoading = false;
        break;
      case "status":
        this.bStatus = m.status || "";
        break;
    }
  }

  browserOpen(url, cx) {
    const request = this.browserRequest = { start: null, sent: false };
    this.bFrames = [];
    this.bIncoming = null;
    this.bDialog = null;
    this.bError = "";
    this.bLoading = true;
    this.bNav = { url, title: "", canBack: false, canForward: false };
    cx.notify();
    const start = (cx) => cx.spawn(async (cx) => {
      if (this.closed || this.browserRequest !== request) return;
      const ok = await this.ensureBrowser(cx);
      if (!ok || this.closed || this.browserRequest !== request) return;
      const size = {
        w: this.bCssSize.w,
        h: this.bCssSize.h,
        physW: Math.round(this.bRawSize.width || this.bCssSize.w),
        physH: Math.round(this.bRawSize.height || this.bCssSize.h),
      };
      request.sent = true;
      this.browserSend({ t: "open", url, size, zoom: this.bZoom, scheme: themeScheme(theme()) });
    });
    if (!this.splitView()) { start(cx); return; }
    // First mount waits for the viewport, not a guessed panel size. An unchanged viewport
    // (e.g. retry) may not issue another size event, so reuse its measurement after a beat.
    const keys = this.usingKeys;
    request.start = (cx) => {
      if (!request.start || this.browserRequest !== request) return;
      request.start = null;
      if (keys) cx.timer.after(100, start);
      else start(cx);
    };
    cx.timer.after(100, (cx) => request.start?.(cx));
  }

  setBrowserZoom(next, cx) {
    const z = Math.max(0.4, Math.min(1.5, Number(next.toFixed(2))));
    if (Math.abs(z - this.bZoom) < 0.01) return;
    this.bZoom = z;
    this.browserSend({ t: "zoom", zoom: z });
    cx.notify();
  }

  cycleBrowserZoom(cx) {
    const idx = BROWSER_ZOOM_STEPS.findIndex((s) => Math.abs(s - this.bZoom) < 0.03);
    const next = BROWSER_ZOOM_STEPS[(idx + 1) % BROWSER_ZOOM_STEPS.length];
    this.setBrowserZoom(next, cx);
  }

  browserPause() {
    const pending = this.browserRequest && !this.browserRequest.sent;
    this.browserRequest = null;
    this.bPendingMove = null;
    this.bPendingWheel = null;
    this.bButtons = 0;
    this.bDialog = null;
    this.bLoading = false;
    if (!pending) this.browserSend({ t: "pause" });
  }

  // ---- native macOS audio player client (audiod.mjs) ----
  audioSend(msg) {
    const out = this.aOut;
    if (!out) return;
    const last = out.queue[out.queue.length - 1];
    if (msg.t === "seek" && last?.t === "seek") out.queue[out.queue.length - 1] = msg;
    else out.queue.push(msg);
    if (!out.writing) void this.audioFlush(out);
  }

  async audioFlush(out) {
    out.writing = true;
    try {
      while (this.aOut === out && out.queue.length) {
        await out.sock.write(JSON.stringify(out.queue.shift()) + "\n");
      }
    } catch {
      try { out.sock.close(); } catch { /* ignore */ }
    } finally {
      out.writing = false;
    }
  }

  async ensureAudio(cx) {
    if (this.aSock && this.aOut) return true;
    if (this.aConnecting) return this.aConnecting;
    this.aConnecting = (async () => {
      const connectWith = async (port, token) => {
        const sock = await net.connect("127.0.0.1", port);
        if (this.closed) { try { sock.close(); } catch { /* ignore */ } return false; }
        await sock.write(JSON.stringify({ t: "auth", token }) + "\n");
        this.aSock = sock;
        this.aOut = { sock, queue: [], writing: false };
        cx.spawn(async (cx) => this.audioReadLoop(sock, cx));
        return true;
      };
      try {
        try {
          const [rawSt, rawTok] = await Promise.all([
            readTextFile(`${appHome()}/data/mentions-audio/state.json`).catch(() => null),
            readTextFile(`${appHome()}/data/mentions-audio/token`).catch(() => null),
          ]);
          const st = rawSt ? JSON.parse(rawSt) : null;
          const tok = (rawTok || "").trim();
          if (st?.port && st?.version === 1 && tok && await connectWith(st.port, tok)) return true;
        } catch { /* fall through to cold start */ }
        const node = await resolveNodeBin();
        const script = `${appHome()}/${MOD}/audiod.mjs`;
        const res = await exec(node, [script, "--detach", "--app-home", appHome()], { timeout: 15000 });
        if (this.closed) return false;
        if (res.code !== 0) throw new Error((res.stderr || res.stdout || `exit ${res.code}`).trim());
        const info = parseJson(res.stdout.trim());
        if (!info?.ok || !info.port || !info.token) throw new Error(info?.error || "Audio daemon did not start.");
        return await connectWith(info.port, info.token);
      } catch (e) {
        this.aLastError = String(e?.message ?? e);
        return false;
      } finally {
        this.aConnecting = null;
      }
    })();
    return this.aConnecting;
  }

  async audioReadLoop(sock, cx) {
    let buf = "";
    try {
      for (;;) {
        const chunk = await sock.read(1 << 16).catch(() => null);
        if (!chunk || this.closed || this.aSock !== sock) return;
        buf += utf8(chunk);
        let i, any = false;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line) continue;
          let m;
          try { m = parseJson(line); } catch { continue; }
          if (m.t === "authed") continue;
          any = true;
          this.onAudioMsg(m);
        }
        if (any && !this.closed) cx.notify();
      }
    } finally {
      if (this.aSock === sock) {
        this.aSock = null;
        this.aOut = null;
        try { sock.close(); } catch { /* ignore */ }
      }
    }
  }

  onAudioMsg(m) {
    if (this.previewState?.kind !== "audio") return;
    const cur = this.previewState.audio;
    if (!cur) return;
    if (m.t === "error") {
      if (m.path && m.path !== cur.path) return;
      this.previewState = { ...this.previewState, loading: false, error: m.message || "Couldn't play this audio file." };
      return;
    }
    if (m.t === "state") {
      if (m.path && m.path !== cur.path) return;
      const vol = Number.isFinite(Number(m.volume)) ? Number(m.volume) : cur.volume;
      this.previewState = {
        ...this.previewState,
        loading: false,
        audio: {
          ...cur,
          ready: true,
          playing: Boolean(m.playing),
          time: Number(m.time) || 0,
          duration: Number(m.duration) || cur.duration || 0,
          rate: Number(m.rate) || cur.rate || 1,
          volume: vol,
          muted: vol <= 0.001,
          ended: Boolean(m.ended),
        },
      };
    }
  }

  audioStop() {
    this.audioSend({ t: "stop" });
  }

  audioClose() {
    this.audioStop();
    try { this.aSock?.close(); } catch { /* ignore */ }
    this.aSock = null;
    this.aOut = null;
  }

  audioToggle(cx) {
    const a = this.previewState?.kind === "audio" ? this.previewState.audio : null;
    if (!a) return;
    this.audioSend({ t: "toggle" });
    this.previewState = { ...this.previewState, audio: { ...a, playing: !a.playing, ended: false } };
    cx?.notify?.();
  }

  audioSeek(seconds, cx) {
    const a = this.previewState?.kind === "audio" ? this.previewState.audio : null;
    if (!a || !(a.duration > 0)) return;
    const t = Math.max(0, Math.min(a.duration, Number(seconds) || 0));
    this.audioSend({ t: "seek", time: t });
    this.previewState = { ...this.previewState, audio: { ...a, time: t, ended: false } };
    cx?.notify?.();
  }

  audioSkip(delta, cx) {
    const a = this.previewState?.kind === "audio" ? this.previewState.audio : null;
    if (!a || !(a.duration > 0)) return;
    this.audioSeek((a.time || 0) + delta, cx);
  }

  audioCycleRate(cx) {
    const a = this.previewState?.kind === "audio" ? this.previewState.audio : null;
    if (!a) return;
    const rate = nextAudioRate(a.rate);
    this.audioSend({ t: "rate", rate });
    this.previewState = { ...this.previewState, audio: { ...a, rate } };
    cx?.notify?.();
  }

  audioToggleMute(cx) {
    const a = this.previewState?.kind === "audio" ? this.previewState.audio : null;
    if (!a) return;
    const muted = !a.muted;
    const volume = muted ? 0 : 1;
    this.audioSend({ t: "volume", volume });
    this.previewState = { ...this.previewState, audio: { ...a, muted, volume } };
    cx?.notify?.();
  }

  browserPoint(e) {
    const p = e.local_position;
    if (!p) return null;
    const bw = e.bounds?.width || this.bRawSize.width || 1;
    const bh = e.bounds?.height || this.bRawSize.height || 1;
    const frame = this.bFrames[this.bFrames.length - 1] || this.bIncoming;
    const cw = frame?.w || Math.round((this.bCssSize.w || 460) / (this.bZoom || 1));
    const ch = frame?.h || Math.round((this.bCssSize.h || 600) / (this.bZoom || 1));
    const x = Math.max(0, Math.min(cw - 1, Math.round((p.x * cw) / bw)));
    const y = Math.max(0, Math.min(ch - 1, Math.round((p.y * ch) / bh)));
    return { x, y };
  }

  browserMouse(type, e, cx, button = "none") {
    if (this.bDialog) return;
    const pt = this.browserPoint(e) || (type === "mouseReleased" ? this.bLastPos : null);
    if (!pt) return;
    this.bLastPos = pt;
    if (type === "mousePressed") this.bButtons |= button === "right" ? 2 : 1;
    if (type === "mouseReleased") this.bButtons &= ~(button === "right" ? 2 : 1);
    const ev = {
      t: "mouse", type, x: pt.x, y: pt.y,
      button: button !== "none" ? button : (this.bButtons & 1 ? "left" : "none"),
      buttons: this.bButtons,
      clickCount: type === "mouseMoved" ? 0 : (e.click_count || 1),
      modifiers: browserMods(e.modifiers),
    };
    if (type === "mouseMoved") {
      this.bPendingMove = ev;
      this.scheduleBrowserInputFlush(cx);
      if (!this.bButtons) {
        const now = Date.now();
        if (now - this.bLastCursorAt > 200) {
          this.bLastCursorAt = now;
          this.browserSend({ t: "cursor", x: pt.x, y: pt.y });
        }
      }
    } else {
      if (this.bPendingMove) { this.browserSend(this.bPendingMove); this.bPendingMove = null; }
      this.browserSend(ev);
    }
  }

  browserWheel(e, cx) {
    if (this.bDialog) return;
    const pt = this.browserPoint(e);
    if (!pt) return;
    const z = (Number(settings()?.zoom) || 1) * (this.bZoom || 1);
    const dx = -(e.delta?.x ?? 0) / z;
    const dy = -(e.delta?.y ?? 0) / z;
    if (this.bPendingWheel) {
      this.bPendingWheel.dx += dx;
      this.bPendingWheel.dy += dy;
      this.bPendingWheel.x = pt.x;
      this.bPendingWheel.y = pt.y;
    } else {
      this.bPendingWheel = { t: "wheel", x: pt.x, y: pt.y, dx, dy, modifiers: browserMods(e.modifiers) };
    }
    this.scheduleBrowserInputFlush(cx);
  }

  sendBrowserNamedKey(name, mods) {
    const spec = BROWSER_KEYS[name];
    if (!spec) return;
    const [key, code, vk] = spec;
    this.browserSend({ t: "key", event: { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers: mods } });
    if (key === "Enter") this.browserSend({ t: "key", event: { type: "char", text: "\r", key, code, windowsVirtualKeyCode: vk, modifiers: mods } });
    else if (key === " " && !(mods & 6)) this.browserSend({ t: "key", event: { type: "char", text: " ", key, code, windowsVirtualKeyCode: vk, modifiers: mods } });
    this.browserSend({ t: "key", event: { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers: mods } });
  }

  browserClaimed(chord, cx) {
    const parts = chord.split("-"), name = parts.pop();
    if (this.bDialog && name === "enter") { this.answerBrowserDialog(true); cx.notify(); return; }
    if (parts.includes("alt") && (name === "left" || name === "right")) {
      this.browserSend({ t: name === "left" ? "back" : "forward" });
      return;
    }
    const mods = (parts.includes("alt") ? 1 : 0) | (parts.includes("ctrl") ? 2 : 0) | (parts.includes("shift") ? 8 : 0);
    this.sendBrowserNamedKey(name, mods);
  }

  browserKey(e, cx) {
    if (e.key === "escape") {
      if (this.bDialog) { this.answerBrowserDialog(false); cx.notify(); return true; }
      if (this.splitView() && this.previewState?.kind !== "plannotator") this.listFocus.focus();
      else this.closePreview(cx);
      return true;
    }
    if (this.bDialog) return true;
    const m = e.modifiers ?? {}, mods = browserMods(m), ctl = Boolean(m.control || m.platform), k = e.key;
    if ((ctl && k === "r") || k === "f5") { this.browserSend({ t: "reload" }); return true; }
    if (ctl && (k === "-" || k === "_")) { this.setBrowserZoom(this.bZoom - 0.15, cx); return true; }
    if (ctl && (k === "=" || k === "+")) { this.setBrowserZoom(this.bZoom + 0.15, cx); return true; }
    if (ctl && k === "0") { this.setBrowserZoom(1, cx); return true; }
    if (m.alt && !ctl && k === "left") { this.browserSend({ t: "back" }); return true; }
    if (m.alt && !ctl && k === "right") { this.browserSend({ t: "forward" }); return true; }
    if (ctl && k === "v") { const text = cx.read_from_clipboard(); if (text) this.browserSend({ t: "text", text }); return true; }
    if (ctl && BROWSER_EDIT[k]) {
      const vk = k.toUpperCase().charCodeAt(0);
      const base = { key: k, code: "Key" + k.toUpperCase(), windowsVirtualKeyCode: vk, modifiers: mods };
      this.browserSend({ t: "key", event: { ...base, type: "rawKeyDown", commands: [BROWSER_EDIT[k]] } });
      this.browserSend({ t: "key", event: { ...base, type: "keyUp" } });
      if (k === "c" || k === "x") this.browserSend({ t: "copy" });
      return true;
    }
    // Let all other Cmd/Ctrl chords (Cmd+1/2/3, Cmd+B, Cmd+K, Cmd+W, Cmd+T, Ctrl+Tab, etc.) bubble to Herdr.
    if (ctl) return false;
    if (BROWSER_KEYS[k]) { this.sendBrowserNamedKey(k, mods); return true; }
    if (e.key_char) { this.browserSend({ t: "text", text: e.key_char }); return true; }
    return false;
  }

  answerBrowserDialog(accept) {
    if (!this.bDialog) return;
    this.browserSend({ t: "dialog", accept, ...(this.bDialog.kind === "prompt" && accept ? { text: this.dialogInput.value() } : {}) });
    this.bDialog = null;
    this.browserFocus?.focus();
  }

  // A card's picture, when it shows this very file.
  thumbOf(r) { return this.qlThumbs?.get(this.thumbKey(r)) ?? null; }

  openPreview(r, cx) {
    if (!r || r.isHeader) return;
    const split = this.splitView(), external = this.isExternal(r);
    if (external && !split) { this.openExternally(r.url); return; }
    this.bPausedForHide = false;
    this.choose(r);
    const seq = ++this.previewSeq;
    const kind = r.previewKind ?? previewKind(r);
    this.releasePreviewState();
    const on = this.previewOn = this.machineOf(r);
    this.previewItem = r;
    const liveWeb = kind === "html" || kind === "url";
    this.previewState = { loading: !liveWeb, kind, mode: "preview", text: null, editor: null, error: null, qlLarge: this.thumbOf(r), audio: null };
    if (split) {
      if (this.browserRequest) this.browserPause();
      if (external || r.gone) {
        this.previewState = { kind: "unavailable", loading: false, external, error: external ? null : "This file is no longer on disk." };
        cx.notify();
        return;
      }
    } else if (liveWeb) this.browserFocus?.focus();
    else { this.browserPause(); this.activeFocus()?.focus(); }
    cx.notify();
    if (liveWeb) {
      if (r.isUrl || !on) this.browserOpen(r.isUrl ? r.url : fileUrl(r.path), cx);
      else {
        // A remote page shows from its local copy (its own relative files stay on the linked machine).
        cx.spawn(async (cx) => {
          const local = await this.localCopy(r.path, on);
          if (this.closed || this.previewSeq !== seq) return;
          if (local) this.browserOpen(fileUrl(local), cx);
          else { this.previewState = { ...this.previewState, kind: "text", mode: "preview", loading: false, error: "This file is no longer on disk." }; cx.notify(); }
        });
      }
      if (kind === "html" && r.path) {
        cx.spawn(async (cx) => {
          const text = await readTextFile(r.path, { on }).catch(() => null);
          if (this.closed || this.previewSeq !== seq) return;
          this.previewState = { ...this.previewState, text };
          cx.notify();
        });
      }
      return;
    }
    cx.spawn(async (cx) => {
      if (kind === "audio") {
        const local = await this.localCopy(r.path, on);
        const exists = local && (on || (await sh('[ -f "$1" ] && printf ok', [local])).stdout.trim() === "ok");
        if (this.closed || this.previewSeq !== seq) return;
        if (!exists) {
          this.previewState = { ...this.previewState, loading: false, error: "This file is no longer on disk." };
          cx.notify();
          return;
        }
        this.previewState = {
          ...this.previewState,
          loading: false,
          audio: { path: local, ready: false, playing: false, time: 0, duration: 0, rate: 1, volume: 1, muted: false, ended: false },
        };
        cx.notify();
        const ok = await this.ensureAudio(cx);
        if (this.closed || this.previewSeq !== seq) return;
        if (!ok) {
          this.previewState = { ...this.previewState, loading: false, error: this.aLastError || "Couldn't start audio player." };
          cx.notify();
          return;
        }
        this.audioSend({ t: "load", path: local, autoplay: false });
        return;
      }
      if (kind === "image") {
        if (r.path) await this.ensureCachedImage(r.path, baseName(r.path), on, this.imageKey(r));
        if (this.closed || this.previewSeq !== seq) return;
        this.previewState = { ...this.previewState, loading: false, error: this.cached.has(this.imageKey(r)) ? null : "Image preview unavailable." };
        cx.notify();
        return;
      }
      if (kind === "markdown" || kind === "text") {
        let text = null, error = null;
        try { text = await readTextFile(r.path, { on }); }
        catch (e) { error = readProblemMessage(e); }
        if (this.closed || this.previewSeq !== seq) return;
        if (text === null && !error) error = "This file is no longer on disk.";
        const editor = !error && kind === "text" ? makeReadonlyEditor(baseName(r.path ?? r.name), text, theme()) : null;
        this.previewState = { ...this.previewState, loading: false, text, editor, error };
        cx.notify();
        return;
      }
      // video or pdf
      const ql = await this.generateQuickLook(r.path, 1024, false, on);
      if (this.closed || this.previewSeq !== seq) return;
      this.previewState = { ...this.previewState, loading: false, qlLarge: ql || this.previewState.qlLarge };
      cx.notify();
    });
  }

  openPlannotator(r, cx) {
    if (!r || r.isHeader || !this.canAnnotate(r)) return;
    this.bPausedForHide = false;
    this.choose(r);
    const seq = ++this.previewSeq;
    const terminal = this.state.terminal || this.last || "";
    const agentTitle = this.state.title || AGENTS[this.state.agent]?.label || "agent";
    // Read together, before any wait: either can change while the copy is made.
    const on = this.machineOf(r), away = isRemoteTerminal(terminal);
    const cwd = on || away ? "" : (this.state.cwd || this.state.data?.cwd || "");
    this.releasePreviewState();
    this.previewOn = on;
    this.previewItem = r;
    const plannotator = { id: null, pid: null, url: null, stateFile: null, terminal, agentTitle, detached: false, stopped: false };
    this.previewState = { loading: true, kind: "plannotator", mode: "preview", plannotator, text: null, editor: null, error: null };
    if (this.splitView() && this.browserRequest) this.browserPause();
    this.browserFocus?.focus();
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        let target = r.isUrl ? r.url : r.path;
        if (!r.isUrl && on) {
          target = await this.localCopy(r.path, on);
          if (this.closed || this.previewSeq !== seq) return;
          if (!target) {
            this.previewState = { ...this.previewState, loading: false, error: "This file is no longer on disk." };
            cx.notify();
            return;
          }
        }
        const scriptPath = `${appHome()}/${MOD}/fb/plannotator-session.mjs`;
        const data = await startPlannotatorSession({
          scriptPath,
          target,
          title: r.name,
          terminal,
          cwd,
          appHomeDir: appHome(),
          // With the file or the agent on another machine, the notes give the file's own name, never a path on this Mac.
          // A URL is always named as it is; "" only has the rest of the notes cleaned.
          ...(away || (on && !r.isUrl) ? { feedbackLabel: r.isUrl ? "" : remoteFeedbackLabel(r.path) } : {}),
        });
        if (this.closed || this.previewSeq !== seq) {
          if (data?.stateFile || data?.pid) this.stopPlannotator({ stateFile: data.stateFile, pid: data.pid, detached: false, stopped: false });
          return;
        }
        if (!data?.ok || !data.url) {
          const errMsg = data?.error || "Plannotator failed.";
          this.previewState = { ...this.previewState, loading: false, error: errMsg };
          cx.notify();
          return;
        }
        Object.assign(plannotator, { id: data.id, pid: data.pid, url: data.url, stateFile: data.stateFile });
        this.previewState = { ...this.previewState, loading: false, plannotator };
        this.browserOpen(data.url, cx);
        this.pollPlannotator(seq, data.stateFile, agentTitle, r.name, cx);
      } catch (err) {
        if (this.closed || this.previewSeq !== seq) return;
        this.previewState = { ...this.previewState, loading: false, error: String(err?.message ?? err) };
        cx.notify();
      }
    });
  }

  pollPlannotator(seq, stateFile, agentTitle, fileName, cx) {
    if (!stateFile) return;
    const tick = () => {
      if (this.closed || this.previewSeq !== seq || this.previewState?.kind !== "plannotator") return;
      cx.spawn(async (cx) => {
        const raw = await readTextFile(stateFile).catch(() => null);
        if (this.closed || this.previewSeq !== seq || this.previewState?.kind !== "plannotator") return;
        if (raw) {
          let st = null;
          try { st = parseJson(raw); } catch { /* ignore */ }
          if (st?.status === "done") {
            if (this.previewState?.plannotator) this.previewState.plannotator.stopped = true;
            sh('rm -f "$1"', [stateFile]).catch(() => {});
            if (st.shouldSend) {
              if (st.sent) notify({ title: "Annotations sent", body: `Delivered feedback on ${fileName} to ${agentTitle}`, level: "success" });
              else if (!st.terminal) notify({ title: "Annotations finished", body: "No connected agent terminal to receive feedback.", level: "warning" });
              else notify({ title: "Couldn't deliver annotations", body: st.sendError || "hc send failed", level: "error" });
            } else if (st.decision === "approved") {
              notify({ title: "Approved in Plannotator", body: fileName, level: "info" });
            }
            this.closePreview(cx);
            return;
          }
          if (st?.status === "error") {
            if (this.previewState?.plannotator) this.previewState.plannotator.stopped = true;
            sh('rm -f "$1"', [stateFile]).catch(() => {});
            this.browserPause();
            this.previewState = { ...this.previewState, loading: false, error: st.error || "Plannotator exited with an error." };
            cx.notify();
            return;
          }
        }
        cx.timer.after(600, () => tick());
      });
    };
    cx.timer.after(600, () => tick());
  }

  closePreview(cx, focus = true) {
    ++this.previewSeq;
    this.bPausedForHide = false;
    this.browserPause();
    this.releasePreviewState();
    this.previewItem = null;
    this.previewState = null;
    if (this.inFiles() && this.browser?.isPreviewOpen()) {
      this.browser.closePreview(cx);
      return;
    }
    if (focus) this.activeFocus()?.focus();
    cx.notify();
  }

  togglePreviewSource(cx) {
    const st = this.previewState, r = this.previewItem;
    if (!st || !r || st.text == null) return;
    const next = st.mode === "source" ? "preview" : "source";
    if (next === "source" && !st.editor) st.editor = makeReadonlyEditor(baseName(r.path ?? r.name), st.text, theme());
    this.previewState = { ...st, mode: next };
    if (st.kind === "html") {
      if (next === "source") { this.browserPause(); this.activeFocus()?.focus(); }
      else {
        this.browserFocus?.focus();
        const on = this.machineOf(r);
        if (!on) this.browserOpen(fileUrl(r.path), cx);
        else this.localCopy(r.path, on).then((local) => { if (local && !this.closed) this.browserOpen(fileUrl(local), cx); });
      }
    }
    cx.notify();
  }

  // Prev/Next in the preview: the screen behind it (its filter and category as they stand), only files of the opened
  // file's kind, in screen order. Sign-in links and gone files have no inline preview, so they are skipped.
  previewNav() {
    const r = this.previewItem;
    if (!r || this.previewState?.kind === "plannotator") return null;
    const inFiles = this.inFiles() && this.browser?.isPreviewOpen();
    return previewSequence(inFiles ? this.browser.rows : this.shownRows(), r, { skip: (it) => this.isExternal(it) });
  }

  stepPreview(delta, cx) {
    const nav = this.previewNav();
    const target = delta < 0 ? nav?.prev : nav?.next;
    if (!target) return false;
    if (this.inFiles() && this.browser?.isPreviewOpen()) this.browser.openPreview(target.id, cx);
    else if (this.splitView() && !this.inCalendar()) this.pick(target, cx, true);
    else if (this.splitView()) this.pickEntry(this.calendarView().cal.entries.find((e) => e.row?.id === target.id), cx, true);
    else this.openPreview(target, cx);
    return true;
  }

  act(key, r, cx) {
    if (!r) return false;
    if (r.isHeader) {
      if (key !== "enter" && key !== "space") return false;
      this.toggle(r.gid, cx);
      return true;
    }
    if (r.artifact && key === "p") { this.togglePin(r, cx); return true; }
    if (r.artifact && r.gone && ["enter", "o", "e"].includes(key)) return true; // nothing on disk to open
    if (r.artifact && key === "x") { this.removeArtifact(r, cx); return true; }
    if (key === "s" && this.canSave(r)) { this.save(r, cx); return true; }
    if (key === "enter" || key === "p") {
      if (this.isExternal(r)) this.openExternally(r.url);
      else this.openPreview(r, cx);
    } else if (key === "a" && this.canAnnotate(r) && !(r.artifact && r.gone)) this.openPlannotator(r, cx);
    else if (key === "e" && !r.isUrl && !r.isImg && previewKind(r) !== "audio" && !this.machineOf(r)) this.nvim(r); // Neovim opens on this Mac only
    else if (key === "o") {
      if (r.isUrl) this.openExternally(r.url);
      else this.openDefault(r.path, this.machineOf(r));
    } else if (key === "y") {
      cx.write_to_clipboard(r.url ?? r.path);
      const seq = ++this.copiedSeq;
      this.copied = true;
      cx.notify();
      cx.timer.after(1200, (cx) => { if (!this.closed && this.copiedSeq === seq) { this.copied = false; cx.notify(); } });
    } else return false;
    return true;
  }

  key(key, cx) {
    if (this.inFiles() && this.browser && this.browser.roots.length > 0) {
      return this.browser.key(key, cx);
    }
    if (this.previewItem && !this.splitView()) {
      if (key === "escape" || key === "backspace" || key === "Backspace") { this.closePreview(cx); return true; }
      if (key === "[") { this.stepPreview(-1, cx); return true; }
      if (key === "]") { this.stepPreview(1, cx); return true; }
      if (key === "s") { this.togglePreviewSource(cx); return true; }
      if (key === "o") {
        if (this.previewItem.isUrl) this.openExternally(this.previewItem.url);
        else this.openDefault(this.previewItem.path, this.machineOf(this.previewItem));
        return true;
      }
      if (key === "e" && !this.previewItem.isUrl && !this.previewItem.isImg && this.previewState?.kind !== "audio" && !this.machineOf(this.previewItem)) { this.nvim(this.previewItem); return true; }
      if (key === "y") return this.act("y", this.previewItem, cx);
      if (this.previewState?.kind === "audio" && !this.previewState.error) {
        if (key === "space" || key === " ") { this.audioToggle(cx); return true; }
        if (key === "left" || key === "h") { this.audioSkip(-5, cx); return true; }
        if (key === "right" || key === "l") { this.audioSkip(5, cx); return true; }
        if (key === "m") { this.audioToggleMute(cx); return true; }
        if (key === "r") { this.audioCycleRate(cx); return true; }
      }
      if (key === "left") { this.stepPreview(-1, cx); return true; }
      if (key === "right") { this.stepPreview(1, cx); return true; }
      if (key === "a" && this.previewState?.kind !== "plannotator" && this.canAnnotate(this.previewItem)) { this.openPlannotator(this.previewItem, cx); return true; }
      return false;
    }
    if (this.settingsDlg) {
      if (key === "escape") this.closeSettings(cx);
      return true;
    }
    if (key === "/") { (this.inProject() ? this.projectInput : this.filterInput).focus(); return true; }
    if (key === "escape") { this.back(); return true; }
    if (key === "0") { this.setScope("project", cx); return true; }
    if (key === "1") { this.setView("artifacts", cx); return true; }
    if (key === "2" || key === "t") { this.setView("turn", cx); return true; }
    if (key === "3" || key === "f" || key === "r") { this.setView("files", cx); return true; }
    if (this.inProject()) {
      if (key === "v") { this.setProjectLayout(nextLayout(this.projectLayout).key, cx); return true; }
      if (key === "c") { this.setProjectLayout("calendar", cx); return true; }
      if (key === "i") { this.setProjectUI({ audience: this.pui.audience === "all" ? "user" : "all" }, cx); return true; }
      if (this.inCalendar()) return this.calendarKey(key, cx);
      const v = this.projectView();
      if (this.splitView()) this.hoverCard = null; // as in calendarKey
      if (this.splitKey(key, v.cur, cx)) return true; // first: [ and ] step the list too, but only here do they keep to one kind
      const move = stepKey(key, v.rows, v.selId);
      if (!move) return this.act(key, v.cur, cx);
      this.pick(v.rows.find((r) => r.id === move.sel), cx, true);
      return true;
    }
    const v = this.view(), move = stepKey(key, v.rows, v.selId, this.ui.opened, Boolean(this.ui.q.trim()));
    if (!move) return this.act(key, v.cur, cx);
    if (move.toggle) this.toggle(move.toggle, cx);
    else if (move.expand) this.expand(move.expand, cx);
    else this.pick(v.rows.find(r => r.id === move.sel), cx, true);
    return true;
  }

  // Key bindings and scripts name these: the view-* ones are from before there were scopes, and open the Session scope.
  command(c, cx) {
    if (c === "scope-project" || c === "scope-session") this.setScope(c.slice(6), cx);
    else if (this.inProject() && c.startsWith("filter:")) {
      this.projectInput.set_value(c.slice(7));
      this.setProjectUI({ q: c.slice(7) }, cx);
    } else if (c.startsWith("kind:")) {
      this.setScope("project", cx);
      this.setProjectUI({ kind: c.slice(5) }, cx);
    } else if (/^calendar:\d{4}-(\d{2}-\d{2}|W\d{2})$/.test(c)) {
      // As a click on that day or week.
      this.setScope("project", cx);
      this.setProjectLayout("calendar", cx);
      this.pickPeriod(c.slice(9), cx);
    } else if (this.inCalendar() && /^select:\d+$/.test(c)) this.pickEntry(this.calendarView().cal.entries[Number(c.slice(7))], cx, true);
    else if (this.inProject() && /^select:\d+$/.test(c)) this.pick(this.projectView().rows[Number(c.slice(7))], cx, true);
    else if (c === "view-turn" || c === "view-files" || c === "view-root" || c === "view-artifacts") {
      this.setView(c === "view-turn" ? "turn" : c === "view-artifacts" ? "artifacts" : "files", cx);
    } else if (c.startsWith("filter:")) {
      const q = c.slice(7);
      this.filterInput?.set_value(q);
      this.setFilter(q, cx);
      if (this.browser) {
        this.browser.filterInput?.set_value(q);
        this.browser.state = { ...this.browser.state, query: q };
        this.browser.rebuildRows();
        cx.notify();
      }
    }
    else if (/^select:\d+$/.test(c)) this.pick(this.view().rows[Number(c.slice(7))], cx, true);
    else if (c.startsWith("toggle:")) this.toggle(c.slice(7), cx);
    else if (c.startsWith("key:")) this.key(c.slice(4), cx);
  }

  // "remote: jetson-nano" beside the title when the agent runs on a linked machine.
  remoteBadge(t) {
    const on = this.machine();
    if (!on || this.inProject()) return null;
    return badge(t, undefined, `remote: ${on}`, { icon: `${MOD}/icons/globe.svg`, mono: true, ruled: true })
      .tooltip(`This agent runs on ${on}. Previews and Open in app use a copy on this Mac.`);
  }

  header(v, t) {
    const overlay = Boolean(props()?.overlay), project = this.inProject();
    const title = this.last ? sessionTitle(this.lastAgent, null, this.state.sessionTitle || this.state.agentLabel) : "No agent session";
    const agent = this.state.agentLabel || this.lastAgent?.program?.name || "";
    const countText = v.count > 0 ? `${v.count} ${v.count === 1 ? "item" : "items"}` : "";
    const where = project ? (this.at.slug ? this.projectName(this.at.slug) : "All projects") : title;
    const tipText = project ? (this.at.slug ? `Saved artifacts of ${where}` : "Saved artifacts of every project. Focus a project's terminal to see only its own.")
      : this.last ? [title, agent, this.state.time && this.state.time !== "—" ? `started ${this.state.time}` : "", countText].filter(Boolean).join(" · ") : "";
    const iconEl = !project && this.last ? programIcon(this.lastAgent?.program, 14, t.muted) : null;
    const scopes = segmented(t, "m-scopes", {
      items: [{ key: "project", label: "Project" }, { key: "session", label: "Session" }],
      value: project ? "project" : "session", cellId: (scope) => `m-scope-${scope}`,
      pick: (scope, cx) => { this.usingKeys = false; this.setScope(scope, cx); },
      wrap: (cell, { key }) => cell.tooltip(key === "project" ? "Saved artifacts, kept across sessions (0)" : "What this session's agent touched or mentioned (1, 2, 3)"),
    });
    return v_flex().flex_none().px(12).pt(overlay ? 8 : 6).pb(6).gap(6).border_b(1).border_color(alpha(t.foreground, "12"))
      .child(h_flex().items_center().gap(8).min_h(24)
        .child(h_flex().flex_1().min_w(0).items_center().gap(6)
          .when(Boolean(tipText), (e) => e.tooltip(tipText))
          .child(div().flex_none().text_size(TEXT.title).font_semibold().text_color(t.foreground).child("Artifacts"))
          .when(Boolean(iconEl), (e) => e.child(iconEl))
          .child(label(where).flex_1().text_size(TEXT.body).text_color(project || this.last ? t.muted : t.dim))
          .when(!project && Boolean(this.machine()), (e) => e.child(this.remoteBadge(t))))
        .child(scopes)
        .child(button(t, "m-settings-btn", { icon: `${MOD}/icons/settings.svg`, label: "Artifacts settings", on: Boolean(this.settingsDlg), act: (cx) => this.openSettings(cx) })
          .tooltip("Artifacts settings"))
        .when(overlay, (e) => e.child(button(t, "m-close", { icon: `${MOD}/icons/x.svg`, label: "Close Artifacts", act: () => this.back() }))))
      .child(project ? this.projectToolbar(v, t) : h_flex().items_center().gap(8).min_w(0)
        .child(this.viewSwitcher(v, t))
        .when(v.view !== "files", (el) => el.child(div().flex_1().min_w(0).child(this.toolbar(t)))));
  }

  // The Session scope's three views of the same mentions.
  viewSwitcher(v, t) {
    const keyed = { artifacts: "1", turn: "2", files: "3" };
    return segmented(t, "m-views", {
      items: [{ key: "artifacts", label: "Cards" }, { key: "turn", label: "Turns" }, { key: "files", label: "Files" }],
      value: v.view, cellId: (view) => `m-btn-${view}`,
      pick: (view, cx) => { this.usingKeys = false; this.setView(view, cx); },
      wrap: (cell, { key, label: name }) => cell.accessibility_label(`${name} (${keyed[key]})`).tooltip(`${name} (${keyed[key]})`),
    });
  }

  projectToolbar(v, t) {
    const ui = this.pui, input = this.projectInput;
    const search = field(t, "m-project-search", { icon: `${MOD}/icons/search.svg`, focused: this.filterFocused })
      .on_mouse_down("left", (_e, cx) => { input.focus(); cx.stop_propagation(); })
      .on_key_down((e, cx) => {
        if (!["escape", "enter", "down", "ArrowDown"].includes(e.key)) return;
        this.usingKeys = true;
        this.listFocus.focus();
        cx.stop_propagation();
      })
      .child(Input.new(input).flex_1().min_w(0).h_full().text_size(TEXT.body).text_color(t.foreground).accessibility_label("Search saved artifacts"))
      .when(Boolean(ui.q), (el) => el.child(clearButton(t, "m-project-clear", `${MOD}/icons/x.svg`, "Clear search",
        (cx) => { input.set_value(""); this.setProjectUI({ q: "" }, cx); this.listFocus.focus(); })))
      .when(!ui.q && !this.filterFocused, (el) => el.child(div().id("m-project-key").flex_none().cursor_pointer()
        .on_click(() => input.focus()).child(keycap("/", t))));
    const roomy = this.projectWidth() >= 480;
    const toggle = (id, icon, name, tip, on, act) => button(t, id, { icon: `${MOD}/icons/${icon}.svg`, text: roomy ? name : undefined, on, size: "compact", label: tip, act }).tooltip(tip);
    return h_flex().items_center().gap(4).min_w(0)
      .child(segmented(t, "m-layouts", {
        items: PROJECT_LAYOUTS, value: this.projectLayout, cellId: (layout) => `m-layout-${layout}`,
        pick: (layout, cx) => { this.usingKeys = false; this.listFocus.focus(); this.setProjectLayout(layout, cx); },
        wrap: (cell, { key, label: name }) => { const tip = `${name} (${key === "calendar" ? "c" : "v"})`; return cell.accessibility_label(tip).tooltip(tip); },
      }).mr(4))
      .child(div().flex_1().min_w(0).child(search))
      .child(toggle("m-pinned", "pin", "Pinned", ui.pinned ? "Show all artifacts" : "Show only pinned artifacts", ui.pinned, (cx) => this.setProjectUI({ pinned: !ui.pinned }, cx)))
      .child(toggle("m-tags", "tag", "Tags", ui.tagsOpen ? "Hide tags" : "Filter by tag", ui.tagsOpen || Boolean(ui.tag),
        (cx) => this.setProjectUI({ tagsOpen: !ui.tagsOpen }, cx)));
  }

  toolbar(t) {
    const hasQuery = Boolean(this.ui.q);
    return field(t, "m-filter", { icon: `${MOD}/icons/search.svg`, focused: this.filterFocused })
      .on_mouse_down("left", (_e, cx) => { this.filterInput.focus(); cx.stop_propagation(); })
      .on_key_down((e, cx) => {
        if (!["escape", "enter", "down", "ArrowDown"].includes(e.key)) return;
        this.usingKeys = true;
        this.listFocus.focus();
        cx.stop_propagation();
      })
      .child(Input.new(this.filterInput).flex_1().min_w(0).h_full().text_size(TEXT.body).text_color(t.foreground).accessibility_label("Filter mentioned files"))
      .when(hasQuery, (el) => el.child(clearButton(t, "m-filter-clear", `${MOD}/icons/x.svg`, "Clear filter",
        (cx) => { this.filterInput.set_value(""); this.setFilter("", cx); this.listFocus.focus(); })))
      .when(!hasQuery && !this.filterFocused, (el) => el.child(div().id("m-filter-key").flex_none().cursor_pointer()
        .on_click(() => this.filterInput.focus()).child(keycap("/", t))));
  }

  rowFrame(el, r, v, t) {
    const selected = v.selId === r.id;
    const ringed = selected && this.usingKeys && this.listFocus?.is_focused();
    return rowFill(t, selected, el.id(`m-row-${r.id}`).min_w(0).rounded(RADIUS.md).border_1())
      .border_color(ringed ? t.accent : "#00000000")
      .cursor_pointer()
      .on_click((_e, cx) => {
        this.usingKeys = false;
        this.listFocus.focus();
        if (r.isHeader) this.toggle(r.gid, cx);
        else this.pick(r, cx);
      });
  }

  row(r, v, t, first = false) {
    const byTurn = v.view === "turn";
    const depth = r.depth ?? (r.isHeader ? 0 : 1);
    const guides = (el, n) => !byTurn && n > 0
      ? el.children(Array.from({ length: n }, (_, lvl) => div().absolute().top(0).bottom(0).left(12 + lvl * 14).w(1).bg(alpha(t.foreground, "14"))))
      : el;
    if (r.isHeader) {
      const base = this.rowFrame(h_flex().relative().flex_none().h(ROW.md).pl(6 + depth * 14).pr(6).gap(6).items_center()
        .when(!first && depth === 0, (el) => el.mt(6)), r, v, t);
      return guides(base, depth)
        .child(svg(`${MOD}/icons/chevron-${r.isClosed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .when(byTurn && r.isGone, (el) => el
          .child(svg(`${MOD}/icons/x.svg`).size(12).flex_none().text_color(t.dim))
          .child(label(r.title).flex_1().text_size(TEXT.body).font_medium().text_color(t.muted)))
        .when(byTurn && !r.isGone, (el) => el
          .child(mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(r.title)))
          .child(label(r.sub).flex_1().text_size(TEXT.body).font_medium().text_color(alpha(t.foreground, "e6"))))
        .when(!byTurn, (el) => el
          .child(svg(`${MOD}/icons/${r.isGone ? "x" : r.isFolder ? (r.isClosed ? "folder" : "folder-open") : "external-link"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(label(r.title).when(Boolean(r.sub), (l) => l.max_w(220)).when(!r.sub, (l) => l.flex_1())
            .text_size(TEXT.body).font_medium().text_color(alpha(t.foreground, depth === 0 ? "e6" : "d9")))
          .when(Boolean(r.sub), (e) => e.child(label(r.sub).flex_1().text_size(TEXT.label).text_color(t.dim))))
        .child(mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(String(r.count))));
    }
    const padL = byTurn ? 24 : 6 + depth * 14;
    const base = this.rowFrame(h_flex().relative().flex_none().h(ROW.sm).pl(padL).pr(6).gap(8).items_center(), r, v, t);
    return guides(base, depth)
      .when(r.isUrl, (el) => el.tooltip(r.url))
      .child(kindBadge(t, r.kind, r.letter, r.isUrl))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().overflow_hidden()
        .child(label(r.name).text_size(TEXT.body).font_medium().text_color(t.foreground))
        .when(Boolean(r.where), (el) => el.child(label(r.where).flex_1().text_size(TEXT.label).text_color(t.dim))))
      .child(mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(r.meta)));
  }

  preview(r, height, t) {
    const cached = this.cached.get(r.path);
    return h_flex().relative().flex_none().h(height).w_full().min_w(0).items_center().justify_center().overflow_hidden()
      .rounded(RADIUS.sm).border_1().border_color(alpha(t.foreground, "1a")).bg(t.background)
      .child(cached ? image(cached).size_full() : div().text_size(TEXT.micro).text_color(t.dim).child("Preview unavailable"));
  }

  thumbs(rows, v, t) {
    const depth = rows[0].depth ?? 1;
    const padL = v.view === "turn" ? 24 : 6 + depth * 14;
    return h_flex().relative().pl(padL).pr(6).py(3).gap(6).flex_none()
      .when(v.view !== "turn" && depth > 0, (el) => el.children(Array.from({ length: depth }, (_, lvl) => div().absolute().top(0).bottom(0).left(12 + lvl * 14).w(1).bg(alpha(t.foreground, "14")))))
      .children(Array.from({ length: 4 }, (_, i) => {
        const r = rows[i];
        if (!r) return div().flex_1().min_w(0);
        return this.rowFrame(v_flex().flex_1().p(3).gap(4), r, v, t)
          .child(this.preview(r, 56, t).child(div().absolute().top(4).left(4).child(kindBadge(t, r.kind, r.letter, false))))
          .child(label(r.name).w_full().text_size(TEXT.micro).text_color(t.muted));
      }));
  }

  // What a screen shows when it has nothing to list: the session's problem, or a plain empty note.
  emptyInfo(what, filtered) {
    const st = this.state;
    if (st.error) return st.problem ?? describeProblem(st.error, st.home ?? home());
    if (filtered) return { icon: "search", title: filtered, help: "Clear the filter to see everything." };
    if (st.data) return { icon: what === "files" ? "folder-open" : "image", title: "Nothing mentioned yet", help: what === "files" ? "Files and links the agent mentions show up here." : "Images, pages and documents the agent mentions show up here." };
    if (this.last) return { tone: "wait", icon: "refresh-cw", title: "Reading session\u2026", help: "" };
    return { icon: "app-window", title: "No agent in focus", help: what === "files" ? "Focus an agent to see its mentions." : "Focus an agent to see what it touches." };
  }

  list(v, t) {
    const items = listItems(v.rows);
    return v_flex().id("m-list").flex_1().min_h(0).w_full().px(6).py(6).gap(1).text_size(TEXT.body)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .on_mouse_down("left", () => { this.usingKeys = false; this.listFocus.focus(); })
      .children(v.empty
        ? [emptyState(t, this.emptyInfo("files", this.ui.q ? "No file matches that filter" : null))]
        : items.map((rs, i) => rs[0].isImg ? this.thumbs(rs, v, t) : this.row(rs[0], v, t, i === 0)));
  }

  hints(t, pairs) {
    return h_flex().flex_wrap().items_center().gap(10).text_size(TEXT.label).text_color(t.dim)
      .children(pairs.map(([keys, s]) => h_flex().flex_none().items_center().gap(4)
        .children(keys.map((k) => keycap(k, t))).child(div().child(s))));
  }

  categoryBar(v, t) {
    return this.pills(t, "m-art-cats", "m-cat", ARTIFACT_CATEGORIES, v.category, v.counts ?? {}, (id, cx) => this.setCategory(id, cx));
  }

  // A row of filter pills, one lit; pressing the lit one goes back to All.
  pills(t, id, cell, items, value, counts, pick) {
    return h_flex().id(id).flex_none().flex_wrap().items_center().gap(4).px(12).pt(6).pb(4)
      .children(items.map(({ id, label: name, tip }) => {
        const active = value === id;
        const n = counts[id] ?? 0;
        const isAll = id === "all";
        const pill = h_flex().id(`${cell}-${id}`).h(BADGE.md.h).px(BADGE.md.px).gap(4).flex_none().items_center().rounded(RADIUS.sm)
          .border_1().text_size(BADGE.md.text).cursor_pointer().role("button").accessibility_label(`${name} (${n})`)
          .when(active, (el) => el.bg(alpha(t.foreground, "18")).border_color(alpha(t.foreground, "22")).text_color(t.foreground).font_medium())
          .when(!active && isAll, (el) => el.bg(alpha(t.foreground, "06")).border_color(alpha(t.foreground, "14")).text_color(t.muted)
            .hover((s) => s.bg(alpha(t.foreground, "10")).text_color(t.foreground)))
          .when(!active && !isAll, (el) => el.border_color("#00000000").text_color(n > 0 ? t.muted : alpha(t.foreground, "38"))
            .hover((s) => s.bg(alpha(t.foreground, "0a")).text_color(t.foreground)))
          .on_click((_e, cx) => {
            this.usingKeys = false;
            this.listFocus.focus();
            pick(active && !isAll ? "all" : id, cx);
          })
          .when(Boolean(tip), (el) => el.tooltip(tip))
          .child(div().flex_none().child(name));
        if (n > 0 && (isAll || active)) {
          pill.child(mono(div().flex_none().text_size(TEXT.micro).text_color(active ? alpha(t.foreground, "bf") : t.dim).child(String(n))));
        }
        return pill;
      }));
  }

  // Whose artifacts show, in every layout. What agents hand each other stays out of the way until asked for.
  audienceSwitch(t) {
    return segmented(t, "m-audience", {
      items: AUDIENCES, value: this.pui.audience, size: "sm", cellId: (key) => `m-audience-${key}`,
      pick: (audience, cx) => { this.usingKeys = false; this.listFocus.focus(); this.setProjectUI({ audience }, cx); },
      wrap: (cell, { key }) => cell.accessibility_label(key === "all" ? "Everyone's artifacts" : "Artifacts for me")
        .tooltip(key === "all" ? "Also show what agents hand each other (i)" : "Hide what agents hand each other (i)"),
    });
  }

  tagBar(v, t) {
    const tag = this.pui.tag;
    if (!this.pui.tagsOpen && !tag) return null;
    // The chosen tag stays in reach even when the other filters leave it nothing.
    const tags = [...(tag && !v.tags.some((x) => x.name === tag) ? [{ name: tag, n: 0 }] : []), ...v.tags]
      .filter((x, i) => (this.pui.tagsOpen && i < 24) || x.name === tag);
    return h_flex().id("m-tag-bar").flex_none().flex_wrap().items_center().gap(4).px(12).pb(4)
      .when(!tags.length, (el) => el.child(div().text_size(TEXT.label).text_color(t.dim).child("No tags here")))
      .children(tags.map(({ name, n }) => h_flex().id(`m-tag-${name}`).h(BADGE.md.h).max_w(180).px(BADGE.md.px).gap(4).flex_none().items_center().rounded(RADIUS.sm)
        .text_size(BADGE.md.text).cursor_pointer().role("button").accessibility_label(`Tag ${name} (${n})`)
        .bg(alpha(t.foreground, name === tag ? "18" : "08")).text_color(name === tag ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.usingKeys = false; this.listFocus.focus(); this.setProjectUI({ tag: name === tag ? null : name }, cx); })
        .child(label(`#${name}`))
        .child(count(t, n))));
  }

  pressLine(r) { return pressSubtitle(r, this.projectName(r.artifact.project)); }

  // Where a List or Calendar line points, and its board card, which the line itself leaves out.
  rowTip(r) {
    const where = r.gone ? `No longer on disk: ${shortPath(r.path, home(), 64)}` : r.url ?? shortPath(r.path, home(), 64);
    return r.artifact.cardId ? `${where} \u00b7 ${r.artifact.cardId}` : where;
  }

  // An artifact in List. Beside a preview one click shows it, and pointing at it offers its actions; else the bar below has them.
  projectRow(r, v, t) {
    const split = this.splitView(), match = this.matchLine(r, t, split ? 24 : 32);
    const a = r.artifact, selected = v.selId === r.id, ringed = selected && this.usingKeys && this.listFocus?.is_focused();
    const offer = split && (this.armed === r.id || (this.hoverCard ? this.hoverCard === r.id : ringed));
    const age = mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(r.age));
    return rowFill(t, selected, v_flex().id(`m-saved-${r.id}`).flex_none().w_full().min_w(0).px(8).py(6).gap(2).rounded(RADIUS.md).border_1())
      .border_color(ringed ? t.accent : "#00000000").cursor_pointer()
      .accessibility_label([r.name, r.kindLabel, a.audience === "internal" ? "internal" : "", a.pinned ? "pinned" : "", r.gone ? "missing file" : ""].filter(Boolean).join(", "))
      .on_click((e, cx) => {
        this.usingKeys = false;
        this.listFocus.focus();
        this.pick(r, cx);
        if (!split && e?.click_count >= 2 && !r.gone) this.openPreview(r, cx);
      })
      .when(split, (el) => el.on_hover((on, cx) => {
        const next = on ? r.id : this.hoverCard === r.id ? null : this.hoverCard;
        if (next !== this.hoverCard) { this.hoverCard = next; cx.notify(); }
      }))
      .child(h_flex().h(18).min_w(0).gap(6).items_center()
        .when(a.pinned, (el) => el.child(svg(`${MOD}/icons/pin.svg`).size(12).flex_none().text_color(t.accent)))
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(label(r.name).text_size(TEXT.body).font_medium().text_color(r.gone ? t.muted : t.foreground))
          .when(a.audience === "internal", (el) => el.child(badge(t, undefined, "Internal")))
          .when(r.gone, (el) => el.child(badge(t, `m-missing-${r.id}`, "Missing file", { color: t.ansi3 })))
          .tooltip(this.rowTip(r)))
        // The age and the actions share one slot, wide enough for either.
        .child(h_flex().relative().h(18).flex_none().min_w(split ? 64 : 0).items_center().justify_end()
          .child(age.opacity(offer ? 0 : 1))
          .when(offer, (el) => el.child(this.rowActions(r, `m-list-${r.id}`, (cx) => this.pick(r, cx), t)))))
      .child(label(v.kind === "press" ? this.pressLine(r) : rowSubtitle(r, { project: this.at.slug ? null : this.projectName(a.project) })).text_size(TEXT.label).text_color(t.dim).tooltip(this.rowTip(r)))
      .when(Boolean(match), (el) => el.child(match));
  }

  // An artifact with its picture or first lines, and what the list row and the details say about it. A click opens it, as in
  // the Session scope's cards; pointing at it shows the actions.
  projectCard(r, v, t) {
    const a = r.artifact, selected = v.selId === r.id, ringed = selected && this.usingKeys && this.listFocus?.is_focused();
    const armed = this.armed === r.id, busy = this.busy.has(r.id);
    const corner = (key, icon, tip, name) => h_flex().id(`m-card-${key}-${r.id}`).h(BADGE.md.h).min_w(BADGE.md.h).px(name ? BADGE.md.px : 0).gap(4).flex_none().items_center().justify_center().rounded(RADIUS.sm)
      .bg(t.raised).border_1().border_color(alpha(t.foreground, "28")).cursor_pointer().text_size(TEXT.label).text_color(t.foreground)
      .role("button").accessibility_label(tip).tooltip(tip).when(busy, (el) => el.opacity(0.64))
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => { cx.stop_propagation(); this.usingKeys = false; this.choose(r); this.act(key, r, cx); })
      // The icon draws in currentColor: give the svg its own colour, or it comes out blank.
      .child(svg(`${MOD}/icons/${icon}.svg`).size(12).flex_none().text_color(t.foreground))
      .when(Boolean(name), (el) => el.child(name));
    const match = this.matchLine(r, t, 12); // a card is narrow; the match takes the summary's place
    const face = r.gone ? this.missingFace(r, t) : this.artifactThumb(r, t);
    if (this.hoverCard === r.id || armed) face.child(h_flex().absolute().top(6).right(6).gap(4)
      .when(!armed && !r.gone && this.canAnnotate(r), (el) => el.child(corner("a", "plannotator", "Annotate in Plannotator (a)")))
      .when(!armed, (el) => el.child(corner("p", a.pinned ? "pin-off" : "pin", a.pinned ? "Unpin (p)" : "Pin (p)")))
      .child(corner("x", "trash-2", "Remove from Artifacts. The file stays on disk. (x)", armed ? "Remove?" : undefined)));
    const line = (el) => el.text_size(TEXT.label).text_color(t.dim);
    return v_flex().id(`m-card-${r.id}`).flex_1().min_w(0).p(6).gap(6).rounded(RADIUS.lg).border_1().cursor_pointer()
      .border_color(ringed ? t.accent : alpha(t.foreground, selected ? "26" : "10"))
      .when(selected, (s) => s.bg(alpha(t.foreground, "12")))
      .when(!selected, (s) => s.bg(alpha(t.foreground, "04")).hover((h) => h.bg(alpha(t.foreground, "0a")).border_color(alpha(t.foreground, "1e"))))
      .accessibility_label([r.name, r.kindLabel, a.audience === "internal" ? "internal" : "", a.pinned ? "pinned" : "", r.gone ? "missing file" : ""].filter(Boolean).join(", "))
      .on_click((_e, cx) => {
        this.usingKeys = false;
        this.listFocus.focus();
        this.pick(r, cx);
        if (!r.gone) this.openPreview(r, cx);
      })
      .on_hover((on, cx) => {
        const next = on ? r.id : this.hoverCard === r.id ? null : this.hoverCard;
        if (next !== this.hoverCard) { this.hoverCard = next; cx.notify(); }
      })
      .child(face)
      .child(v_flex().min_w(0).gap(4).px(2)
        .child(h_flex().min_w(0).gap(4).items_center()
          .when(a.pinned, (el) => el.child(svg(`${MOD}/icons/pin.svg`).size(12).flex_none().text_color(t.accent)))
          .child(label(r.name).flex_1().text_size(TEXT.body).font_medium().text_color(r.gone ? t.muted : t.foreground).tooltip(r.name))
          .child(mono(div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(r.age))))
        .when(Boolean(match), (el) => el.child(match))
        .when(Boolean(a.summary) && !match, (el) => el.child(line(div()).max_h(30).overflow_hidden().whitespace_normal().line_height("15px").text_color(t.muted).child(a.summary)))
        .child(h_flex().min_w(0).gap(6).items_center().overflow_hidden()
          .child(badge(t, undefined, v.kind === "press" ? r.edition ?? this.projectName(a.project) : r.kindLabel))
          .when(a.audience === "internal", (el) => el.child(badge(t, undefined, "Internal")))
          .when(!this.at.slug && v.kind !== "press", (el) => el.child(line(label(this.projectName(a.project)))))
          .when(Boolean(a.cardId), (el) => el.child(mono(line(label(shortCard(a.cardId))).text_size(TEXT.micro)).tooltip(a.cardId))))
        .when(a.tags.length > 0, (el) => el.child(line(label(a.tags.map((x) => `#${x}`).join("  "))))));
  }

  missingFace(r, t) {
    return v_flex().relative().flex_none().h(THUMB_BOX_H).w_full().min_w(0).px(8).gap(4).items_center().justify_center().overflow_hidden()
      .rounded(RADIUS.md).border_1().border_color(alpha(t.foreground, "10")).bg(t.background)
      .child(badge(t, undefined, "Missing file", { color: t.ansi3 }))
      .child(mono(label(baseName(r.artifact.path)).max_w_full().text_size(TEXT.micro).text_color(t.dim)).tooltip(r.path));
  }

  projectEmpty(v, t) {
    const slug = this.at.slug, bad = this.problemsHere()[0], ui = this.pui;
    if (!this.index.loaded || this.index.slug !== slug) return emptyState(t, { icon: "refresh-cw", title: "Reading artifacts\u2026", help: "" });
    if (this.searching && this.pui.q.trim()) return emptyState(t, { icon: "search", title: "Searching inside files\u2026", help: "" });
    if (v.hidden > 0) return emptyState(t, { icon: "bookmark", title: "Nothing for you here", help: v.hidden === 1 ? "1 internal artifact is hidden." : `${v.hidden} internal artifacts are hidden.` },
      button(t, "m-project-everyone", { variant: "outline", text: "Show all", surface: "card", act: (cx) => this.setProjectUI({ audience: "all" }, cx) }));
    if (ui.kind === "press" && !ui.q.trim() && !ui.tag && !ui.pinned && !bad) return emptyState(t, { icon: "file-text", title: "No Press editions yet", help: "Daily reports, Front Pages and Weekly Editions show up here." });
    if (v.total > 0) return emptyState(t, { icon: "search", title: "Nothing matches these filters", help: "Clear them to see everything." },
      button(t, "m-project-reset", { variant: "outline", text: "Clear filters", surface: "card", act: (cx) => { this.projectInput.set_value(""); this.setProjectUI({ ...freshProjectUI(), audience: this.pui.audience }, cx); } }));
    if (bad) return emptyState(t, { icon: "file", title: "Can't read the artifact index", help: this.indexProblem(bad), detail: `~/.projects/${bad.slug}/artifacts/index.json` });
    return emptyState(t, { icon: "bookmark", title: "No saved artifacts yet", help: "Save a file or link from the Session tab, or add one with nexus:", detail: `nexus artifact add ${slug ?? "<project>"} <path|url>` },
      button(t, "m-project-session", { variant: "outline", text: "Open Session", surface: "card", act: (cx) => this.setScope("session", cx) }));
  }

  // Another project's bad index matters here only to Press, which reads it too.
  problemsHere() { return this.index.problems.filter((p) => !this.at.slug || p.slug === this.at.slug || this.pui.kind === "press"); }

  indexProblem({ problem }) {
    return problem === "version" ? "It was written by a newer nexus than this panel knows." : "The file isn't a valid index. nexus will say what's wrong with it.";
  }

  // The month, and under it, at every width, the period's artifacts, newest first.
  calendarPage(v, t) {
    const entries = v.cal.entries, shown = entries.slice(0, this.projectRows), more = entries.length - shown.length, { gen, dim } = this.calFade;
    return v_flex().flex_1().min_h(0).w_full()
      .child(h_flex().flex_none().w_full().justify_center().border_b(1).border_color(alpha(t.foreground, "12")).child(this.monthGrid(v.cal, t).w_full().max_w(CAL_MAX_W)))
      .child(this.periodHead(v.cal, t))
      // A new id starts afresh, so the dimmed first frame isn't itself eased.
      .child(v_flex().id(`m-cal-fade-${gen}`).flex_1().min_h(0).w_full().opacity(dim ? 0.5 : 1).transition("opacity", CAL_MOTION)
        .child(v_flex().id("m-cal-list").flex_1().min_h(0).w_full().px(6).pb(6).overflow_y_scrollbar().track_scroll(this.projectScroll)
          .on_mouse_down("left", () => { this.usingKeys = false; this.listFocus.focus(); })
          .on_scroll_wheel((_e, cx) => this.growProjectList(entries, cx))
          .children(entries.length ? shown.map((e) => this.revealing(e, this.calendarEntry(e, v, t))) : [v.empty ? this.projectEmpty(v, t) : this.periodEmpty(v.cal, t)])
          .when(more > 0, (el) => el.child(this.moreLine(more, t)))
          .children(this.indexProblems(v, t))));
  }

  // A line of the bundle just opened grows into its place.
  revealing(e, line) {
    const m = this.calReveal;
    if (!m || e.parentId !== m.gid) return line;
    return div().id(`m-cal-in-${e.id}`).flex_none().w_full().overflow_hidden().h(m.shown ? CAL_ROW_H : 0).opacity(m.shown ? 1 : 0)
      .transition("height", CAL_MOTION).transition("opacity", CAL_MOTION).child(line);
  }

  monthGrid(c, t) {
    const nav = (id, icon, name, by) => button(t, id, { icon: `${MOD}/icons/${icon}.svg`, label: name, act: (cx) => { this.usingKeys = false; this.listFocus.focus(); this.turnMonth(by, cx); } }).tooltip(name);
    const cell = (el) => el.flex_1().min_w(0).items_center().justify_center();
    const small = (s) => cell(h_flex().h(18)).text_size(TEXT.micro).text_color(t.dim).child(s);
    const pick = (what) => (_e, cx) => { this.usingKeys = false; this.listFocus.focus(); this.pickPeriod(what, cx); };
    const gutter = (el) => el.w(28).flex_none().items_center().justify_center();
    return v_flex().id("m-cal-month").flex_none().px(10).pt(4).pb(10).gap(2)
      .child(h_flex().items_center().gap(2).h(ROW.md).pl(8)
        .child(label(monthTitle(c.month)).flex_1().text_size(TEXT.title).font_semibold().text_color(t.foreground))
        .child(nav("m-cal-prev", "chevron-left", "Previous month (<)", -1))
        .child(button(t, "m-cal-today", { text: "Today", act: (cx) => { this.usingKeys = false; this.listFocus.focus(); this.showToday(cx); } }))
        .child(nav("m-cal-next", "chevron-right", "Next month (>)", 1)))
      .child(h_flex().gap(2).child(gutter(h_flex().h(18)).text_size(TEXT.micro).text_color(t.dim).child("W")).children(WEEKDAYS.map(small)))
      .children(c.weeks.map((w) => h_flex().id(`m-cal-row-${w.week}`).gap(2)
        .child(mono(gutter(h_flex().id(`m-cal-${w.week}`)).h(32).rounded(RADIUS.md).text_size(TEXT.micro).cursor_pointer()
          .role("button").aria_selected(w.on).accessibility_label(`Week ${w.n}`).tooltip(w.on ? "Back to the whole month" : `Show week ${w.n}`)
          .text_color(w.on ? t.solid_foreground : t.dim).when(w.on, (el) => el.bg(t.solid).font_medium())
          .when(!w.on, (el) => el.hover((s) => s.bg(alpha(t.foreground, "0a")).text_color(t.foreground)).active((s) => s.bg(alpha(t.foreground, "26"))))
          .on_click(pick(w.week)).pb(7).child(String(w.n)))) // level with the dates, which have dots under them
        // A picked week is one band, not seven boxes.
        .child(h_flex().flex_1().min_w(0).gap(2).rounded(RADIUS.md).when(w.on, (el) => el.bg(alpha(t.foreground, "12")))
          .children(w.days.map((d) => this.dayCell(d, cell(v_flex().id(`m-cal-${d.day}`)), pick(d.day), t))))));
  }

  // One solid fill always means "this is what the list shows"; today is told by its colour, a day with nothing by a quieter number.
  dayCell(d, el, onClick, t) {
    const n = `${d.count} ${d.count === 1 ? "artifact" : "artifacts"}`, name = `${dayTitle(d.day)}: ${d.count ? n : "nothing"}`;
    const ink = d.on ? t.solid_foreground : d.today ? t.accent : !d.inMonth ? alpha(t.foreground, "59") : d.count ? t.foreground : t.muted;
    return el.h(32).gap(3).rounded(RADIUS.md).cursor_pointer().role("button").aria_selected(d.on)
      .accessibility_label(name + (d.today ? ", today" : "")).tooltip(d.count ? `${name}. The month's busiest day has ${d.peak}.` : name)
      .when(d.on, (s) => s.bg(t.solid))
      .when(!d.on, (s) => s.hover((h) => h.bg(alpha(t.foreground, "0f"))).active((h) => h.bg(alpha(t.foreground, "26"))))
      .on_click(onClick)
      .child(div().flex_none().text_size(TEXT.body).line_height("14px").text_color(ink).when(d.today || d.on, (s) => s.font_semibold()).child(String(d.n)))
      .child(h_flex().flex_none().h(4).gap(2).children(Array.from({ length: d.level }, () =>
        div().size(4).flex_none().rounded_full().bg(d.on ? t.solid_foreground : d.today ? t.accent : alpha(t.foreground, d.inMonth ? "8c" : "40")))));
  }

  // What the list shows, how much of it, and the way back to the month.
  periodHead(c, t) {
    const dim = (el) => el.flex_none().text_size(TEXT.label).text_color(t.dim);
    return h_flex().id("m-cal-period").flex_none().h(ROW.lg).px(14).gap(8).items_center().min_w(0)
      .child(label(c.title).text_size(TEXT.body).font_semibold().text_color(t.foreground))
      .when(c.count > 0 && this.projectWidth() >= 420, (el) => el.child(dim(div()).child(`\u00b7 ${c.count} ${c.count === 1 ? "artifact" : "artifacts"}`)))
      .child(div().flex_1().min_w(0))
      .when(c.undated > 0, (el) => el.child(dim(div().id("m-cal-undated")).child(`${c.undated} undated`)
        .tooltip("No valid created or modified date in the index, so not on the calendar. Cards and List show them.")))
      .when(Boolean(c.pick), (el) => el.child(button(t, "m-cal-all", { text: "Whole month", size: "micro", act: (cx) => { this.usingKeys = false; this.listFocus.focus(); this.setCalendar({ pick: null }, cx); } })));
  }

  periodEmpty(c, t) {
    const last = c.latest;
    return emptyState(t, { icon: "bookmark", title: `Nothing on ${c.title}`.replace(/^Nothing on (?=Week|\w+ \d{4}$)/, "Nothing in "), help: last ? "" : "None of these artifacts has a date." },
      last ? button(t, "m-cal-latest", { variant: "outline", text: `Go to ${dayTitle(last)}`, surface: "card", act: (cx) => { this.usingKeys = false; this.setCalendar({ month: monthOf(last), pick: last }, cx); } }) : null);
  }

  // Herdr can't turn an icon, so a fold's two arrows cross-fade in one slot.
  foldArrow(e, t) {
    const way = (name, on) => div().id(`m-cal-${name}-${e.id}`).absolute().top(0).left(0).opacity(on ? 1 : 0).when(!this.usingKeys, (el) => el.transition("opacity", CAL_MOTION))
      .child(svg(`${MOD}/icons/chevron-${name}.svg`).size(12).flex_none().text_color(t.dim));
    return div().relative().size(12).flex_none().child(way("right", e.isClosed)).child(way("down", !e.isClosed));
  }

  // What can be done to a line's artifact, laid over its date so that nothing moves. `pick` selects the line first.
  rowActions(r, id, pick, t) {
    const pinned = r.artifact.pinned, armed = this.armed === r.id, busy = this.busy.has(r.id);
    const one = (key, tip, look) => button(t, `${id}-${key}`, { size: "micro", surface: "card", color: t.muted, label: tip, ...look }).cursor_pointer().tooltip(tip)
      .when(busy, (el) => el.opacity(0.64))
      .on_mouse_down("left", (_ev, cx) => cx.stop_propagation()) // or the line under it shows as pressed
      .on_click((_ev, cx) => { cx.stop_propagation(); this.usingKeys = false; this.listFocus.focus(); pick(cx); this.act(key, r, cx); });
    const icon = (name) => ({ icon: `${MOD}/icons/${name}.svg` });
    return h_flex().absolute().top(-1).right(0).h(20).gap(2).items_center()
      .when(!armed && !r.gone && this.canAnnotate(r), (el) => el.child(one("a", "Annotate in Plannotator (a)", icon("plannotator"))))
      .when(!armed, (el) => el.child(one("p", pinned ? "Unpin (p)" : "Pin (p)", icon(pinned ? "pin-off" : "pin"))))
      .child(one("x", "Remove from Artifacts. The file stays on disk. (x)", armed ? { text: "Remove?", color: t.ansi1, on: true } : icon("trash-2")));
  }

  // A line of the Calendar's list: a section or a bundle, which fold, or an artifact, which opens. All on one click.
  calendarEntry(e, v, t) {
    const ringed = v.selId === e.id && this.usingKeys && this.listFocus?.is_focused();
    // The line the keys would start from is lit only once they are used, or it was picked.
    const selected = this.splitView() ? v.active?.id === e.id : v.selId === e.id && (ringed || this.cal.sel === e.id || (Boolean(e.row) && this.pui.sel === e.row.id));
    const press = (_ev, cx) => { this.usingKeys = false; this.listFocus.focus(); this.pressEntry(e, cx); };
    if (e.type === "section") return sectionHead(t, `m-cal-${e.id}`, e.title, { px: 7, mark: h_flex().w(14).flex_none().justify_center().child(this.foldArrow(e, t)) }).rounded(RADIUS.md).border_1().border_color(ringed ? t.accent : "#00000000")
      .cursor_pointer().hover((s) => s.text_color(t.foreground)).role("button").accessibility_label(`${e.title}, ${e.count}, ${e.isClosed ? "closed" : "open"}`)
      .on_click(press).child(count(t, e.count));
    const r = e.row, a = r?.artifact, internal = r ? a.audience === "internal" : e.internal, armed = Boolean(r) && this.armed === r.id;
    const offer = Boolean(r) && (armed || (this.hoverCard ? this.hoverCard === e.id : ringed));
    const when = mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(e.when));
    const match = r ? this.matchLine(r, t, 24) : null; // in place of where it comes from: every line is as tall
    return rowFill(t, selected, h_flex().id(`m-cal-${e.id}`).flex_none().h(CAL_ROW_H).w_full().min_w(0).items_start().gap(8).pl(7 + (e.depth - 1) * 22).pr(7).pt(5).rounded(RADIUS.md).border_1())
      .border_color(ringed ? t.accent : "#00000000").cursor_pointer().active((s) => s.bg(alpha(t.foreground, "1a")))
      .role("button").aria_selected(selected).accessibility_label([e.title, r?.kindLabel ?? e.sub, internal ? "internal" : "", a?.pinned ? "pinned" : "", r?.gone ? "missing file" : "", r ? "" : e.isClosed ? "closed" : "open"].filter(Boolean).join(", "))
      .on_click(press)
      .when(Boolean(r), (el) => el.on_hover((on, cx) => {
        const next = on ? e.id : this.hoverCard === e.id ? null : this.hoverCard;
        if (next !== this.hoverCard) { this.hoverCard = next; cx.notify(); }
      }))
      .child(h_flex().h(18).w(14).flex_none().items_center().justify_center().child(r ? svg(`${MOD}/icons/${e.icon}.svg`).size(14).flex_none().text_color(t.muted) : this.foldArrow(e, t)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().h(18).min_w(0).gap(6).items_center()
          .when(Boolean(a?.pinned), (el) => el.child(svg(`${MOD}/icons/pin.svg`).size(12).flex_none().text_color(t.accent)))
          .child(label(e.title).text_size(TEXT.body).font_medium().text_color(r?.gone ? t.muted : t.foreground))
          .when(internal, (el) => el.child(badge(t, undefined, "Internal")))
          .when(Boolean(r?.gone), (el) => el.child(badge(t, undefined, "Missing file", { color: t.ansi3 }))))
        .child(match ?? label(e.sub).text_size(TEXT.label).text_color(t.dim))
        .when(Boolean(r), (el) => el.tooltip(this.rowTip(r)))
        .when(Boolean(e.cardId), (el) => el.tooltip(e.cardId)))
      // The date and the actions share one slot, wide enough for either.
      .child(h_flex().relative().h(18).flex_none().min_w(r ? 64 : 0).gap(6).items_center().justify_end()
        .when(!r, (el) => el.child(badge(t, undefined, String(e.count), { mono: true })))
        .child(when.opacity(offer ? 0 : 1))
        .when(offer, (el) => el.child(this.rowActions(r, `m-cal-${e.id}`, (cx) => this.pickEntry(e, cx), t))));
  }

  // One line at any width: what the keys do to a line first, then the rest where there's room.
  lineHints(t) {
    const w = this.projectWidth();
    return this.hints(t, [[["↵"], "open"], [["j", "k"], "move"], [["a"], "annotate"], [["p"], "pin"], [["x"], "remove"],
      ...(w >= 480 ? [[["<", ">"], "month"]] : []), ...(w >= 720 ? [[["v"], "cards"], [["/"], "search"], [["1"], "session"], [["esc"], "terminal"]] : [])]).h(BADGE.sm.h).overflow_hidden();
  }

  moreLine(n, t) { return div().flex_none().py(8).text_size(TEXT.label).text_color(t.dim).text_center().child(`${n} more\u2026`); }

  // What the list leaves out: projects whose index can't be read, and files a search couldn't look into.
  indexProblems(v, t) {
    const notes = (v.empty && !v.total ? [] : this.problemsHere()).map((p) => `${this.projectName(p.slug)} is left out. ${this.indexProblem(p)}`);
    const unread = this.pui.q.trim() ? this.projectArtifacts().filter((a) => insideOf(this.inside, a)?.unread).length : 0;
    if (unread) notes.push(`${unread} ${unread === 1 ? "file" : "files"} couldn't be searched inside, only by title and details.`);
    return notes.map((s) => div().flex_none().px(8).py(6).text_size(TEXT.label).text_color(t.dim).whitespace_normal().child(s));
  }

  projectList(v, t) {
    const cards = this.projectLayout === "cards", cols = this.gridCols();
    const rows = v.rows.slice(0, this.projectRows), more = v.rows.length - rows.length;
    return v_flex().flex_1().min_h(0).w_full()
      .child(h_flex().flex_none().w_full().items_start()
        .child(this.pills(t, "m-kinds", "m-kind", KIND_FILTERS, v.kind, v.counts, (kind, cx) => this.setProjectUI({ kind }, cx)).flex_1().min_w(0))
        .child(div().flex_none().pt(6).pr(12).child(this.audienceSwitch(t))))
      .when(this.pui.tagsOpen || Boolean(this.pui.tag), (el) => el.child(this.tagBar(v, t)))
      .child(this.projectLayout === "calendar" && v.total > 0 ? this.calendarPage(v, t) : v_flex().id(cards ? "m-project-grid" : "m-project-list").flex_1().min_h(0).w_full().px(cards ? 10 : 6).py(4).gap(cards ? 8 : 1).overflow_y_scrollbar().track_scroll(this.projectScroll)
        .on_mouse_down("left", () => { this.usingKeys = false; this.listFocus.focus(); })
        .on_scroll_wheel((_e, cx) => this.growProjectList(v.rows, cx))
        .children(v.empty ? [this.projectEmpty(v, t)]
          : !cards ? rows.map((r) => this.projectRow(r, v, t))
          : Array.from({ length: Math.ceil(rows.length / cols) }, (_, i) => h_flex().flex_none().w_full().min_w(0).gap(8).items_stretch()
            .children(Array.from({ length: cols }, (_, j) => rows[i * cols + j] ? this.projectCard(rows[i * cols + j], v, t) : cardGap()))))
        .when(more > 0, (el) => el.child(this.moreLine(more, t)))
        .children(this.indexProblems(v, t)));
  }

  growProjectList(rows, cx) {
    const h = this.projectScroll;
    if (rows.length <= this.projectRows || !h?.offset || h.offset().y + h.viewport_size().height * 2 < h.content_size().height) return;
    this.projectRows += this.projectPage();
    cx.notify();
  }

  projectInspector(v, t) {
    const r = v.cur;
    if (!r) return null;
    const a = r.artifact, busy = this.busy.has(r.id), armed = this.armed === r.id, cards = this.projectLayout === "cards";
    const act = (key, text, icon, shown = key) => actionButton(t, { id: `saved-${key}`, text, icon, key: shown, primary: key === "enter", onClick: (_e, cx) => this.act(key, r, cx) });
    return v_flex().id("m-project-detail").flex_none().gap(6).px(12).py(10)
      .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "05")).text_size(TEXT.body)
      .child(label(r.name).font_semibold().text_size(TEXT.title).text_color(t.foreground))
      // A card already shows its summary, so the grid gets the room.
      .when(Boolean(a.summary) && !cards, (el) => el.child(div().max_h(51).overflow_hidden().whitespace_normal().line_height("17px").text_color(t.muted).child(a.summary)))
      .child(mono(label(r.isUrl ? r.url : shortPath(r.path, home(), 64)).text_size(TEXT.label).text_color(t.dim)).tooltip(r.url ?? r.path))
      .when(r.gone, (el) => el.child(div().text_size(TEXT.label).text_color(t.muted).child("The file is no longer on disk.")))
      .child(h_flex().flex_wrap().items_center().gap(4)
        .when(!r.gone, (el) => el.child(act("enter", "Open", this.isExternal(r) ? "external-link" : "eye", "↵")))
        .when(!r.gone && this.canAnnotate(r), (el) => el.child(act("a", "Annotate", "plannotator")))
        .child(act("p", a.pinned ? "Unpin" : "Pin", a.pinned ? "pin-off" : "pin").when(busy, (el) => el.opacity(0.64)))
        .child(act("x", armed ? "Press again to remove" : "Remove", "trash-2").when(busy, (el) => el.opacity(0.64))
          .tooltip("Remove from Artifacts. The file stays on disk.")));
  }

  // The thumbnail box's width, from the grid's own sums (grid px 10, gap 8, card p 6 + border 1).
  thumbBoxWidth() {
    const w = Math.max(240, this.panelWidth || 420), cols = this.gridCols();
    return Math.max(80, Math.floor((w - 20 - (cols - 1) * 8) / cols) - 14);
  }

  // A picture laid over the whole box like CSS object-fit: cover (top kept for pages, centred for photos).
  coverImage(path, anchor = "top") {
    // panelWidth only moves in 24 px steps, so the box may be ~12 px wider or narrower than measured: draw past it (the box
    // clips it), so no bar ever shows. A page starts at its left edge, where its words do; a photo is cut on both sides.
    const page = anchor === "top", spare = page ? 16 : 40;
    const rc = coverRect(this.thumbBoxWidth() + spare, THUMB_BOX_H, THUMB_W, THUMB_H, anchor);
    return image(path).absolute().left(page ? 0 : rc.left - spare / 2).top(rc.top).w(rc.w).h(rc.h);
  }

  // The type under a card's name; a PDF adds its page count once read.
  cardTypeLabel(r) {
    const pages = r.previewKind === "pdf" ? this.pdfPages?.get(this.thumbKey(r)) : null;
    return pages ? `PDF · ${pages} ${pages === 1 ? "page" : "pages"}` : r.typeLabel;
  }

  artifactThumb(r, t) {
    const kind = r.previewKind, key = this.thumbKey(r);
    const box = h_flex().relative().flex_none().h(THUMB_BOX_H).w_full().min_w(0).items_center().justify_center().overflow_hidden()
      .rounded(RADIUS.md).border_1().border_color(alpha(t.foreground, "10")).bg(t.background);
    if (kind === "image") {
      const cover = this.qlThumbs.get(key);
      if (cover && /\.svg$/i.test(cover)) return box.child(image(cover).size_full());
      if (cover) return box.child(this.coverImage(cover, "center"));
      const cached = this.cached.get(this.imageKey(r));
      return box.child(cached
        ? image(cached).size_full()
        : svg(`${MOD}/icons/image.svg`).size(22).text_color(t.dim));
    }
    if (kind === "audio") {
      return box.child(v_flex().items_center().gap(6)
        .child(h_flex().size(32).items_center().justify_center().rounded_full().bg(alpha(t.foreground, "12"))
          .child(svg(`${MOD}/icons/play.svg`).size(14).text_color(t.foreground)))
        .child(div().text_size(TEXT.micro).text_color(t.dim).child(r.typeLabel)));
    }
    if (kind === "html" || kind === "pdf" || kind === "video") {
      const ql = this.qlThumbs.get(key);
      if (ql) {
        return box
          .child(this.coverImage(ql, "top"))
          .when(kind === "video", (el) => el.child(h_flex().absolute().size(30).items_center().justify_center().rounded_full()
            .bg(alpha("#000000", "99")).border_1().border_color(alpha("#ffffff", "40"))
            .child(svg(`${MOD}/icons/play.svg`).size(13).text_color("#ffffff"))));
      }
      if (kind === "video") {
        return box.child(v_flex().items_center().gap(6)
          .child(h_flex().size(32).items_center().justify_center().rounded_full().bg(alpha(t.foreground, "12"))
            .child(svg(`${MOD}/icons/play.svg`).size(14).text_color(t.foreground)))
          .child(div().text_size(TEXT.micro).text_color(t.dim).child(r.typeLabel)));
      }
      if (kind === "html") {
        const htmlTitle = this.htmlTitles.get(key) || r.name;
        return box.items_stretch().justify_start().child(v_flex().size_full().min_w(0)
          .child(h_flex().h(18).px(8).gap(4).items_center().border_b(1).border_color(alpha(t.foreground, "0e")).bg(alpha(t.foreground, "05"))
            .child(svg(`${MOD}/icons/globe.svg`).size(10).flex_none().text_color(t.ansi4))
            .child(label(r.name).flex_1().text_size(TEXT.micro).text_color(t.dim)))
          .child(v_flex().flex_1().p(8).gap(4).justify_center().min_w(0)
            .child(div().text_size(TEXT.label).font_semibold().text_color(alpha(t.foreground, "e6")).whitespace_normal().child(htmlTitle))
            .child(div().text_size(TEXT.micro).text_color(t.dim).child("HTML page"))));
      }
      // PDF without a picture: a page card with its mark, name and page count (Plannotator's PdfPage).
      const pages = this.pdfPages?.get(key);
      return box.items_end().child(v_flex().w("72%").h(THUMB_BOX_H - 10).px(10).pt(10).gap(5).overflow_hidden()
        .rounded_t(RADIUS.sm).bg(t.raised).border_1().border_color(alpha(t.foreground, "12"))
        .child(h_flex().gap(4).items_center()
          .child(svg(`${MOD}/icons/file-text.svg`).size(11).flex_none().text_color(t.ansi1))
          .child(mono(div().text_size(TEXT.micro).font_semibold().text_color(t.ansi1).child("PDF"))))
        .child(div().text_size(TEXT.label).font_semibold().text_color(alpha(t.foreground, "e6")).whitespace_normal().child(r.name.replace(/\.pdf$/i, "")))
        .when(Boolean(pages), (el) => el.child(div().text_size(TEXT.micro).text_color(t.dim).child(`${pages} ${pages === 1 ? "page" : "pages"}`))));
    }
    if (kind === "url" && this.isExternal(r)) return box.items_stretch().justify_start().child(this.unfurlFace(r, t));
    if (kind === "url") {
      const shot = this.qlThumbs.get(key);
      if (shot) return box.child(this.coverImage(shot, "top"));
      const host = (/^https?:\/\/([^/?#]+)/.exec(r.url ?? "")?.[1]) || r.name;
      return box.items_stretch().justify_start().child(v_flex().size_full().min_w(0)
        .child(h_flex().h(18).px(8).gap(4).items_center().border_b(1).border_color(alpha(t.foreground, "0e")).bg(alpha(t.foreground, "05"))
          .child(svg(`${MOD}/icons/globe.svg`).size(10).flex_none().text_color(t.ansi4))
          .child(label(host).flex_1().text_size(TEXT.micro).text_color(t.dim)))
        .child(v_flex().flex_1().p(8).gap(3).justify_center().min_w(0)
          .child(label(r.name).text_size(TEXT.label).font_medium().text_color(alpha(t.foreground, "e6")))
          .when(Boolean(r.dir), (el) => el.child(mono(label(r.dir).text_size(TEXT.micro).text_color(t.dim))))));
    }
    const face = this.excerpts.get(key);
    if (face?.kind === "markdown" && face.source) return box.items_stretch().justify_start().child(this.markdownFace(r, face, t));
    if (face?.kind === "doc") return box.items_stretch().justify_start().child(this.docFace(r, face, t));
    if (face?.kind === "table") return box.items_stretch().justify_start().child(this.tableFace(face, t));
    if (face?.kind === "code") return box.items_stretch().justify_start().child(this.codeFace(face, t));
    return box.child(v_flex().items_center().gap(5)
      .child(svg(`${MOD}/icons/${r.category === "documents" ? "file-text" : "file"}.svg`).size(20).text_color(t.dim))
      .child(div().text_size(TEXT.micro).text_color(t.dim).child(r.typeLabel)));
  }

  // A saved Markdown file's first lines, formatted by the renderer its preview uses. The box cuts off what doesn't fit.
  markdownFace(r, face, t) {
    return div().size_full().min_w(0).px(10).pt(8).overflow_hidden().bg(t.raised).rounded(RADIUS.md).text_size(TEXT.micro).text_color(alpha(t.foreground, "d9"))
      .child(TextView.markdown(`m-card-md-${r.id}`, face.source).selectable(false).scrollable(false).raw_html(false).text_size(TEXT.micro)
        // A link is part of the picture: pressing it opens the artifact like the rest of the card.
        .on_link_click((_url, cx) => { if (this.previewItem !== r) this.openPreview(r, cx); }));
  }

  // Markdown or text as a small rendered page: title, headings, paragraphs and (ticked) list items.
  // Every line keeps its own height (flex_none + a fixed line height), so lines never squeeze into
  // each other in the fixed box; whatever does not fit is cut cleanly at the box's bottom edge.
  docFace(r, face, t) {
    const blocks = face.blocks;
    const titled = blocks[0]?.kind === "h1";
    const title = !titled && face.markdown ? r.name.replace(/\.[^.]+$/, "") : null;
    const row = (el, lh) => el.flex_none().min_w(0).line_height(`${lh}px`);
    const tick = (checked) => h_flex().flex_none().size(7).mt(2).items_center().justify_center().rounded(2).border_1()
      .border_color(checked ? t.accent : alpha(t.foreground, "40")).when(checked, (el) => el.bg(t.accent));
    const line = (b) => {
      const s = DOC_LINE[b.kind] ?? DOC_LINE.p;
      if (b.kind === "h1") return row(div(), s.lh).h(s.lh).text_size(s.size).font_semibold().text_color(t.foreground).truncate().child(b.text);
      if (b.kind === "h2") return row(div(), s.lh).h(s.lh).mt(2).text_size(s.size).font_semibold().text_color(alpha(t.foreground, "d9")).truncate().child(b.text);
      if (b.kind === "li") {
        return row(h_flex(), s.lh).h(s.lh).items_start().gap(4)
          .child(b.checked === undefined ? div().flex_none().size(3).mt(4).ml(1).rounded_full().bg(alpha(t.foreground, "80")) : tick(b.checked))
          .child(div().flex_1().min_w(0).text_size(s.size).line_height(`${s.lh}px`).text_color(b.checked ? t.dim : alpha(t.foreground, "b3")).truncate().child(b.text));
      }
      if (!face.markdown) return mono(row(div(), s.lh).h(s.lh).text_size(s.size).text_color(alpha(t.foreground, "99")).whitespace_nowrap().truncate().child(b.text));
      // A paragraph wraps to at most two whole lines.
      return row(div(), s.lh).max_h(s.lh * 2).overflow_hidden().text_size(s.size).text_color(alpha(t.foreground, "99")).whitespace_normal().child(b.text);
    };
    return v_flex().size_full().min_w(0).px(10).pt(8).gap(2).overflow_hidden().bg(t.raised)
      .when(Boolean(title), (el) => el.child(row(div(), DOC_LINE.h1.lh).h(DOC_LINE.h1.lh).text_size(DOC_LINE.h1.size).font_semibold().text_color(t.foreground).truncate().child(title)))
      .children(blocks.slice(0, 8).map(line));
  }

  // A sign-in site's link drawn like a shared-link unfurl: the site's mark and name, a kicker, the title from the URL.
  unfurlFace(r, t) {
    const c = linkCard(r.url);
    const initial = (c.site.match(/[A-Za-z0-9]/)?.[0] ?? "?").toUpperCase();
    return h_flex().size_full().min_w(0).overflow_hidden().bg(t.raised)
      .child(div().flex_none().w(4).h_full().bg(c.brand))
      .child(v_flex().flex_1().min_w(0).h_full().px(10).pt(9).pb(8).gap(5).overflow_hidden()
        .child(h_flex().flex_none().h(18).gap(6).items_center().min_w(0)
          .child(h_flex().flex_none().size(18).items_center().justify_center().rounded(RADIUS.sm).bg(c.brand)
            .child(div().text_size(TEXT.micro).font_semibold().line_height("12px").text_color("#ffffff").child(initial)))
          .child(label(c.site).flex_1().text_size(TEXT.micro).font_medium().line_height("14px").text_color(alpha(t.foreground, "b3"))))
        .when(Boolean(c.kicker), (el) => el.child(label(c.kicker).flex_none().h(12).text_size(TEXT.micro).line_height("12px").font_medium().text_color(t.dim)))
        .child(div().flex_none().min_w(0).max_h(34).overflow_hidden().text_size(TEXT.body).line_height("17px").font_semibold()
          .whitespace_normal().text_color(t.foreground).child(c.title))
        .when(Boolean(c.sub), (el) => el.child(mono(label(c.sub).flex_none().h(12).text_size(TEXT.micro).line_height("12px").text_color(t.dim)))));
  }

  // CSV/TSV as a small table: a header row and the first rows, cells cut short.
  tableFace(face, t) {
    const cols = Math.max(1, ...face.rows.map((row) => row.length));
    const numeric = (s) => /^[-+$€£]?\d[\d,.\s]*%?$/.test(s);
    return v_flex().size_full().min_w(0).overflow_hidden().bg(t.raised)
      .children(face.rows.slice(0, 6).map((row, ri) => h_flex().w_full().min_w(0).h(17).flex_none().items_center()
        .border_b(1).border_color(alpha(t.foreground, ri === 0 ? "1c" : "0c"))
        .when(ri === 0, (el) => el.bg(alpha(t.foreground, "0a")))
        .children(Array.from({ length: cols }, (_, ci) => {
          const s = row[ci] ?? "";
          return div().flex_1().min_w(0).px(5).h_full().flex().items_center()
            .when(ci > 0, (el) => el.border_l(1).border_color(alpha(t.foreground, "0c")))
            .child(div().min_w(0).w_full().truncate().text_size(TEXT.micro)
              .when(ri === 0, (el) => el.font_semibold().text_color(alpha(t.foreground, "d9")))
              .when(ri > 0, (el) => el.text_color(alpha(t.foreground, "a6")))
              .when(ri > 0 && numeric(s), (el) => mono(el.text_right()))
              .child(s));
        }))));
  }

  // Code: the first lines in monospace on the code background, with its language in a small tag.
  codeFace(face, t) {
    return div().relative().size_full().min_w(0).overflow_hidden().bg(alpha(t.foreground, "06"))
      .child(mono(v_flex().size_full().min_w(0).px(8).pt(7).gap(1)
        .children(face.lines.slice(0, 7).map((ln) => div().h(13).line_height("13px").min_w(0).whitespace_nowrap().overflow_hidden()
          .text_size(TEXT.micro).text_color(face.lang !== "Diff" ? alpha(t.foreground, "b3") : /^(\+\+\+|---) /.test(ln) ? t.foreground
            : ln[0] === "+" ? t.ansi2 : ln[0] === "-" ? t.ansi1 : t.dim).child(ln || " ")))))
      .child(badge(t, undefined, face.lang, { ruled: true }).absolute().right(5).bottom(5).bg(t.raised));
  }

  artifactCard(r, v, t) {
    const selected = v.selId === r.id;
    const ringed = selected && this.usingKeys && this.listFocus?.is_focused();
    const external = this.isExternal(r);
    const annotatable = !external && !r.gone && this.canAnnotate(r);
    const savable = this.canSave(r), saved = savable && this.isSaved(r);
    const thumb = this.artifactThumb(r, t);
    const showCorner = this.hoverCard === r.id || selected;
    const face = external && showCorner
      ? thumb.child(h_flex().absolute().top(6).right(6).size(BADGE.md.h).items_center().justify_center().rounded(RADIUS.sm)
        .bg(alpha(t.background, "e6")).border_1().border_color(alpha(t.foreground, "26"))
        .accessibility_label("Opens in your browser")
        .child(svg(`${MOD}/icons/arrow-up-right.svg`).size(12).text_color(t.foreground)))
      : annotatable && showCorner
        ? thumb.child(h_flex().id(`m-art-ann-${r.id}`).absolute().top(6).right(6).size(BADGE.md.h).items_center().justify_center().rounded(RADIUS.sm)
          .bg(alpha(t.background, "eb")).border_1().border_color(alpha(t.foreground, "28")).cursor_pointer()
          .role("button").accessibility_label("Annotate in Plannotator").tooltip("Annotate in Plannotator (a)")
          .hover((s) => s.bg(alpha(t.accent, "33")).border_color(t.accent))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.usingKeys = false;
            this.openPlannotator(r, cx);
          })
          // The icon draws in currentColor: give the svg its own colour, or it comes out blank.
          .child(svg(`${MOD}/icons/plannotator.svg`).size(12).flex_none().text_color(t.foreground)))
        : thumb;
    // Beside the corner mark, when there is one. A saved card keeps its check.
    if (savable && (showCorner || saved)) {
      face.child(h_flex().id(`m-art-save-${r.id}`).absolute().top(6).right(showCorner && (external || annotatable) ? 30 : 6).size(BADGE.md.h).items_center().justify_center().rounded(RADIUS.sm)
        .bg(alpha(t.background, "eb")).border_1().border_color(alpha(t.foreground, "28"))
        .role("button").accessibility_label(saved ? "Saved to the project" : "Save to the project").tooltip(saved ? "Saved to the project" : "Save to the project (s)")
        .when(!saved, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.accent, "33")).border_color(t.accent)))
        .on_click((_e, cx) => { cx.stop_propagation(); this.usingKeys = false; this.save(r, cx); })
        .child(svg(`${MOD}/icons/${saved ? "check" : "bookmark"}.svg`).size(12).flex_none().text_color(t.foreground)));
    }

    return v_flex().id(`m-art-${r.id}`).flex_1().min_w(0).p(6).gap(6).rounded(RADIUS.lg).border_1().cursor_pointer()
      .border_color(ringed ? t.accent : selected ? alpha(t.foreground, "26") : alpha(t.foreground, "10"))
      .when(selected, (s) => s.bg(alpha(t.foreground, "12")))
      .when(!selected, (s) => s.bg(alpha(t.foreground, "04")).hover((h) => h.bg(alpha(t.foreground, "0a")).border_color(alpha(t.foreground, "1e"))))
      .on_click((_e, cx) => { this.usingKeys = false; this.openPreview(r, cx); })
      .when(external || annotatable || savable, (el) => el.on_hover((on, cx) => {
        const next = on ? r.id : this.hoverCard === r.id ? null : this.hoverCard;
        if (next !== this.hoverCard) { this.hoverCard = next; cx.notify(); }
      }))
      .child(face)
      .child(v_flex().min_w(0).gap(1).px(2)
        .child(label(r.name).text_size(TEXT.body).font_medium().text_color(t.foreground))
        .child(h_flex().items_center().gap(6)
          .child(label(this.cardTypeLabel(r)).flex_1().text_size(TEXT.label).text_color(t.dim))
          .child(mono(div().flex_none().text_size(TEXT.micro).text_color(alpha(t.foreground, "66")).child(r.age)))));
  }

  artifactsGrid(v, t) {
    const st = this.state;
    const cols = this.gridCols();
    const children = [], limit = Math.max(this.artRows ?? ART_PAGE_ROWS, this.artRowsFor(v) + 2);
    let cardRows = 0, hidden = 0;
    if (v.empty) {
      const filtered = this.ui.q ? "Nothing matches that filter" : null;
      const info = !st.error && !filtered && st.data && v.category !== "all"
        ? { icon: "search", title: `No ${v.category} in this session`, help: "Pick another category above." }
        : this.emptyInfo("artifacts", filtered);
      children.push(emptyState(t, info));
    } else {
      (v.sections ?? []).forEach((sec, si) => {
        if (cardRows >= limit) { hidden += sec.gone && sec.isClosed ? 0 : sec.items.length; return; }
        if (sec.gone) {
          const selected = v.selId === GONE.id;
          children.push(sectionHead(t, "m-art-gone", sec.label, { px: 4, arrow: `${MOD}/icons/chevron-${sec.isClosed ? "right" : "down"}.svg`,
            toggle: (cx) => { this.usingKeys = false; this.toggle(GONE.id, cx); } })
            .mt(si === 0 ? 4 : 12).mb(6).rounded(RADIUS.md).border_1().border_color(selected && this.usingKeys ? t.accent : "#00000000")
            .when(selected, (s) => s.bg(alpha(t.foreground, "12")))
            .accessibility_label(`${sec.label}, ${sec.count} ${sec.count === 1 ? "file" : "files"}`)
            .tooltip("Files the agent named that are no longer on disk")
            .child(count(t, sec.count)));
          if (sec.isClosed) return;
        } else children.push(sectionLabel(t, sec.label).px(4).pt(si === 0 ? 4 : 12).pb(6));
        for (let i = 0; i < sec.items.length; i += cols) {
          if (cardRows >= limit) { hidden += sec.items.length - i; break; }
          cardRows++;
          const slice = sec.items.slice(i, i + cols);
          children.push(h_flex().w_full().min_w(0).gap(8).mb(8).children(
            Array.from({ length: cols }, (_, j) => slice[j] ? this.artifactCard(slice[j], v, t) : cardGap())
          ));
        }
      });
    }
    // Only a window of card rows is built: a long session used to build every card (3,800 elements for 305 artifacts)
    // on every repaint, hover and key press. The window grows as the grid is scrolled or the selection walks past it.
    if (hidden > 0) children.push(div().id("m-art-more").px(4).py(8).text_size(TEXT.label).text_color(t.dim).text_center()
      .child(`${hidden} more\u2026`));
    return v_flex().flex_1().min_h(0).w_full()
      .child(this.categoryBar(v, t))
      .child(v_flex().id("m-art-grid").flex_1().min_h(0).w_full().px(10).py(4).overflow_y_scrollbar().track_scroll(this.artScroll)
        .on_mouse_down("left", () => { this.usingKeys = false; this.listFocus.focus(); })
        .on_scroll_wheel((_e, cx) => this.growArtWindow(cx))
        .children(children));
  }

  // Grow the grid's window by a page once the scroll comes within a screen of its end.
  growArtWindow(cx) {
    const h = this.artScroll;
    if (!h?.offset) return;
    const y = h.offset().y, view = h.viewport_size().height, all = h.content_size().height;
    if (y + view * 2 < all) return;
    this.artRows += ART_PAGE_ROWS;
    this.moreArtifacts(cx); // pictures for the cards that just came into the window
    cx.notify();
  }

  // Grid rows (of `cols` cards) the window must hold for the selected card to be drawn.
  artRowsFor(v) {
    if (v.view !== "artifacts" || !v.selId) return 0;
    const cols = this.gridCols();
    let rows = 0;
    for (const sec of v.sections ?? []) {
      const at = sec.items.findIndex((r) => r.id === v.selId);
      if (at >= 0) return rows + Math.floor(at / cols) + 1;
      rows += Math.ceil(sec.items.length / cols);
    }
    return 0;
  }

  browserDialogBox(t) {
    const d = this.bDialog;
    if (!d) return null;
    const btn = (id, text, primary, fn) => button(t, id, { variant: primary ? "primary" : "outline", text, surface: "card", act: (cx) => { fn(); cx.notify(); } });
    const leave = d.kind === "beforeunload";
    return div().absolute().top(0).left(0).size_full().flex().items_start().justify_center().pt(32).bg("#00000066")
      .on_mouse_down("left", () => this.keepClickFocus())
      .child(v_flex().w(340).max_w("90%").p(14).gap(10).rounded(RADIUS.lg).bg(t.popover).border_1().border_color(t.border)
        .child(div().text_size(TEXT.body).text_color(t.foreground).whitespace_normal().child(leave ? "Leave this page?" : d.message || " "))
        .when(d.kind === "prompt", (el) => el.child(Input.new(this.dialogInput).h(ROW.md).text_size(TEXT.body)))
        .child(h_flex().gap(6).justify_end()
          .when(d.kind !== "alert", (el) => el.child(btn("m-dlg-cancel", leave ? "Stay" : "Cancel", false, () => this.answerBrowserDialog(false))))
          .child(btn("m-dlg-ok", leave ? "Leave" : "OK", true, () => this.answerBrowserDialog(true)))));
  }

  browserViewport(t, r, st, openExternal) {
    if (this.bError) {
      const ql = st.qlLarge || this.thumbOf(r);
      return v_flex().size_full().p(16).gap(10).items_center().justify_center().bg(t.background)
        .when(Boolean(ql), (el) => el.child(h_flex().flex_1().min_h(140).w_full().items_center().justify_center().overflow_hidden()
          .rounded(RADIUS.lg).border_1().border_color(alpha(t.foreground, "16")).bg(t.chrome).child(image(ql).max_w_full().max_h_full())))
        .child(div().text_size(TEXT.label).text_color(t.ansi1).text_center().whitespace_normal().child(this.bError))
        .child(h_flex().gap(6)
          .child(actionButton(t, { id: "b-retry", text: "Retry", icon: "refresh-cw", onClick: (_e, cx) => st.kind === "plannotator" ? (st.plannotator?.url ? this.browserOpen(st.plannotator.url, cx) : this.openPlannotator(r, cx)) : r.isUrl || !this.machineOf(r) ? this.browserOpen(r.isUrl ? r.url : fileUrl(r.path), cx) : this.openPreview(r, cx) }))
          .child(actionButton(t, { id: "b-ext", text: "Open in Browser", icon: "external-link", primary: true, onClick: openExternal })));
    }
    const layer = (f) => image(f.file).absolute().top(0).left(0).w_full().h_full();
    const layers = [...(this.bIncoming ? [layer(this.bIncoming)] : []), ...this.bFrames.map(layer)];
    const dialog = this.browserDialogBox(t);
    const area = div().id("m-browser-view").relative().size_full().min_h(0).overflow_hidden()
      .bg(t.background)
      .when(this.bCursor === "pointer", (el) => el.cursor_pointer())
      .when(this.bCursor === "text", (el) => el.cursor_text())
      .track_focus(this.browserFocus).tab_index(0).key_context(BROWSER_CTX)
      .on_size_change((size, cx) => {
        if (!size?.width || !size?.height) return;
        const z = Number(settings()?.zoom) || 1;
        const w = Math.max(240, Math.round(size.width / z));
        const h = Math.max(180, Math.round(size.height / z));
        const physW = Math.round(size.width);
        const physH = Math.round(size.height);
        const rawChanged = Math.abs(physW - (this.bRawSize.width || 0)) >= 2 || Math.abs(physH - (this.bRawSize.height || 0)) >= 2;
        this.bRawSize = size;
        if (Math.abs(w - this.bCssSize.w) >= 2 || Math.abs(h - this.bCssSize.h) >= 2 || rawChanged) {
          this.bCssSize = { w, h };
          if (!this.browserRequest?.start) this.browserSend({ t: "resize", w, h, physW, physH });
        }
        this.browserRequest?.start?.(cx);
      })
      .on_mouse_down("left", (e, cx) => { if (this.bDialog) return; this.browserFocus.focus(); this.browserMouse("mousePressed", e, cx, "left"); cx.stop_propagation(); })
      .on_mouse_down("right", (e, cx) => { this.browserFocus.focus(); this.browserMouse("mousePressed", e, cx, "right"); cx.stop_propagation(); })
      .on_window_mouse_up("left", (e, cx) => { if (this.bButtons & 1) this.browserMouse("mouseReleased", e, cx, "left"); })
      .on_window_mouse_up("right", (e, cx) => { if (this.bButtons & 2) this.browserMouse("mouseReleased", e, cx, "right"); })
      .on_window_mouse_move((e, cx) => { if (this.bButtons) this.browserMouse("mouseMoved", e, cx); })
      .on_mouse_move((e, cx) => { if (!this.bButtons) this.browserMouse("mouseMoved", e, cx); })
      .on_scroll_wheel((e, cx) => this.browserWheel(e, cx))
      .on_key_down((e, cx) => { if (this.browserKey(e, cx)) cx.stop_propagation(); })
      .children(layers.length ? layers : [
        v_flex().size_full().items_center().justify_center().gap(6)
          .child(div().text_size(TEXT.body).text_color(t.dim).child(this.bStatus || "Loading page…")),
      ])
      .when(Boolean(dialog), (el) => el.child(dialog));
    for (const k of BROWSER_CLAIMED) area.on_action(`mentions-browser::${k}`, (_e, cx) => this.browserClaimed(k, cx));
    return area;
  }

  audioPreview(t, r, st) {
    const a = st.audio ?? { playing: false, time: 0, duration: 0, rate: 1, volume: 1, muted: false, ended: false };
    const pct = audioProgress(a.time, a.duration);
    const pctStr = `${(pct * 100).toFixed(2)}%`;
    const typeLabel = r.typeLabel || fileTypeLabel(r);
    const shownPath = shortPath(r.path ?? "", this.state.home ?? home(), 64);
    const rateLabel = `${Number(a.rate || 1)}×`;
    const audioBtn = (id, tipText, act, o) => mono(button(t, id, { size: "compact", surface: "card", ...o, act })).accessibility_label(tipText).tooltip(tipText);
    const skipBtn = (id, labelText, delta) => audioBtn(id, `Seek ${labelText}`, (cx) => this.audioSkip(delta, cx), { variant: "outline", text: labelText });
    const spedUp = Boolean(a.rate && Math.abs(a.rate - 1) > 0.05);

    return v_flex().id("m-audio-player").size_full().p(20).items_center().justify_center().bg(t.background)
      .child(v_flex().w_full().max_w(420).p(18).gap(14).rounded(RADIUS.lg)
        .bg(t.chrome).border_1().border_color(alpha(t.foreground, "14"))
        .child(h_flex().gap(8).items_center().min_w(0)
          .child(badge(t, undefined, typeLabel, { size: "md", strong: true }))
          .child(label(r.name).flex_1().text_size(TEXT.title).font_semibold().text_color(t.foreground)))
        .child(v_flex().gap(6)
          .child(div().id("m-audio-bar").w_full().h(18).flex().items_center().cursor_pointer()
            .role("slider").accessibility_label("Audio timeline")
            .on_mouse_down("left", (e, cx) => {
              const w = e.bounds?.width || 0;
              const x = e.local_position?.x ?? 0;
              if (w > 0 && a.duration > 0) this.audioSeek(Math.max(0, Math.min(1, x / w)) * a.duration, cx);
            })
            .child(div().relative().w_full().h(6).rounded_full().bg(alpha(t.foreground, "16")).overflow_hidden()
              .child(div().h_full().w(pctStr).rounded_full().bg(t.accent))))
          .child(h_flex().justify_between().items_center()
            .child(mono(div().id("m-audio-time").text_size(TEXT.label).text_color(t.muted).child(formatAudioTime(a.time))))
            .child(mono(div().id("m-audio-duration").text_size(TEXT.label).text_color(t.dim).child(a.duration > 0 ? formatAudioTime(a.duration) : "–:––")))))
        .child(h_flex().gap(8).items_center().justify_between()
          .child(h_flex().gap(6).items_center()
            .child(skipBtn("m-audio-back", "-10s", -10))
            .child(h_flex().id("m-audio-play").size(36).flex_none().items_center().justify_center().rounded_full()
              .bg(t.accent).cursor_pointer()
              .role("button").accessibility_label(a.playing ? "Pause (Space)" : "Play (Space)").tooltip(a.playing ? "Pause (Space)" : "Play (Space)")
              .hover((s) => s.opacity(0.9))
              .on_click((_e, cx) => this.audioToggle(cx))
              .child(svg(`${MOD}/icons/${a.playing ? "pause" : "play"}.svg`).size(15).flex_none().text_color(t.background)))
            .child(skipBtn("m-audio-fwd", "+10s", 10)))
          .child(h_flex().gap(6).items_center()
            .child(audioBtn("m-audio-rate", "Playback speed (r)", (cx) => this.audioCycleRate(cx), { text: rateLabel, on: spedUp, color: spedUp ? t.accent : undefined }))
            .child(audioBtn("m-audio-mute", a.muted ? "Unmute (m)" : "Mute (m)", (cx) => this.audioToggleMute(cx),
              { icon: `${MOD}/icons/${a.muted ? "volume-x" : "volume-2"}.svg`, on: Boolean(a.muted), color: a.muted ? t.accent : undefined }))))
        .when(Boolean(shownPath), (el) => el.child(mono(label(shownPath).text_size(TEXT.micro).text_color(t.dim))))
        .child(div().text_size(TEXT.micro).text_color(t.dim).child("Space play/pause · ←/→ seek 5s · m mute · r speed")));
  }

  previewView(t, opts = {}) {
    const { inBrowser = false, expanded = false, split = false } = opts;
    const r = this.previewItem, st = this.previewState ?? { loading: true, kind: previewKind(r), mode: "preview" };
    const kind = st.kind;
    const isPlannotator = kind === "plannotator";
    const plannotatorUrl = st.plannotator?.url || "";
    const isLiveWeb = (kind === "html" || kind === "url" || (isPlannotator && Boolean(plannotatorUrl))) && st.mode === "preview";
    const canToggleSource = (kind === "markdown" || kind === "html") && st.text != null;
    const shownPath = isPlannotator
      ? (plannotatorUrl || (r.isUrl ? r.url : r.path ?? ""))
      : r.isUrl ? (st.external ? r.url : this.bNav.url || r.url) : (this.state.data?.home && r.path?.startsWith(this.state.data.home + "/") ? "~" + r.path.slice(this.state.data.home.length) : r.path ?? "");
    const titleText = isPlannotator ? r.name : (isLiveWeb && this.bNav.title ? this.bNav.title : r.name);
    const openExternal = () => {
      if (st.external) return this.openExternally(r.url);
      if (isPlannotator && plannotatorUrl) {
        if (st.plannotator) st.plannotator.detached = true;
        this.openExternally(plannotatorUrl);
      } else if (r.isUrl) this.openExternally(isBrowserUrl(this.bNav.url) ? this.bNav.url : r.url);
      else this.openDefault(r.path, this.machineOf(r));
    };
    const nav = this.previewNav();
    const showNav = Boolean(nav && nav.index >= 0 && nav.total > 1);
    const navPos = showNav ? `${nav.index + 1} / ${nav.total}` : "";
    const iconBtn = (id, icon, tipText, disabled, onClick) => button(t, `m-p-${id}`, { size: split && this.panelWidth < 1000 ? "micro" : "xs", icon: `${MOD}/icons/${icon}.svg`, label: tipText, disabled })
      .tooltip(tipText).when(!disabled, (el) => el.cursor_pointer().on_click(onClick));

    const topBar = v_flex().relative().flex_none().border_b(1).border_color(alpha(t.foreground, "12"))
      .child(h_flex().h(36).px(8).gap(4).items_center()
        .when(!split, (el) => el.child(button(t, "m-preview-back", { text: "Back", icon: `${MOD}/icons/arrow-left.svg`, label: "Back to Artifacts", act: (cx) => this.closePreview(cx) })))
        .when(split && isPlannotator, (el) => el.child(iconBtn("close", "x", "Close Plannotator", false, (_e, cx) => this.closePreview(cx))))
        .when(isLiveWeb, (el) => el
          .when(!split, (s) => s.child(div().w(1).h(14).mx(2).flex_none().bg(alpha(t.foreground, "14"))))
          .when(this.bNav.canBack || this.bNav.canForward, (nav) => nav
            .child(iconBtn("back", "arrow-left", "Back in page (⌥←)", !this.bNav.canBack, () => this.browserSend({ t: "back" })))
            .child(iconBtn("fwd", "arrow-right", "Forward in page (⌥→)", !this.bNav.canForward, () => this.browserSend({ t: "forward" }))))
          .child(iconBtn("reload", "refresh-cw", "Reload (⌘R)", false, () => this.browserSend({ t: "reload" }))))
        .when(isPlannotator, (el) => el
          .child(badge(t, undefined, st.plannotator?.terminal ? `Plannotator → ${st.plannotator.agentTitle}` : "Plannotator",
            { size: "md", color: t.accent, strong: true, icon: `${MOD}/icons/plannotator.svg` })))
        .child(label(titleText).flex_1().px(4).text_size(TEXT.body).font_medium().text_color(t.foreground).tooltip(shownPath))
        .when(showNav, (el) => el
          .child(iconBtn("prev", "chevron-left", "Previous (← or [)", !nav.prev, (_e, cx) => this.stepPreview(-1, cx)))
          .child(mono(div().id("m-p-pos").flex_none().px(2).text_size(TEXT.label).text_color(t.muted).child(navPos)))
          .child(iconBtn("next", "chevron-right", "Next (→ or ])", !nav.next, (_e, cx) => this.stepPreview(1, cx)))
          .child(div().w(1).h(14).mx(2).flex_none().bg(alpha(t.foreground, "14"))))
        .when(isLiveWeb, (el) => el.child(mono(button(t, "m-p-zoom", { text: `${Math.round(this.bZoom * 100)}%`, label: "Page zoom", size: "micro", on: this.bZoom !== 1, act: (cx) => this.cycleBrowserZoom(cx) }))
          .tooltip("Cycle page scale (⌘- / ⌘+ / ⌘0)")))
        .when(canToggleSource, (el) => el.child(iconBtn("mode", st.mode === "source" ? "eye" : "code-xml", st.mode === "source" ? "Show preview (s)" : "View source (s)", false, (_e, cx) => this.togglePreviewSource(cx))))
        .when(!isPlannotator && Boolean(r.artifact), (el) => {
          const pinned = this.liveArtifact(r).pinned;
          return el.child(iconBtn("pin", pinned ? "pin-off" : "pin", pinned ? "Unpin" : "Pin", false, (_e, cx) => this.togglePin(r, cx)));
        })
        .when(split && !isPlannotator, (el) => el.child(this.armed === r.id
          ? button(t, "m-p-remove", { text: "Remove?", size: "micro", color: t.ansi1, act: (cx) => this.removeArtifact(r, cx) })
          : iconBtn("remove", "trash-2", "Remove from Artifacts. The file stays on disk. (x)", false, (_e, cx) => this.removeArtifact(r, cx))))
        .when(!isPlannotator && this.canSave(r), (el) => {
          const saved = this.isSaved(r);
          return el.child(iconBtn("save", saved ? "check" : "bookmark", saved ? "Saved to the project" : "Save to the project", saved, (_e, cx) => this.save(r, cx)));
        })
        .when(!r.gone && !isPlannotator && this.canAnnotate(r), (el) => el.child(iconBtn("annotate", "plannotator", "Annotate in Plannotator (a)", false, (_e, cx) => this.openPlannotator(r, cx))))
        .when(!isPlannotator && (kind === "markdown" || kind === "text" || kind === "html") && !this.machineOf(r), (el) => el.child(iconBtn("nvim", "square-pen", "Open in Neovim (e)", false, () => this.nvim(r))))
        .when(!r.gone && (!isPlannotator || Boolean(plannotatorUrl)), (el) => el.child(iconBtn("ext", isPlannotator || kind === "html" || r.isUrl ? "external-link" : "app-window", isPlannotator || kind === "html" || r.isUrl ? "Open in Browser (o)" : "Open in Default app (o)", false, openExternal)))
        .child(iconBtn("copy", this.copied ? "check" : "copy", this.copied ? "Copied" : (r.isUrl ? "Copy URL (y)" : "Copy path (y)"), false, (_e, cx) => this.act("y", r, cx)))
        .when(inBrowser, (el) => el.child(iconBtn("expand", expanded ? "minimize-2" : "maximize-2", expanded ? "Split view (f)" : "Expand preview (f)", false, (_e, cx) => this.browser?.setExpanded(!expanded, cx)))))
      .when(split && isLiveWeb, (el) => el.child(mono(label(this.bNav.url || shownPath).px(12).pb(6).text_size(TEXT.micro).text_color(t.dim).tooltip(this.bNav.url || shownPath))))
      .when(isLiveWeb && this.bLoading, (el) => el.child(div().absolute().bottom(0).left(0).right(0).h(2).bg(t.accent).loop("opacity", { from: 0.35, to: 1, period: 700 })));

    let body;
    if (isLiveWeb) {
      body = this.browserViewport(t, r, st, openExternal);
    } else if (st.external) {
      body = v_flex().size_full().items_center().justify_center().bg(t.background)
        .child(emptyState(t, { icon: "external-link", title: "This link opens in your browser", detail: r.url },
          actionButton(t, { id: "p-link", text: "Open in Browser", icon: "external-link", onClick: openExternal })));
    } else if (st.loading) {
      body = h_flex().size_full().items_center().justify_center().bg(t.background)
        .child(div().text_size(TEXT.body).text_color(t.dim).child(isPlannotator ? "Starting Plannotator…" : "Loading preview…"));
    } else if (st.error) {
      body = v_flex().size_full().items_center().justify_center().bg(t.background)
        .child(emptyState(t, isPlannotator
          ? { icon: "plannotator", title: "Couldn't open Plannotator", help: st.error, detail: shownPath }
          : describePreviewProblem(st.error, r.path ?? "", this.state.home ?? home()),
          !isPlannotator && !r.isUrl && !/no longer on disk/i.test(st.error)
            ? actionButton(t, { id: "p-err-open", text: "Open in Default app", icon: "app-window", primary: true, onClick: openExternal }) : null));
    } else if (kind === "audio") {
      body = this.audioPreview(t, r, st);
    } else if (kind === "image") {
      const cached = this.cached.get(this.imageKey(r));
      const pillBtn = (id, icon, text, disabled, delta) => h_flex().id(`m-p-pill-${id}`).h(24).px(8).gap(4).flex_none().items_center().rounded_full()
        .role("button").accessibility_label(text).text_size(TEXT.label).font_medium()
        .text_color(disabled ? alpha(t.foreground, "30") : t.muted)
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.foreground, "10")).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.stepPreview(delta, cx); }))
        .when(delta < 0, (el) => el.child(svg(`${MOD}/icons/${icon}.svg`).size(12).flex_none().text_color(disabled ? alpha(t.foreground, "30") : t.muted)))
        .child(div().child(text))
        .when(delta > 0, (el) => el.child(svg(`${MOD}/icons/${icon}.svg`).size(12).flex_none().text_color(disabled ? alpha(t.foreground, "30") : t.muted)));
      body = v_flex().size_full().p(12).gap(10).items_center().bg(t.background)
        .child(h_flex().flex_1().min_h(0).w_full().items_center().justify_center()
          .child(cached ? image(cached).max_w_full().max_h_full() : div().text_size(TEXT.body).text_color(t.dim).child("Preview unavailable")))
        .when(showNav, (el) => el.child(h_flex().id("m-p-pill").flex_none().h(32).px(4).gap(2).items_center().rounded_full()
          .bg(alpha(t.foreground, "0a")).border_1().border_color(alpha(t.foreground, "14"))
          .child(pillBtn("prev", "chevron-left", "Prev", !nav.prev, -1))
          .child(mono(div().px(8).text_size(TEXT.label).text_color(t.foreground).child(navPos)))
          .child(pillBtn("next", "chevron-right", "Next", !nav.next, 1))));
    } else if (kind === "markdown" && st.mode === "preview") {
      body = div().id("m-preview-md").size_full().overflow_y_scrollbar().px(14).py(12).bg(t.background)
        .child(TextView.markdown(`m-md-${this.previewSeq}-${r.path}`, st.text ?? "").selectable(true).scrollable(false).text_size(TEXT.title));
    } else if ((kind === "text" || st.mode === "source") && st.editor) {
      body = div().id("m-preview-code").size_full().min_w(0).overflow_hidden().bg(t.background)
        .on_mouse_down("left", () => this.keepClickFocus())
        .child(Editor.new(st.editor).size_full());
    } else {
      // video or pdf
      const ql = st.qlLarge;
      const note = kind === "video"
        ? "Video poster · Open in Default app to play with audio"
        : "First page preview · Open in Default app to read all pages";
      body = v_flex().size_full().p(14).gap(12).items_center().justify_center().overflow_y_scrollbar().bg(t.background)
        .when(Boolean(ql), (el) => el.child(h_flex().relative().flex_1().min_h(160).w_full().items_center().justify_center().overflow_hidden()
          .rounded(RADIUS.lg).border_1().border_color(alpha(t.foreground, "16")).bg(t.chrome)
          .child(image(ql).max_w_full().max_h_full())
          .when(kind === "video", (vEl) => vEl.child(h_flex().absolute().size(48).items_center().justify_center().rounded_full()
            .bg(alpha("#000000", "a6")).border_1().border_color(alpha("#ffffff", "4d")).cursor_pointer()
            .on_click(openExternal)
            .child(svg(`${MOD}/icons/play.svg`).size(20).text_color("#ffffff"))))))
        .when(!ql, (el) => el.child(v_flex().items_center().gap(8).py(24)
          .child(svg(`${MOD}/icons/${kind === "video" ? "film" : "file-text"}.svg`).size(28).text_color(t.dim))
          .child(div().text_size(TEXT.body).text_color(t.muted).child(r.name))))
        .child(div().text_size(TEXT.label).text_color(t.dim).text_center().whitespace_normal().child(note))
        .child(actionButton(t, { id: "p-media-open", text: "Open in Default app", icon: "app-window", primary: true, onClick: openExternal }));
    }

    return v_flex().size_full().min_h(0)
      .child(topBar)
      .child(div().flex_1().min_h(0).w_full().overflow_hidden().child(body));
  }

  inspector(v, t) {
    const d = v.detail, r = v.cur;
    if (!d) return null;
    const actBtn = (text, key, icon, shown = key) => actionButton(t, {
      id: key, text, icon, key: shown, primary: key === "enter",
      onClick: (_e, cx) => this.act(key, r, cx),
    });
    return v_flex().flex_none().gap(8).px(12).py(10)
      .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "05")).text_size(TEXT.body)
      .when(d.isImg && this.cached.has(r.path), (el) => el.child(this.preview(r, 128, t)))
      .child(h_flex().items_center().gap(8)
        .when(!d.isHeader, (el) => el.child(kindBadge(t, d.kind, d.letter, d.isUrl)))
        .when(d.isHeader && d.isFolder, (el) => el.child(svg(`${MOD}/icons/folder.svg`).size(14).flex_none().text_color(t.dim)))
        .child(label(d.name).flex_1().font_semibold().text_size(TEXT.title).text_color(t.foreground))
        .child(mono(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(d.meta))))
      .child(mono(div().w_full().min_w(0).whitespace_normal().text_size(TEXT.label).text_color(t.dim).child(d.path)))
      .child(d.isHeader ? this.hints(t, [[["↵"], "fold or unfold"], [["l"], "step in"]]) :
        h_flex().flex_wrap().items_center().gap(4)
          .when(!r?.gone, (el) => el.child(actBtn(this.isExternal(r) ? "Open" : "Preview", "enter", this.isExternal(r) ? "external-link" : "eye", "↵")))
          .when(!r?.gone && this.canAnnotate(r), (el) => el.child(actBtn("Annotate", "a", "plannotator")))
          .when(this.canSave(r), (el) => el.child(this.isSaved(r) ? badge(t, "m-saved-mark", "Saved", { size: "md", icon: `${MOD}/icons/check.svg` }) : actBtn("Save", "s", "bookmark")))
          .when(!r?.gone && !d.isUrl && !d.isImg && previewKind(r) !== "audio" && !this.machine(), (el) => el.child(actBtn("Neovim", "e", "square-pen")))
          .when(!r?.gone, (el) => el.child(actBtn("Default app", "o", "app-window")))
          .child(actBtn(this.copied ? "Copied" : "Copy path", "y", this.copied ? "check" : "copy")));
  }

  // A click anywhere in Mentions gives the keyboard to the list, so `mod:mentions` keys (⌃Tab, ⌃⌥H/L) fire wherever the click
  // landed: header, inspector, footer, markdown preview. Mouse down bubbles from the deepest element, so a control that keeps its
  // own keyboard (the source editor, the browser's dialog) marks the click on the way up, and the root leaves it alone. Those that
  // stop the event (filter box, live page, settings dialog) never reach the root.
  keepClickFocus() { this.ownClickFocus = true; }

  rootMouseDown() {
    const kept = this.ownClickFocus;
    this.ownClickFocus = false;
    if (kept) return false;
    this.usingKeys = false;
    this.activeFocus()?.focus();
    return true;
  }

  render(cx) {
    const before = this.last;
    if (!checking()) {
      this.follow();
      if (this.bPausedForHide && this.previewItem) {
        this.bPausedForHide = false;
        const kind = this.previewState?.kind ?? previewKind(this.previewItem);
        if (!this.isExternal(this.previewItem) && (kind === "html" || kind === "url") && this.previewState?.mode === "preview") {
          const item = this.previewItem, url = this.bNav.url || (item.isUrl ? item.url : fileUrl(item.path));
          cx.timer.after(0, (cx) => { if (!this.closed && this.previewItem === item) this.browserOpen(url, cx); });
        }
      }
      if (this.last !== before || Date.now() - this.lastRefreshAt > 4000) this.refresh(cx, true);
      if (this.followProject() || Date.now() - this.projectReadAt > 4000) this.refreshProject(cx);
    }
    const t = theme(), project = this.inProject(), v = this.inCalendar() ? this.calendarView() : project ? this.projectView() : this.view(), overlay = Boolean(props()?.overlay);
    const inFiles = v.view === "files";
    const hasBrowser = inFiles && Boolean(this.browser?.roots?.length);
    const browserExpanded = hasBrowser && this.browser.isExpanded();
    const el = v_flex().id("m-root").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(TEXT.title)
      .when(overlay, (s) => s.border_1().border_color(t.border).rounded(RADIUS.xl))
      .overflow_hidden().track_focus(this.listFocus).tab_index(0)
      .on_mouse_down("left", () => this.rootMouseDown())
      .on_size_change((size, cx) => {
        const z = Number(settings()?.zoom) || 1;
        const w = Math.round((size?.width ?? 420) / z);
        const crosses = (w >= SPLIT_W) !== (this.panelWidth >= SPLIT_W);
        if (crosses && this.splitView() && this.previewItem && this.previewState?.kind !== "plannotator") this.closePreview(cx, this.browserFocus.is_focused());
        if (crosses) this.hoverCard = null;
        if (crosses || Math.abs(w - this.panelWidth) >= 24) { this.panelWidth = w; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (!this.listFocus.is_focused() || e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
        const printable = /^[\x21-\x7e]$/.test(e.key_char ?? "") ? e.key_char : null;
        const key = printable || (e.key === "g" && e.modifiers?.shift ? "G" : e.key);
        this.usingKeys = true;
        if (this.key(key, cx)) cx.stop_propagation();
      });
    if (project && this.pui.q.trim()) this.searchInside(cx);
    const split = this.splitView();
    if (split) this.syncDetail(v, cx);
    else if (!hasBrowser && this.previewItem) return el.child(this.previewView(t));
    if (this.settingsDlg) el.relative();
    const rail = split ? v_flex().id("m-split-rail").w(RAIL_W).flex_none().h_full().min_h(0).overflow_hidden()
      .border_r(1).border_color(alpha(t.foreground, "18")) : el;
    if (!browserExpanded) rail.child(this.header(v, t));
    if (project) {
      // Asked for here, so only what is on screen gets a picture; each file is tried once, and a pass with nothing to do is cheap.
      if (this.inProjectCards() && !checking()) this.cacheArtifacts(v, cx);
      rail.child(this.projectList(v, t))
        // Lines that open on a click and carry their own actions need no bar, so the list gets this room.
        .when(Boolean(v.cur) && !split && !this.inCalendar(), (s) => s.child(this.projectInspector(v, t)))
        .child(div().flex_none().px(12).py(7)
          .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "06"))
          .child(this.inCalendar() || split ? this.lineHints(t) : this.hints(t, [[["↵"], "open"], [["j", "k"], "move"], [["v"], nextLayout(this.projectLayout).label.toLowerCase()], [["/"], "search"], [["1"], "session"], [["esc"], "terminal"]])));
      if (split) el.child(h_flex().size_full().min_h(0).child(rail)
        .child(v_flex().id("m-split-detail").flex_1().min_w(0).h_full().overflow_hidden().bg(t.background)
          .child(this.previewItem ? this.previewView(t, { split: true }) : h_flex().size_full().items_center().justify_center()
            .text_size(TEXT.body).text_color(t.dim).child(v.detail ? "Loading preview…" : v.cal?.count ? "Expand a group to preview an artifact" : "No artifact to preview"))));
      return el.when(Boolean(this.settingsDlg), (s) => s.child(this.settingsBox(t)));
    }
    if (inFiles) {
      return el
        .child(hasBrowser
          ? this.browser.render(t, cx)
          : v_flex().id("m-list").flex_1().min_h(0).w_full().px(6).py(6)
              .child(emptyState(t, this.emptyInfo("files", null))))
        .when(Boolean(this.settingsDlg), (s) => s.child(this.settingsBox(t)));
    }
    if (v.view === "artifacts") {
      return el.child(this.artifactsGrid(v, t))
        .child(div().flex_none().px(12).py(7)
          .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "06"))
          .child(this.hints(t, [[["↵"], "preview"], [["s"], "save"], [["1", "2", "3"], "view"], [["0"], "project"], [["esc"], "terminal"]])))
        .when(Boolean(this.settingsDlg), (s) => s.child(this.settingsBox(t)));
    }
    el.child(this.list(v, t));
    const detail = this.inspector(v, t);
    if (detail) el.child(detail);
    return el.child(div().flex_none().px(12).py(7)
      .border_t(1).border_color(alpha(t.foreground, "12")).bg(alpha(t.foreground, "06"))
      .child(this.hints(t, [[["j", "k"], "move"], [["h", "l"], "fold"], [["↵"], "preview"], [["s"], "save"], [["0"], "project"], [["esc"], "terminal"]])))
      .when(Boolean(this.settingsDlg), (s) => s.child(this.settingsBox(t)));
  }
}
