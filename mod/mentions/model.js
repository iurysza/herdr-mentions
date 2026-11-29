// Mentions, the logic with no Herdr in it: detect which agent owns a terminal, read a session (Pi, Antigravity CLI,
// Claude Code, Codex, Cursor or OpenCode) into turns and mentioned files, shape them into the rows Board G draws
// (by turn or by root), and answer the keyboard. Nothing here imports `herdr` or `gpui-kit`, so check-mentions.cjs
// runs it in plain Node. Keep it that way, and keep `export` to `export function` / `export const` (the check strips
// them and runs the file as it is).

// Supported agents and display names.
export const AGENTS = {
  pi: { id: "pi", label: "Pi" },
  agy: { id: "agy", label: "Antigravity" },
  claude: { id: "claude", label: "Claude Code" },
  codex: { id: "codex", label: "Codex" },
  cursor: { id: "cursor", label: "Cursor" },
  opencode: { id: "opencode", label: "OpenCode" },
};

const APP_MAP = {
  pi: "pi",
  antigravity: "agy", agy: "agy",
  "claude-code": "claude", claude: "claude",
  codex: "codex",
  cursor: "cursor", "cursor-agent": "cursor",
  opencode: "opencode",
};

const BIN_MAP = {
  ...APP_MAP,
  agent: "cursor",
};

// Detect which supported agent is running in a Herdr terminal from `hc get --json` (`info`) and optional `agents()` entry.
export function detectAgent(info, agentEntry = null) {
  if (info?.labels?.["pi.session.file"] || info?.labels?.["pi.session"]?.startsWith("/")) return "pi";
  for (const raw of [info?.status?.app, agentEntry?.app, agentEntry?.program?.key]) {
    const hit = typeof raw === "string" ? APP_MAP[raw.toLowerCase()] : null;
    if (hit) return hit;
  }
  const cmds = [info?.foreground?.argv?.[0], info?.foreground?.name, info?.argv?.[0]];
  for (const raw of cmds) {
    if (typeof raw !== "string" || !raw) continue;
    const base = baseName(raw).replace(/^-+/, "").toLowerCase();
    if (BIN_MAP[base]) return BIN_MAP[base];
  }
  for (const arg of [...(info?.foreground?.argv ?? []), ...(info?.argv ?? [])]) {
    if (typeof arg !== "string" || !arg || arg.startsWith("-")) continue;
    const base = baseName(arg).toLowerCase();
    if (APP_MAP[base]) return APP_MAP[base];
  }
  return null;
}

// Extract a CLI flag value (`--flag value` or `--flag=value`) from argv.
export function extractFlag(argv, flags) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== "string") continue;
    if (flags.includes(a) && typeof argv[i + 1] === "string" && !argv[i + 1].startsWith("-")) return argv[i + 1];
    for (const f of flags) {
      if (a.startsWith(f + "=")) return a.slice(f.length + 1) || null;
    }
  }
  return null;
}

// Per-agent project/session directory encoders.
export const piSessionDir = (cwd, home) => `${home}/.pi/agent/sessions/--${cwd.replace(/^\//, "").replace(/\//g, "-")}--`;
export const claudeProjectDir = (cwd, home) => `${home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9-]/g, "-")}`;
export const cursorProjectDir = (cwd, home) => `${home}/.cursor/projects/${cwd.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;

// Antigravity CLI JSON-encodes individual values inside `tool_calls[].args` (e.g. `"\"/path\""`).
export function unwrapAgyArg(v) {
  if (typeof v !== "string") return v;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("[") && v.endsWith("]")) || (v.startsWith("{") && v.endsWith("}")) || /^-?\d+(?:\.\d+)?$/.test(v)) {
    try { return JSON.parse(v); } catch { /* fall back to raw */ }
  }
  return v;
}

// File headers inside a Codex `apply_patch` body (or embedded in an `exec` wrapper).
export function parseApplyPatchPaths(text) {
  if (typeof text !== "string") return [];
  const out = [];
  for (const m of text.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to):\s*(.+)$/gm)) {
    const p = m[1].trim();
    if (p) out.push(p);
  }
  return out;
}

// One kind per way a file came up. `rank` decides which survives when one file is mentioned several ways.
export const KINDS = {
  M: { letter: "M", word: "written", rank: 4 },
  R: { letter: "R", word: "read", rank: 3 },
  S: { letter: "$", word: "in a command", rank: 2 },
  T: { letter: '"', word: "named in text", rank: 1 },
};
export const URLS = { id: "urls", label: "Links", tag: "urls", path: "URLs" };
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;
const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g;
const PATH_RE = /(?:^|[\s"'`(=:])((?:~\/|\.{1,2}\/|\/)[\w.@+\-\/]+(?::\d+|#L\d+(?:-L?\d+)?)?|[\w.\-]+(?:\/[\w.\-@+]+)+\.\w+(?::\d+|#L\d+(?:-L?\d+)?)?)/g;
const LABEL_MAX = 48, SNIPPET_BEFORE = 60, SNIPPET_AFTER = 100;

// ---- paths ----
const inside = (p, base) => Boolean(base) && (p === base || p.startsWith(base + "/"));
export const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p) => (p.lastIndexOf("/") > 0 ? p.slice(0, p.lastIndexOf("/")) : p.startsWith("/") ? "/" : "");
export const tilde = (p, home) => (home && inside(p, home) ? "~" + p.slice(home.length) : p);
export function normalize(p) {
  const out = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return (p.startsWith("/") ? "/" : "") + out.join("/");
}
export function resolvePath(p, cwd, home) {
  if (p === "~") return home;
  if (p.startsWith("~/")) return normalize(`${home}/${p.slice(2)}`);
  if (p.startsWith("/")) return normalize(p);
  return normalize(`${cwd ?? ""}/${p}`);
}
// The part of `p` below `base`, minus the file name: "" for a file straight in `base`.
const dirBelow = (p, base) => {
  const rest = p.slice(base.length + 1), cut = rest.lastIndexOf("/");
  return cut < 0 ? "" : rest.slice(0, cut);
};

// Which root a file sits in, and where it sits under it. Order matters: the worktree wins over everything it holds.
export function classify(path, { cwd, home, branch = null }) {
  if (inside(path, cwd))
    return { id: "wt", label: baseName(cwd), tag: branch ? `worktree · ${branch}` : "workspace", path: tilde(cwd, home), dir: dirBelow(path, cwd) };
  const live = `${home}/.config/herdr-app`;
  if (home && inside(path, live)) return { id: "live", label: "~/.config/herdr-app", tag: "live setup", path: "~/.config/herdr-app", dir: dirBelow(path, live) };
  const tmp = /^((?:\/private)?\/tmp\/[^/]+)\/.+$/.exec(path);
  if (tmp) return { id: `tmp:${tmp[1]}`, label: tmp[1], tag: "scratch", path: tmp[1], dir: dirBelow(path, tmp[1]) };
  const parent = dirName(path);
  return { id: `dir:${parent}`, label: tilde(parent, home), tag: "folder", path: tilde(parent, home), dir: "" };
}

// ---- time ----
export function ageOf(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}
export function clock(ts) {
  const d = new Date(ts), two = (n) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
const stampOf = (o, m, fallback) => {
  for (const raw of [o?.timestamp, o?.created_at, m?.timestamp, m?.created_at]) {
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string") {
      const iso = Date.parse(raw);
      if (!Number.isNaN(iso)) return iso;
    }
  }
  return fallback;
};

// Cursor transcripts embed the turn time as `<timestamp>Saturday, Nov 28, 2026, 2:34 PM (UTC+1)</timestamp>`.
export function parseCursorTimestamp(text) {
  const m = /<timestamp>([^<]+)<\/timestamp>/.exec(text);
  if (!m) return NaN;
  const s = m[1].trim()
    .replace(/^[A-Za-z]+,\s*/, "")
    .replace(/\s*\(UTC([+-])(\d{1,2})(?::(\d{2}))?\)$/, (_, sign, h, min) => ` ${sign}${h.padStart(2, "0")}:${min || "00"}`)
    .replace(/\s*\(UTC\)$/, " Z");
  return Date.parse(s);
}

// Start epoch (ms) from a session's first line or filename, or NaN if unavailable.
export function sessionStartOf(firstLine, fileName = "") {
  if (firstLine && firstLine.startsWith("{")) {
    try {
      const o = JSON.parse(firstLine);
      const ts = stampOf(o, o.payload ?? o.message ?? o.data, NaN);
      if (Number.isFinite(ts)) return ts;
      if (typeof o.ts === "number" && Number.isFinite(o.ts)) return o.ts;
      if (o.role === "user" && o.message) {
        const cts = parseCursorTimestamp(textOf(o.message.content));
        if (Number.isFinite(cts)) return cts;
      }
    } catch { /* fall through to filename */ }
  }
  const pi = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z_/.exec(fileName);
  if (pi) return Date.parse(`${pi[1]}T${pi[2]}:${pi[3]}:${pi[4]}.${pi[5]}Z`);
  const codex = /^rollout-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-/.exec(fileName);
  if (codex) return new Date(`${codex[1]}T${codex[2]}:${codex[3]}:${codex[4]}`).getTime();
  return NaN;
}

// ---- text ----
const textOf = (content) => (Array.isArray(content) ? content.map((x) => (x && typeof x.text === "string" ? x.text : "")).join("\n") : String(content ?? ""));
const unwrapTag = (text, tag) => {
  const m = new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`).exec(text);
  return m ? m[1] : text;
};
const CODEX_BOILERPLATE = /^\s*(?:# AGENTS\.md instructions|<recommended_plugins>|<environment_context>|<INSTRUCTIONS>|<permissions instructions>|<collaboration_mode>|<turn_aborted>)/;
// The first readable line of a prompt: tags such as <hc from="t1"> are cut out first, so the line after them shows.
export function labelOf(text, max = LABEL_MAX) {
  const plain = text.replace(/<\/?[A-Za-z][^>\n]*>/g, " ");
  for (const line of plain.split("\n")) {
    const s = line.replace(/\s+/g, " ").trim();
    if (s) return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
  }
  return "(no text)";
}
// A short stretch of `text` around a mention, on one line.
export function around(text, at, len) {
  const from = Math.max(0, at - SNIPPET_BEFORE), to = Math.min(text.length, at + len + SNIPPET_AFTER);
  return (from > 0 ? "…" : "") + text.slice(from, to).replace(/\s+/g, " ").trim() + (to < text.length ? "…" : "");
}
// URLs and paths in free text: `{ url, caption? } | { path, line }`, each with its snippet. A path inside a URL is part of that URL.
export function scan(text) {
  const out = [], captions = new Map();
  for (const m of text.matchAll(/\[([^\[\]\n]+)\]\((?=https?:\/\/)/g)) captions.set(m.index + m[0].length, m[1].trim());
  for (const m of text.matchAll(URL_RE)) {
    const caption = text[m.index + m[0].length] === ")" ? captions.get(m.index) : null;
    out.push({ url: m[0].replace(/[.,;:]+$/, ""), ...(caption ? { caption } : {}), snippet: around(text, m.index, m[0].length) });
  }
  const bare = text.replace(URL_RE, (u) => " ".repeat(u.length));
  for (const m of bare.matchAll(PATH_RE)) {
    const lm = /(?::(\d+)|#L(\d+)(?:-L?\d+)?)$/.exec(m[1]);
    const p = lm ? m[1].slice(0, lm.index) : m[1];
    const line = lm ? Number(lm[1] || lm[2]) : null;
    const clean = p.replace(/[.,;:]+$/, "");
    if (clean.length > 2) out.push({ path: clean, line, snippet: around(text, m.index + m[0].length - m[1].length, m[1].length) });
  }
  return out;
}

// ---- session -> data ----
// `tail` is the end of a session file (a cut first line is skipped as unparsable). Supports Pi, Antigravity CLI,
// Claude Code, Codex, Cursor and OpenCode records. Result:
//   roots: { [id]: { label, tag, path } }, turns: [{ id, time, label, full, ts }] oldest first, entries: [one per file per turn].
export function parseSession(tail, { cwd, home, now = 0, branch = null, maxTurns = 30 } = {}) {
  const roots = {}, turns = [], seenIds = new Set();
  let cur = null, last = now;
  const open = (ts, text) => {
    let id = `t:${ts}`;
    for (let n = 1; seenIds.has(id); n++) id = `t:${ts}.${n}`;
    seenIds.add(id);
    const label = text == null ? "earlier in the session" : labelOf(text);
    cur = { id, time: clock(ts), label, full: text == null ? label : labelOf(text, 240), ts, mentions: new Map() };
    turns.push(cur);
  };
  const openDedup = (ts, text) => {
    const lbl = labelOf(text);
    if (lbl === "(no text)") return;
    if (cur && cur.label === lbl && Math.abs(ts - cur.ts) < 2000 && cur.mentions.size === 0) return;
    open(ts, text);
  };
  const mention = (m, ts) => {
    const rank = KINDS[m.kind].rank;
    let fk, e;
    if (m.url) {
      const parts = /^https?:\/\/([^/?#]+)(.*)$/.exec(m.url);
      fk = `urls||${m.url}`;
      e = { name: parts ? parts[1] : m.url, dir: parts ? parts[2] : "", root: URLS.id, url: m.url, path: null, isUrl: true, img: false };
      roots[URLS.id] = { label: URLS.label, tag: URLS.tag, path: URLS.path };
    } else {
      const path = resolvePath(m.path, cwd, home), c = classify(path, { cwd, home, branch });
      fk = `${c.id}|${c.dir}|${baseName(path)}`;
      e = { name: baseName(path), dir: c.dir, root: c.id, url: null, path, isUrl: false, img: IMAGE.test(path) };
      roots[c.id] = { label: c.label, tag: c.tag, path: c.path };
    }
    const old = cur.mentions.get(fk);
    if (old && KINDS[old.kind].rank > rank) {
      if (m.caption) cur.mentions.set(fk, { ...old, caption: m.caption, name: m.caption });
      return;
    }
    const caption = m.caption || old?.caption;
    if (e.isUrl && caption) { e.caption = caption; e.name = caption; }
    cur.mentions.set(fk, { ...e, turn: cur.id, kind: m.kind, ts, fk, line: m.line ?? old?.line ?? null, snippet: m.snippet ?? "", soft: Boolean(m.soft) });
  };
  const addText = (txt, ts) => {
    if (typeof txt !== "string" || !txt) return;
    for (const f of scan(txt)) mention({ ...f, kind: "T", soft: !f.url }, ts);
  };
  const addCommand = (cmd, ts) => {
    if (typeof cmd !== "string" || !cmd) return;
    for (const f of scan(cmd)) mention({ ...f, kind: "S", soft: !f.url }, ts);
  };
  const addWrite = (path, label, ts) => {
    if (typeof path === "string" && path) mention({ kind: "M", path, snippet: `${label} ${path}` }, ts);
  };
  const addRead = (path, line, label, ts) => {
    if (typeof path !== "string" || !path) return;
    const ln = Number.isSafeInteger(line) && line > 0 ? line : null;
    mention({ kind: "R", path, line: ln, snippet: `${label} ${path}${ln ? ` from line ${ln}` : ""}` }, ts);
  };
  const addToolUse = (name, a, ts) => {
    const n = String(name || "").toLowerCase();
    if (["write", "edit", "multiedit", "strreplace", "notebookedit", "editnotebook", "delete", "cursor_delete", "write_file", "edit_file"].includes(n)) {
      addWrite(a.file_path || a.path || a.filePath || a.target_file || a.notebook_path || a.target_notebook, name, ts);
    } else if (n === "patch" || n === "apply_patch") {
      for (const fp of parseApplyPatchPaths(a.patch || a.input || "")) addWrite(fp, name, ts);
      addWrite(a.file_path || a.path || a.filePath, name, ts);
    } else if (n === "read" || n === "view" || n === "read_file" || n === "view_file") {
      addRead(a.file_path || a.path || a.filePath || a.target_file, Number(a.offset ?? a.line ?? a.StartLine) || null, name, ts);
    } else if (n === "readlints" || n === "cursor_readlints") {
      if (Array.isArray(a.paths)) for (const fp of a.paths) addRead(fp, null, name, ts);
    } else if (["bash", "shell", "shell_command", "exec_command", "runterminalcmd", "run_command"].includes(n)) {
      const cmd = Array.isArray(a.command) ? a.command.join(" ") : (a.command || a.cmd || a.CommandLine);
      addCommand(cmd, ts);
    } else if (n === "webfetch" && typeof a.url === "string" && /^https?:\/\//.test(a.url)) {
      mention({ kind: "R", url: a.url, snippet: `${name} ${a.url}` }, ts);
    }
  };

  for (const raw of tail.split("\n")) {
    if (!raw.startsWith("{")) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }

    // ---- OpenCode (exported from opencode.db as `{ oc_type, ts, data }`) ----
    if (typeof o.oc_type === "string") {
      const ts = (last = typeof o.ts === "number" ? o.ts : last);
      const d = o.data ?? {};
      if (o.oc_type === "user") { open(ts, d.text ?? textOf(d.content)); continue; }
      if (o.oc_type === "assistant") {
        if (!cur) open(ts, null);
        for (const it of Array.isArray(d.content) ? d.content : []) {
          if (it?.type === "tool" || it?.type === "tool-invocation" || it?.type === "tool_use") {
            addToolUse(it.name || it.tool, it.state?.input ?? it.input ?? it.args ?? {}, ts);
          } else if (it?.type === "text") addText(it.text, ts);
        }
      } else if (o.oc_type === "part") {
        if (!cur) open(ts, null);
        if (d.type === "tool" || d.type === "tool-invocation" || d.type === "tool_use") {
          addToolUse(d.name || d.tool, d.state?.input ?? d.input ?? d.args ?? {}, ts);
        } else if (d.type === "text") addText(d.text, ts);
      }
      continue;
    }

    // ---- Antigravity CLI (`transcript.jsonl`) ----
    if (o.type === "USER_INPUT" || o.type === "PLANNER_RESPONSE") {
      const ts = (last = stampOf(o, o, last));
      if (o.type === "USER_INPUT") {
        open(ts, unwrapTag(String(o.content ?? ""), "USER_REQUEST"));
        continue;
      }
      if (!cur) open(ts, null);
      if (Array.isArray(o.tool_calls)) {
        for (const tc of o.tool_calls) {
          const a = tc?.args ?? {}, name = tc?.name;
          const arg = (...ks) => { for (const k of ks) if (a[k] !== undefined) return unwrapAgyArg(a[k]); return undefined; };
          if (["write_file", "edit_file", "replace_file_content", "multi_replace_file_content"].includes(name)) {
            addWrite(arg("Path", "TargetFile", "AbsolutePath", "path"), name, ts);
          } else if (name === "read_file" || name === "view_file") {
            addRead(arg("Path", "AbsolutePath", "path"), Number(arg("StartLine", "offset")) || null, name, ts);
          } else if (name === "run_command") {
            addCommand(arg("CommandLine", "command"), ts);
          } else if (name === "generate_image") {
            const imgs = arg("ImagePaths");
            if (Array.isArray(imgs)) for (const fp of imgs) addRead(fp, null, name, ts);
          }
        }
      }
      addText(o.content, ts);
      continue;
    }

    // ---- Codex (`rollout-*.jsonl`) ----
    if (o.type === "event_msg" || o.type === "response_item") {
      const p = o.payload ?? {};
      const ts = (last = stampOf(o, p, last));
      if (o.type === "event_msg") {
        if (p.type === "user_message" && typeof p.message === "string") openDedup(ts, p.message);
        else if (p.type === "agent_message" && typeof p.message === "string") { if (!cur) open(ts, null); addText(p.message, ts); }
        continue;
      }
      if (p.type === "message" && p.role === "user") {
        const txt = textOf(p.content);
        if (!CODEX_BOILERPLATE.test(txt)) openDedup(ts, txt);
        continue;
      }
      if (p.type === "message" && p.role === "assistant") {
        if (!cur) open(ts, null);
        addText(textOf(p.content), ts);
        continue;
      }
      if (p.type === "custom_tool_call") {
        if (!cur) open(ts, null);
        const inp = typeof p.input === "string" ? p.input : "";
        if (p.name === "apply_patch") {
          for (const fp of parseApplyPatchPaths(inp)) addWrite(fp, "apply_patch", ts);
        } else if (p.name === "exec") {
          for (const fp of parseApplyPatchPaths(inp)) addWrite(fp, "apply_patch", ts);
          addCommand(inp.replace(/\\n/g, "\n"), ts);
        }
        continue;
      }
      if (p.type === "function_call") {
        if (!cur) open(ts, null);
        let a = {};
        try { a = typeof p.arguments === "string" ? JSON.parse(p.arguments) : (p.arguments ?? {}); } catch { /* ignore */ }
        addToolUse(p.name, a, ts);
      }
      continue;
    }

    // ---- Claude Code (`~/.claude/projects/<slug>/<id>.jsonl`) ----
    if ((o.type === "user" || o.type === "assistant") && o.message) {
      if (o.isSidechain || o.isMeta) continue;
      const m = o.message;
      const ts = (last = stampOf(o, m, last));
      if (o.type === "user") {
        if (Array.isArray(m.content) && m.content.some((x) => x && x.type === "tool_result")) continue;
        const txt = textOf(m.content);
        if (labelOf(txt) !== "(no text)") open(ts, txt);
        continue;
      }
      if (!Array.isArray(m.content)) continue;
      if (!cur) open(ts, null);
      for (const it of m.content) {
        if (it?.type === "tool_use") addToolUse(it.name, it.input ?? {}, ts);
        else if (it?.type === "text") addText(it.text, ts);
      }
      continue;
    }

    // ---- Cursor (`~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`) ----
    if (!o.type && (o.role === "user" || o.role === "assistant") && o.message) {
      const m = o.message;
      if (o.role === "user") {
        const rawTxt = textOf(m.content);
        const parsedTs = parseCursorTimestamp(rawTxt);
        const ts = (last = Number.isFinite(parsedTs) ? parsedTs : stampOf(o, m, last));
        open(ts, unwrapTag(rawTxt, "user_query"));
        continue;
      }
      if (!Array.isArray(m.content)) continue;
      if (!cur) open(last, null);
      for (const it of m.content) {
        if (it?.type === "tool_use") addToolUse(it.name, it.input ?? {}, last);
        else if (it?.type === "text") addText(it.text, last);
      }
      continue;
    }

    // ---- Pi (`~/.pi/agent/sessions/--...--/*.jsonl`) ----
    const m = o.message;
    if (o.type !== "message" || !m) continue;
    const ts = (last = stampOf(o, m, last));
    if (m.role === "user") { open(ts, textOf(m.content)); continue; }
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    if (!cur) open(ts, null);
    for (const it of m.content) {
      if (it.type === "toolCall") {
        const a = it.arguments ?? {};
        if ((it.name === "write" || it.name === "edit") && typeof a.path === "string") addWrite(a.path, it.name, ts);
        else if (it.name === "read" && typeof a.path === "string") addRead(a.path, a.offset ?? null, "read", ts);
        else if (it.name === "bash" && typeof a.command === "string") addCommand(a.command, ts);
      } else if (it.type === "text") addText(it.text, ts);
    }
  }
  const kept = turns.slice(-maxTurns), entries = [];
  for (const t of kept) for (const e of t.mentions.values()) entries.push({ ...e, age: ageOf(now - e.ts) });
  return { roots, turns: kept.map(({ mentions, ...t }) => t), entries, home, cwd, now };
}

// Paths found by a regex only count when they are files on disk (main.js asks the shell); the rest are tool-call paths.
export const softPaths = (data) => [...new Set(data.entries.filter((e) => e.soft).map((e) => e.path))];
export const keepExisting = (data, exists) => ({ ...data, entries: data.entries.filter((e) => !e.soft || exists.has(e.path)) });

// ---- data -> rows ----
// Same rules as Board G's renderVals, with all groups collapsed by default. `view` "turn" or "root"; `q` filters (and
// auto-expands matching groups); `opened[gid]` expands a group; `sel` (a row id) is kept while visible, else `selFile`
// (a file key) is found again after a view switch, else the first file, else the first header.
export function buildView(data, { view = "turn", q = "", opened = {}, sel = null, selFile = null } = {}) {
  const needle = q.trim().toLowerCase(), filtering = needle.length > 0, roots = data.roots, now = data.now;
  const byTime = [...data.entries].sort((a, b) => b.ts - a.ts);
  const total = {}, rep = {}, newest = {};
  for (const e of byTime) {
    total[e.fk] = (total[e.fk] ?? 0) + 1;
    newest[e.fk] ??= e.ts;
    const caption = rep[e.fk]?.caption || e.caption;
    if (!rep[e.fk] || KINDS[e.kind].rank > KINDS[rep[e.fk].kind].rank) rep[e.fk] = e;
    if (caption) rep[e.fk] = { ...rep[e.fk], caption, name: caption };
  }
  const hit = (x) => !needle || [x.name, x.dir, roots[x.root].label, roots[x.root].tag, x.url ?? ""].join(" ").toLowerCase().includes(needle);
  let groups;
  if (view === "turn") {
    groups = [...data.turns].sort((a, b) => a.ts - b.ts).map((t) => ({
      id: t.id, title: t.time, sub: t.label, path: t.full,
      // Written first, then read, then the rest; the newest first inside each.
      items: byTime.filter((x) => x.turn === t.id && hit(x)).sort((a, b) => KINDS[b.kind].rank - KINDS[a.kind].rank).map((x) => ({ ...x, id: `${t.id}|${x.fk}`, n: 1 })),
    }));
  } else {
    const seen = new Set(), by = {};
    for (const x of byTime) {
      if (seen.has(x.fk) || !hit(rep[x.fk])) continue;
      seen.add(x.fk);
      (by[x.root] ??= []).push({ ...rep[x.fk], id: x.fk, n: total[x.fk], age: ageOf(now - newest[x.fk]) });
    }
    const recent = (id) => newest[by[id][0].fk];
    const rank = (id) => (id === "wt" ? 0 : id === "live" ? 1 : id === URLS.id ? 3 : 2);
    groups = Object.keys(by).sort((a, b) => rank(a) - rank(b) || recent(b) - recent(a)).map((id) => ({ id: `r:${id}`, title: roots[id].label, sub: roots[id].tag, path: roots[id].path, items: by[id] }));
  }
  groups = groups.filter((g) => g.items.length);

  const rows = [];
  groups.forEach((g, gi) => {
    const isClosed = !filtering && !opened[g.id];
    rows.push({ id: g.id, gid: g.id, isHeader: true, isFile: false, isImg: false, title: g.title, sub: g.sub, count: g.items.length, num: gi < 9 ? gi + 1 : null, isClosed, path: g.path });
    if (isClosed) return;
    const put = (x, img) => rows.push({
      id: x.id, gid: g.id, fk: x.fk, isHeader: false, isFile: !img, isImg: img, kind: x.kind, letter: KINDS[x.kind].letter, name: x.name,
      where: view === "root" || x.root === "wt" || x.root === URLS.id ? x.dir : roots[x.root].label + (x.dir ? `/${x.dir}` : ""),
      meta: (view === "root" && x.n > 1 ? `×${x.n} · ` : "") + x.age, age: x.age, n: x.n, root: x.root, dir: x.dir,
      path: x.path, url: x.url, isUrl: x.isUrl, line: x.line, snippet: x.snippet, mentions: total[x.fk],
    });
    for (const x of g.items.filter((x) => !x.img)) put(x, false);
    for (const x of g.items.filter((x) => x.img)) put(x, true);
  });

  let cur = rows.find((r) => r.id === sel);
  if (!cur && selFile) cur = rows.find((r) => r.fk === selFile);
  if (!cur) cur = rows.find((r) => !r.isHeader) ?? rows[0];
  return { view, rows, count: Object.keys(total).length, empty: rows.length === 0, selId: cur ? cur.id : null, selFile: cur && !cur.isHeader ? cur.fk : selFile, cur: cur ?? null, detail: detailOf(cur, data) };
}

// What the inspector shows for the selected row.
export function detailOf(cur, data) {
  if (!cur) return null;
  if (cur.isHeader) return { isHeader: true, isFile: false, isImg: false, isUrl: false, isM: false, kind: "", letter: "", name: cur.title, meta: `${cur.count} ${cur.count === 1 ? "file" : "files"}`, path: cur.path };
  const words = KINDS[cur.kind].word;
  return {
    isHeader: false, isFile: true, isImg: cur.isImg, isUrl: cur.isUrl, isM: cur.kind === "M", kind: cur.kind, letter: cur.letter, name: cur.name,
    meta: `${words} · ${cur.age} ago${cur.mentions > 1 ? ` · ${cur.mentions} mentions` : ""}`,
    path: cur.isUrl ? cur.url : tilde(cur.path, data.home), snippet: cur.snippet,
  };
}

// The state a click or a step on `row` leads to.
export const pickRow = (row, ui) => ({ ...ui, sel: row.id, selFile: row.fk ?? ui.selFile ?? null });

// ---- keyboard ----
const KEY_NAMES = {
  j: "down", down: "down", ArrowDown: "down", k: "up", up: "up", ArrowUp: "up",
  Home: "home", home: "home", End: "end", end: "end", G: "end", "]": "next", "[": "prev",
  h: "left", left: "left", ArrowLeft: "left", l: "right", right: "right", ArrowRight: "right",
};
// A key pressed on the list, as a move: `{ sel: rowId }`, `{ toggle: groupId }` (folds or unfolds, selecting its header),
// `{ expand: groupId }` (expands a collapsed group and jumps into it), or null when the key is not the list's own.
export function stepKey(key, rows, selId, opened = {}, filtering = false) {
  if (!rows.length) return null;
  const name = KEY_NAMES[key] ?? (key.length === 1 && key >= "1" && key <= "9" ? `group${key}` : null);
  if (!name) return null;
  const i = Math.max(0, rows.findIndex((r) => r.id === selId)), cur = rows[i];
  const heads = [];
  rows.forEach((r, j) => { if (r.isHeader) heads.push(j); });
  const at = (j) => ({ sel: rows[Math.max(0, Math.min(rows.length - 1, j))].id });
  const isClosed = (gid) => !filtering && !opened[gid];
  // A group's first file when it has one showing, else its header.
  const enter = (h) => at(rows[h + 1] && !rows[h + 1].isHeader ? h + 1 : h);
  switch (name) {
    case "down": return at(i + 1);
    case "up": return at(i - 1);
    case "home": return at(0);
    case "end": return at(rows.length - 1);
    case "next": { const h = heads.find((j) => j > i); return h === undefined ? at(i) : enter(h); }
    case "prev": {
      const mine = heads.filter((j) => j <= i).pop(), prev = heads.filter((j) => j < mine).pop();
      return enter(prev !== undefined ? prev : mine);
    }
    case "left": {
      if (cur.isHeader) return isClosed(cur.gid) ? at(i) : { toggle: cur.gid };
      const h = heads.filter((j) => j < i).pop();
      return h === undefined ? at(i) : at(h);
    }
    case "right":
      if (!cur.isHeader) return null;
      return isClosed(cur.gid) ? { toggle: cur.gid } : at(i + 1);
    default: {
      const h = heads[Number(name.slice(5)) - 1];
      if (h === undefined) return at(i);
      return isClosed(rows[h].gid) ? { expand: rows[h].gid } : enter(h);
    }
  }
}
