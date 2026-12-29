// Mentions, the logic with no Herdr in it: detect which agent owns a terminal, read a session (Pi, Antigravity CLI,
// Claude Code, Codex, Cursor or OpenCode) into turns and mentioned files, shape them into the rows Board G draws
// (by turn or by root), and answer the keyboard. Nothing here imports `herdr` or `gpui-kit`, so check-mentions.cjs
// runs it in plain Node. Keep it that way, and keep `export` to `export function` / `export const` (the check strips
// them and runs the file as it is).

// ---- text Herdr can take ----
// Herdr copies every string to Rust as UTF-8, and half an emoji (a lone UTF-16 surrogate) makes that copy throw, which
// blanks the whole view. A half comes from a cut by length or from a "\ud83d" escape in JSON, so text for the screen is
// cut with safeSlice/safeRange and foreign JSON is read with parseJson, never with a bare .slice(0, n) or JSON.parse.

// `s` with each lone surrogate replaced by U+FFFD; whole pairs stay.
export function sanitizeUtf16(s) {
  const text = String(s ?? "");
  return /[\uD800-\uDFFF]/.test(text) ? text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (c) => (c.length === 2 ? c : "\uFFFD")) : text;
}

// text.slice(from, to) for from, to >= 0, leaving out a pair that either end would split.
export function safeRange(s, from, to) {
  const text = String(s ?? "");
  const splits = (i) => i > 0 && i < text.length && /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(i - 1, i + 1));
  return sanitizeUtf16(text.slice(splits(from) ? from + 1 : from, splits(to) ? to - 1 : to));
}

// The first `max` UTF-16 units of `s`, one fewer when the cut would split a pair.
export const safeSlice = (s, max) => safeRange(s, 0, max);

// JSON.parse whose string values never hold a lone surrogate. Only an escape can bring one in (the raw text came from
// UTF-8), so other input takes the plain fast path.
export function parseJson(raw) {
  const text = String(raw);
  return text.includes("\\ud") || text.includes("\\uD")
    ? JSON.parse(text, (_key, v) => (typeof v === "string" ? sanitizeUtf16(v) : v))
    : JSON.parse(text);
}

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

const GENERIC_TITLES = new Set(["zsh", "bash", "fish", "sh", "tcsh", "dash", "agy", "pi", "claude", "codex", "cursor", "opencode", "agent", "antigravity", "claude-code"]);

// Human-friendly title for the Mentions header (skips bare numbers, shell prompts and raw binary names).
export function sessionTitle(agentEntry, info = null, fallbackLabel = "") {
  const usable = (s) => {
    if (typeof s !== "string") return "";
    const t = s.trim();
    if (!t || /^\d+$/.test(t)) return "";
    if (GENERIC_TITLES.has(t.toLowerCase())) return "";
    if (/^[^\s@]+@[^\s:]+:/.test(t)) return "";
    return t;
  };
  for (const cand of [agentEntry?.pane_name, agentEntry?.tab_name, info?.status?.msg, info?.name, agentEntry?.title, info?.title]) {
    const hit = usable(cand);
    if (hit) return hit;
  }
  return fallbackLabel || "Current session";
}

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
    try { return parseJson(v); } catch { /* fall back to raw */ }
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
const EXT_IMAGES = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "avif", "heic"]);
const EXT_VIDEOS = new Set(["mp4", "mov", "webm", "mkv", "m4v", "avi"]);
const EXT_AUDIO = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "aiff", "aif"]);
const EXT_PAGES = new Set(["html", "htm"]);
const EXT_DOCS = new Set(["md", "markdown", "mdx", "pdf", "txt", "rst", "adoc", "org", "rtf", "doc", "docx"]);
const EXT_MARKDOWN = new Set(["md", "markdown", "mdx"]);
const EXT_BINARY = new Set([
  "pdf", "doc", "docx", "rtf", "xls", "xlsx", "ppt", "pptx",
  "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar",
  "dmg", "pkg", "bin", "exe", "dll", "so", "dylib", "wasm",
  "sqlite", "sqlite3", "db", "mp3", "wav", "m4a", "ogg", "flac", "aac", "aiff", "aif",
]);

const TYPE_LABELS = {
  md: "Markdown", markdown: "Markdown", mdx: "MDX",
  html: "HTML page", htm: "HTML page",
  pdf: "PDF", txt: "Text", log: "Log", csv: "CSV table", tsv: "TSV table", xml: "XML", rtf: "RTF", doc: "Word doc", docx: "Word doc",
  png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", webp: "WebP image", gif: "GIF image", svg: "SVG image", bmp: "BMP image", ico: "Icon", avif: "AVIF image", heic: "HEIC image",
  mp4: "MP4 video", mov: "MOV video", webm: "WebM video", mkv: "MKV video", m4v: "M4V video", avi: "AVI video",
  mp3: "MP3 audio", wav: "WAV audio", m4a: "M4A audio", ogg: "OGG audio", flac: "FLAC audio", aac: "AAC audio", aiff: "AIFF audio", aif: "AIFF audio",
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JSX",
  ts: "TypeScript", mts: "TypeScript", cts: "TypeScript", tsx: "TSX",
  json: "JSON", jsonc: "JSON", jsonl: "JSONL", yaml: "YAML", yml: "YAML", toml: "TOML",
  css: "CSS", scss: "SCSS", py: "Python", rs: "Rust", go: "Go", diff: "Diff", patch: "Diff",
  sh: "Shell script", bash: "Shell script", zsh: "Shell script",
  sql: "SQL", rb: "Ruby", java: "Java", kt: "Kotlin", kts: "Kotlin", swift: "Swift",
  c: "C", h: "C header", cpp: "C++", cc: "C++", hpp: "C++", lua: "Lua", php: "PHP", graphql: "GraphQL", gql: "GraphQL",
};

const EDITOR_LANGUAGES = {
  js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", mts: "js", cts: "js", tsx: "js",
  json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", rs: "rust", go: "go", py: "python",
  sh: "sh", bash: "bash", zsh: "zsh", css: "css", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp",
  java: "java", kt: "kotlin", kts: "kotlin", rb: "ruby", php: "php", sql: "sql", lua: "lua", graphql: "graphql", gql: "graphql",
};

export const ARTIFACT_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "images", label: "Images" },
  { id: "videos", label: "Videos" },
  { id: "pages", label: "Pages" },
  { id: "documents", label: "Documents" },
  { id: "other", label: "Other" },
];

export function extOf(pathOrName) {
  const base = baseName(String(pathOrName ?? ""));
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function artifactCategory(entry) {
  if (!entry) return "other";
  if (entry.isUrl) return "pages";
  const ext = extOf(entry.path || entry.name);
  if (EXT_IMAGES.has(ext)) return "images";
  if (EXT_VIDEOS.has(ext)) return "videos";
  if (EXT_PAGES.has(ext)) return "pages";
  if (EXT_DOCS.has(ext)) return "documents";
  return "other";
}

// The preview's Prev/Next list: the previous screen's visible items (its text filter and category already applied), kept
// to the opened item's Artifacts category (images, videos, pages, documents, other), in screen order. `rows` may be
// Mentions rows or shared file-browser rows (`{ node: { data } }`); headers, folders, gone files and `skip(item)` drop out.
// A file listed twice (Turns) counts once. `index` is -1 when the opened item is no longer on that screen.
export function previewSequence(rows, current, { skip = null } = {}) {
  const none = { items: [], index: -1, total: 0, prev: null, next: null };
  if (!current) return none;
  const kind = artifactCategory(current);
  const seen = new Set(), items = [];
  for (const row of rows ?? []) {
    const it = row?.node ? (row.isFolder || row.node.kind === "folder" ? null : (row.node.data ?? row.node)) : row;
    if (!it || it.isHeader || it.isFolder || it.gone || artifactCategory(it) !== kind || (skip && skip(it))) continue;
    const key = it.fk ?? it.id;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(it);
  }
  let index = items.findIndex((it) => it.id === current.id);
  if (index < 0 && current.fk != null) index = items.findIndex((it) => it.fk === current.fk);
  if (index < 0) return { ...none, items, total: items.length };
  return { items, index, total: items.length, prev: items[index - 1] ?? null, next: items[index + 1] ?? null };
}

export function fileTypeLabel(entry) {
  if (!entry) return "File";
  if (entry.isUrl) return "Web page";
  const ext = extOf(entry.path || entry.name);
  if (TYPE_LABELS[ext]) return TYPE_LABELS[ext];
  return ext && ext.length <= 8 ? `${ext.toUpperCase()} file` : "File";
}

export function previewKind(entry) {
  if (!entry) return "text";
  if (entry.isUrl) return "url";
  const ext = extOf(entry.path || entry.name);
  if (EXT_IMAGES.has(ext)) return "image";
  if (EXT_VIDEOS.has(ext)) return "video";
  if (EXT_AUDIO.has(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (EXT_PAGES.has(ext)) return "html";
  if (EXT_MARKDOWN.has(ext)) return "markdown";
  return "text";
}

export const AUDIO_RATES = [1, 1.25, 1.5, 2, 0.75];

export function nextAudioRate(rate = 1) {
  const r = Number(rate) || 1;
  const i = AUDIO_RATES.findIndex((x) => Math.abs(x - r) < 0.05);
  return AUDIO_RATES[(i >= 0 ? i + 1 : 1) % AUDIO_RATES.length];
}

export function formatAudioTime(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "0:00";
  const whole = Math.floor(n);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const pad = (x) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function audioProgress(time, duration) {
  const t = Number(time), d = Number(duration);
  if (!Number.isFinite(t) || !Number.isFinite(d) || d <= 0) return 0;
  return Math.max(0, Math.min(1, t / d));
}

// Whether an entry can be opened directly in `plannotator annotate`:
// markdown, plain text/code/config, HTML pages, and non-sign-in URLs (not raster/SVG images, videos, PDFs, or binary files).
export function canAnnotateInPlannotator(entry, externalPatterns = DEFAULT_EXTERNAL_DOMAINS) {
  if (!entry || entry.isHeader) return false;
  if (entry.isUrl) return Boolean(entry.url) && !opensExternally(entry.url, externalPatterns);
  if (!entry.path) return false;
  const ext = extOf(entry.path || entry.name);
  if (EXT_IMAGES.has(ext) || EXT_VIDEOS.has(ext) || EXT_BINARY.has(ext)) return false;
  const kind = entry.previewKind ?? previewKind(entry);
  return kind === "markdown" || kind === "text" || kind === "html";
}

export function extractPlannotatorUrl(output) {
  if (typeof output !== "string" || !output) return null;
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s"'<>]*/i.exec(output);
  return m ? m[0].replace(/[.,;)]+$/, "") : null;
}

export function parsePlannotatorResult(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return { shouldSend: false, decision: "dismissed", message: "" };
  try {
    const parsed = parseJson(trimmed);
    if (parsed && typeof parsed === "object") {
      const decision = String(parsed.decision ?? "").toLowerCase();
      const message = String(parsed.message ?? parsed.feedback ?? "").trim();
      if (decision === "dismissed") return { shouldSend: false, decision: "dismissed", message: "" };
      if (decision === "approved" && !message) return { shouldSend: false, decision: "approved", message: "" };
      if (message) return { shouldSend: true, decision: decision || "annotated", message };
      return { shouldSend: false, decision: decision || "dismissed", message: "" };
    }
  } catch { /* fall through to plaintext */ }
  if (/^Review session closed without feedback\.?$/i.test(trimmed)) {
    return { shouldSend: false, decision: "dismissed", message: "" };
  }
  return { shouldSend: true, decision: "annotated", message: trimmed };
}

export const editorLanguage = (name) => (/^(gnu)?makefile$/i.test(baseName(String(name ?? ""))) ? "makefile" : EDITOR_LANGUAGES[extOf(name)]);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function timeBucket(ts, now) {
  if (!Number.isFinite(ts) || !Number.isFinite(now) || ts <= 0 || now <= 0) return "Earlier";
  const dNow = new Date(now);
  const startToday = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate()).getTime();
  if (ts >= startToday) return "Today";
  const startYesterday = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate() - 1).getTime();
  if (ts >= startYesterday) return "Yesterday";
  const d = new Date(ts);
  return d.getFullYear() === dNow.getFullYear()
    ? `${MONTHS[d.getMonth()]} ${d.getDate()}`
    : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

// ---- linked machines ----

// A terminal address split into its machine and local id: "jetson-nano/t101" -> { machine: "jetson-nano", id: "t101" };
// a local "t17b" has machine null. Only the first "/" splits.
export function splitAddress(address) {
  const a = String(address ?? "");
  const i = a.indexOf("/");
  return i > 0 ? { machine: a.slice(0, i), id: a.slice(i + 1) } : { machine: null, id: a };
}

// Where a remote file's local copy goes, relative to appHome: one folder per view and machine, a name made of a
// hash of the path and its size:mtime stamp (so an edited file is copied again) and the original name (Quick Look
// and sips pick the reader by extension).
export function remoteCachePath(cacheDir, viewId, machine, path, stamp = "") {
  let h = 2166136261;
  for (const ch of `${path}\n${stamp}`) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  const safe = (x) => String(x ?? "").replace(/[^\w.-]/g, "_");
  const base = safe(String(path ?? "").split("/").pop()).slice(-80) || "file";
  return `${cacheDir}/${safe(viewId)}-remote/${safe(machine)}/${(h >>> 0).toString(16).padStart(8, "0")}-${base}`;
}

// ---- problems shown as calm empty states ----

// A path for one dim line: home as ~, then cut in the middle so both ends stay readable.
export function shortPath(p, homeDir = "", max = 56) {
  let s = sanitizeUtf16(p);
  const h = String(homeDir ?? "").replace(/\/+$/, "");
  if (h && (s === h || s.startsWith(h + "/"))) s = "~" + s.slice(h.length);
  if (s.length <= max || max < 8) return s;
  const tail = Math.ceil((max - 1) * 0.6), head = max - 1 - tail;
  return safeSlice(s, head) + "\u2026" + safeRange(s, s.length - tail, s.length);
}

// What a raw error means to a person: { tone: "wait" | "error", icon, title, help, detail }.
// tone "wait" is a state that fixes itself (a session file not written yet): no error look, retried on the next sync.
export function describeProblem(error, homeDir = "") {
  const msg = sanitizeUtf16(error?.message ?? error).trim();
  const pathIn = (s) => /(?:^|\s|:\s*)((?:\/|~\/)[^\s()]+)/.exec(s)?.[1] ?? "";
  const detail = (s) => shortPath(s, homeDir);
  let m;
  if ((m = /^Session file not found:\s*(.+)$/i.exec(msg))) {
    return { tone: "wait", icon: "refresh-cw", title: "Waiting for this session…", help: "The agent hasn't written its session file yet. Artifacts checks again in a few seconds.", detail: detail(m[1].trim()) };
  }
  if (/^no Pi session within/i.test(msg) || /^no Pi session dir/i.test(msg)) {
    return { tone: "wait", icon: "refresh-cw", title: "Waiting for this session…", help: "Pi starts its session file with the first message. Artifacts checks again in a few seconds.", detail: detail(pathIn(msg)) };
  }
  if ((m = /^Unsupported agent in (\S+) \((.*)\)\.?$/.exec(msg))) {
    return { tone: "error", icon: "app-window", title: "Agent not supported", help: "Artifacts reads Pi, Claude Code, Codex, Cursor, OpenCode and Antigravity sessions.", detail: `${m[1]} runs ${m[2]}` };
  }
  if (/not an agent/i.test(msg)) {
    return { tone: "error", icon: "app-window", title: "No agent in this terminal", help: "Focus a terminal that runs an agent to see what it mentions.", detail: "" };
  }
  if (/OpenCode/i.test(msg) && /cannot read|sqlite|database|locked|no such table/i.test(msg)) {
    return { tone: "error", icon: "file", title: "Can't read OpenCode's database", help: "OpenCode may be busy writing. Artifacts tries again on the next sync.", detail: detail(pathIn(msg) || "~/.local/share/opencode/opencode.db") };
  }
  if ((m = /^No (.+?) (?:session|transcript) found(?: for (.+?))?\.?$/i.exec(msg))) {
    return { tone: "error", icon: "search", title: `No ${m[1]} session found`, help: "Send the agent a message, then Artifacts picks up its session.", detail: m[2] ? detail(m[2]) : "" };
  }
  if (/^hc get failed/i.test(msg)) {
    return { tone: "error", icon: "app-window", title: "Can't reach this terminal", help: "It may have closed. Focus another agent.", detail: safeSlice(msg.replace(/^hc get failed:\s*/i, "").split("\n")[0], 120) };
  }
  if (/^Cannot read/i.test(msg) || /permission denied|operation not permitted/i.test(msg)) {
    return { tone: "error", icon: "file", title: "Can't read this session", help: "Artifacts couldn't open the agent's session file.", detail: detail(pathIn(msg) || safeSlice(msg.split("\n")[0], 120)) };
  }
  return { tone: "error", icon: "file", title: "Something went wrong", help: "Artifacts tries again on the next sync.", detail: detail(safeSlice(msg.split("\n")[0], 160)) };
}

// A preview's problem: { icon, title, help, detail } for a file that is gone, too large, binary or unreadable.
export function describePreviewProblem(error, path = "", homeDir = "") {
  const e = String(error?.message ?? error ?? "");
  const detail = shortPath(path, homeDir);
  if (/no longer on disk|not found|ENOENT|No such file/i.test(e)) return { icon: "file", title: "File no longer on disk", help: "It was moved or deleted after the agent mentioned it.", detail };
  if (/exceeds 1 MiB|too large/i.test(e)) return { icon: "file-text", title: "Too large to preview", help: "Files over 1 MB open in their own app.", detail };
  if (/UTF-8|binary/i.test(e)) return { icon: "file", title: "No text to preview", help: "This is a binary file. Open it in its own app.", detail };
  if (/image preview unavailable/i.test(e)) return { icon: "image", title: "Can't show this image", help: "Open it in its own app instead.", detail };
  return { icon: "file", title: "Can't preview this file", help: "Open it in its own app instead.", detail };
}

// ---- links that open in the system browser (settings.json "mentions": { "open_externally": [...] }) ----

// Sites that sit behind a sign-in: their cards draw an unfurl-style face and Enter/click opens the system browser.
export const DEFAULT_EXTERNAL_DOMAINS = ["github.com", "*.atlassian.net", "*.slack.com", "linear.app", "notion.so", "docs.google.com"];

// The lowercase host of an http(s) URL, without port or a leading "www.", or "".
export function hostOf(url) {
  const m = /^https?:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(String(url ?? ""));
  return m ? m[1].toLowerCase().replace(/\.$/, "").replace(/^www\./, "") : "";
}

// The setting's list, cleaned: lowercase host patterns; a missing or invalid value gives the defaults.
export function externalDomains(settingsJson) {
  const list = settingsJson?.mentions?.open_externally;
  if (!Array.isArray(list)) return DEFAULT_EXTERNAL_DOMAINS.slice();
  return list.filter((d) => typeof d === "string")
    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, ""))
    .filter(Boolean);
}

// One typed or pasted entry as a host pattern: { value } or { error } (a short hint for the settings dialog).
// Takes a URL (scheme, user, port, path dropped), lowercases it, drops "www.", keeps a leading "*.".
export function normalizeDomain(input) {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return { error: "Type a domain first" };
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^[^@/?#]*@/, "").replace(/[/?#].*$/, "").replace(/:\d*$/, "").replace(/\.$/, "");
  const wild = s.startsWith("*.");
  const base = (wild ? s.slice(2) : s).replace(/^www\./, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(base) || base.split(".").some((p) => !p || p.startsWith("-") || p.endsWith("-"))) {
    return { error: "Use a domain like github.com or *.slack.com" };
  }
  return { value: (wild ? "*." : "") + base };
}

// The list with one more entry: { list } or { list (unchanged), error }.
export function addDomain(list, input) {
  const cur = Array.isArray(list) ? list.slice() : [];
  const n = normalizeDomain(input);
  if (n.error) return { list: cur, error: n.error };
  if (cur.includes(n.value)) return { list: cur, error: `${n.value} is already on the list` };
  return { list: [...cur, n.value] };
}

export function removeDomain(list, domain) {
  return (Array.isArray(list) ? list : []).filter((d) => d !== domain);
}

export function resetDomains() {
  return DEFAULT_EXTERNAL_DOMAINS.slice();
}

// settings.json's text with mentions.open_externally set to list and every other key kept: { text } or { error }.
// raw null or blank means no file yet. A file that isn't a JSON object is never overwritten.
export function withExternalDomains(raw, list) {
  let obj = {};
  if (raw != null && String(raw).trim()) {
    try { obj = JSON.parse(raw); } catch (e) { return { error: `settings.json isn't valid JSON (${String(e?.message ?? e).split("\n")[0]}). Fix it before saving.` }; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { error: "settings.json isn't a JSON object. Fix it before saving." };
  }
  const mentions = obj.mentions && typeof obj.mentions === "object" && !Array.isArray(obj.mentions) ? obj.mentions : {};
  const next = { ...obj, mentions: { ...mentions, open_externally: (Array.isArray(list) ? list : []).slice() } };
  return { text: JSON.stringify(next, null, 2) + "\n" };
}

// Whether a URL's host matches a pattern by suffix: "github.com" and "*.github.com" both take github.com and
// gist.github.com; "*.atlassian.net" takes acme.atlassian.net. "notgithub.com" never matches "github.com".
export function opensExternally(url, patterns) {
  const host = hostOf(url);
  if (!host || !Array.isArray(patterns)) return false;
  return patterns.some((p) => {
    const base = String(p).replace(/^\*\./, "");
    return Boolean(base) && (host === base || host.endsWith("." + base));
  });
}

// What a sign-in site's card draws, from the URL alone: { site, brand, kicker, title, sub }.
// brand is a theme-free hex colour for the site's mark.
export function linkCard(url) {
  const host = hostOf(url);
  // Parsed by hand: the mod's runtime has no URL global.
  const m = /^https?:\/\/[^/?#]*([^?#]*)(\?[^#]*)?/i.exec(String(url ?? "")) ?? [];
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };
  const query = new Map((m[2] ?? "").slice(1).split("&").filter(Boolean).map((kv) => { const i = kv.indexOf("="); return i < 0 ? [dec(kv), ""] : [dec(kv.slice(0, i)), dec(kv.slice(i + 1))]; }));
  const u = { searchParams: { get: (k) => query.get(k) ?? null, has: (k) => query.has(k) } };
  const segs = (m[1] ?? "").split("/").filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const base = { site: host || String(url ?? ""), brand: "#6b7280", kicker: "", title: host || String(url ?? ""), sub: "" };
  if (!host) return base;
  if (host === "github.com" || host.endsWith(".github.com")) {
    const card = { ...base, site: "GitHub", brand: "#8b949e" };
    const [owner, repo, kind, id, ...rest] = segs;
    if (!owner) return { ...card, title: "GitHub" };
    if (!repo) return { ...card, kicker: "Profile", title: owner };
    const slug = `${owner}/${repo}`;
    const KINDS = { pull: "Pull request", issues: "Issue", discussions: "Discussion" };
    if (KINDS[kind] && /^\d+$/.test(id ?? "")) {
      const tab = { files: "Files changed", commits: "Commits", checks: "Checks" }[rest[0]];
      return { ...card, kicker: KINDS[kind], title: `${slug} #${id}`, sub: tab ?? "" };
    }
    if (kind === "pulls") return { ...card, kicker: "Pull requests", title: slug };
    if (kind === "issues") return { ...card, kicker: "Issues", title: slug };
    if (kind === "actions") {
      const run = segs[3] === "runs" && /^\d+$/.test(segs[4] ?? "") ? segs[4] : null;
      if (run) return { ...card, kicker: segs[5] === "job" ? "Actions job" : "Actions run", title: slug, sub: `Run ${run}` };
      if (segs[3] === "workflows" && segs[4]) return { ...card, kicker: "Workflow", title: slug, sub: segs[4] };
      return { ...card, kicker: "Actions", title: slug };
    }
    if (kind === "commit" && id) return { ...card, kicker: "Commit", title: slug, sub: safeSlice(id, 7) };
    if (kind === "releases") return { ...card, kicker: "Release", title: slug, sub: segs[3] === "tag" ? segs[4] ?? "" : "" };
    if ((kind === "blob" || kind === "tree") && id) return { ...card, kicker: kind === "blob" ? "File" : "Folder", title: segs.slice(4).join("/") || slug, sub: `${slug} @ ${id}` };
    if (kind === "compare") return { ...card, kicker: "Compare", title: slug, sub: segs.slice(3).join("/") };
    return { ...card, kicker: "Repository", title: slug };
  }
  if (host.endsWith(".atlassian.net") || host.startsWith("jira.") || host.includes(".jira.")) {
    const card = { ...base, site: "Jira", brand: "#2684ff", sub: host.replace(/\.atlassian\.net$/, "") };
    const keyRe = /^[A-Z][A-Z0-9_]+-\d+$/;
    const key = segs.find((s) => keyRe.test(s)) || (u?.searchParams.get("selectedIssue") ?? "").match(/^[A-Z][A-Z0-9_]+-\d+$/)?.[0];
    if (key) return { ...card, kicker: "Issue", title: key };
    if (segs[0] === "wiki") {
      const spaceIdx = segs.indexOf("spaces");
      const page = segs[segs.length - 1] && !/^\d+$/.test(segs[segs.length - 1]) ? segs[segs.length - 1].replace(/\+/g, " ") : "";
      return { ...card, site: "Confluence", brand: "#1868db", kicker: page ? "Page" : "Space", title: page || (spaceIdx >= 0 ? segs[spaceIdx + 1] ?? "Confluence" : "Confluence") };
    }
    const board = segs.indexOf("boards");
    const project = segs.indexOf("projects");
    if (board >= 0) return { ...card, kicker: "Board", title: project >= 0 ? `${segs[project + 1]} board` : `Board ${segs[board + 1] ?? ""}`.trim() };
    if (project >= 0) return { ...card, kicker: "Project", title: segs[project + 1] ?? "Jira" };
    return { ...card, title: card.sub || "Jira", sub: "" };
  }
  if (host === "slack.com" || host.endsWith(".slack.com")) {
    const team = host.endsWith(".slack.com") ? host.slice(0, -".slack.com".length).replace(/\.enterprise$/, "") : "";
    const card = { ...base, site: "Slack", brand: "#e01e5a", sub: team && team !== "app" ? team : "" };
    const arch = segs.indexOf("archives");
    if (arch >= 0 && segs[arch + 1]) {
      const thread = /^p\d+$/.test(segs[arch + 2] ?? "") || u?.searchParams.has("thread_ts");
      const ch = segs[arch + 1];
      return { ...card, kicker: thread ? "Message" : ch.startsWith("D") ? "Direct message" : "Channel", title: ch.startsWith("C") || ch.startsWith("G") ? `#${ch}` : ch };
    }
    const client = segs[0] === "client" ? segs[2] : null;
    if (client) return { ...card, kicker: "Channel", title: `#${client}` };
    return { ...card, title: card.sub || "Slack", sub: "" };
  }
  if (host === "linear.app" || host.endsWith(".linear.app")) {
    const card = { ...base, site: "Linear", brand: "#5e6ad2", sub: segs[0] ?? "" };
    if (segs[1] === "issue" && segs[2]) return { ...card, kicker: "Issue", title: segs[2].toUpperCase() };
    if (segs[1] === "project" && segs[2]) return { ...card, kicker: "Project", title: segs[2].replace(/-[0-9a-f]{8,}$/i, "").replace(/-/g, " ") };
    return { ...card, title: segs[0] ?? "Linear", sub: "" };
  }
  if (host === "notion.so" || host.endsWith(".notion.so") || host.endsWith(".notion.site")) {
    const last = segs[segs.length - 1] ?? "";
    const name = last.replace(/-?[0-9a-f]{32}$/i, "").replace(/-/g, " ").trim();
    return { ...base, site: "Notion", brand: "#9b9a97", kicker: "Page", title: name || "Notion page", sub: segs.length > 1 ? segs[0] : "" };
  }
  if (host === "docs.google.com") {
    const KINDS = { document: ["Google Docs", "#4285f4", "Document"], spreadsheets: ["Google Sheets", "#0f9d58", "Spreadsheet"], presentation: ["Google Slides", "#f4b400", "Presentation"], forms: ["Google Forms", "#7248b9", "Form"] };
    const k = KINDS[segs[0]] ?? ["Google Docs", "#4285f4", "Document"];
    return { ...base, site: k[0], brand: k[1], kicker: k[2], title: k[2] };
  }
  return { ...base, title: segs.length ? segs[segs.length - 1] : host, sub: segs.length ? host : "" };
}

// ---- card faces (after Plannotator's Inbox wall, wallFaceText.ts): what a text card draws inside its box ----

// Inline Markdown words without their marks: **bold**, _em_, `code`, [label](url), images gone.
export function plainInline(text) {
  return String(text ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// The first blocks of a Markdown (or plain text) file: { kind: "h1" | "h2" | "p" | "li", text, checked? }.
// Front matter, fences, tables, rules and HTML lines are skipped; a task item keeps checked true/false.
// Splits YAML front matter off a Markdown file: { meta: { name?, title?, description? }, body }.
// Front matter cut short by a partial read (no closing ---) is dropped whole.
export function frontMatter(text) {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const open = /^---[ \t]*\r?\n/.exec(src);
  if (!open) return { meta: {}, body: src };
  const rest = src.slice(open[0].length);
  const close = /(^|\r?\n)(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(rest);
  const yaml = close ? rest.slice(0, close.index) : rest;
  const body = close ? rest.slice(close.index + close[0].length) : "";
  const meta = {};
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(name|title|description|summary):\s*(.*)$/.exec(lines[i]);
    if (!m || meta[m[1]]) continue;
    let v = m[2].trim();
    if (/^[|>][-+]?$/.test(v) || v === "") { // block scalar: the indented lines below
      const more = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) more.push(lines[++i].trim());
      v = more.filter(Boolean).join(" ");
    }
    v = v.replace(/^(["'])(.*)\1$/, "$2").trim();
    if (v) meta[m[1]] = safeSlice(v, 240);
  }
  return { meta, body };
}

export function documentBlocks(text, markdown = true, max = 10) {
  const blocks = [];
  if (typeof text !== "string") return blocks;
  let fence = false;
  const fm = markdown ? frontMatter(text) : null;
  const body = markdown ? fm.body : text.replace(/^\uFEFF/, "");
  for (const raw of body.split(/\r?\n/)) {
    if (blocks.length >= max) break;
    const line = raw.trimEnd();
    if (markdown && /^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence || line.trim() === "") continue;
    if (!markdown) { blocks.push({ kind: "p", text: safeSlice(line.trim(), 160) }); continue; }
    if (/^\s*\|/.test(line) || /^\s*[-*_=]{3,}\s*$/.test(line) || /^\s*<\/?[a-z!]/i.test(line)) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const t = plainInline(heading[2].replace(/\s#+\s*$/, ""));
      if (t) blocks.push({ kind: heading[1].length === 1 && blocks.length === 0 ? "h1" : "h2", text: safeSlice(t, 120) });
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const task = /^\[([ xX])\]\s*(.*)$/.exec(item[1]);
      const t = plainInline(task ? task[2] : item[1]);
      if (t) blocks.push(task ? { kind: "li", text: safeSlice(t, 160), checked: task[1] !== " " } : { kind: "li", text: safeSlice(t, 160) });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    const t = plainInline(quote ? quote[1] : line);
    if (t) blocks.push({ kind: "p", text: safeSlice(t, 200) });
  }
  // Nothing but front matter (a SKILL.md cut short, say): its name and description stand in for the page.
  if (markdown && blocks.length === 0) {
    const name = fm.meta.title || fm.meta.name;
    const about = fm.meta.description || fm.meta.summary;
    if (name) blocks.push({ kind: "h1", text: safeSlice(plainInline(name), 120) });
    if (about) blocks.push({ kind: "p", text: safeSlice(plainInline(about), 200) });
  }
  return blocks;
}

// The first rows of a CSV or TSV: up to `rows` rows of `cols` cells (quoted cells kept whole), each cell cut short.
export function tableRows(text, tab = false, rows = 6, cols = 4, cellMax = 24) {
  const out = [];
  if (typeof text !== "string") return out;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (out.length >= rows) break;
    if (line.trim() === "") continue;
    const cells = [];
    if (tab) cells.push(...line.split("\t"));
    else {
      let cell = "", quoted = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
          if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
          else if (ch === '"') quoted = false;
          else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ",") { cells.push(cell); cell = ""; }
        else cell += ch;
      }
      cells.push(cell);
    }
    out.push(cells.slice(0, cols).map((c) => { const s = c.trim(); return s.length > cellMax ? safeSlice(s, cellMax - 1) + "…" : sanitizeUtf16(s); }));
  }
  return out;
}

const CODE_LANGUAGES = {
  ts: "TypeScript", tsx: "TypeScript", mts: "TypeScript", cts: "TypeScript", js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", cjs: "JavaScript",
  py: "Python", rb: "Ruby", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", kts: "Kotlin", swift: "Swift", c: "C", h: "C", cpp: "C++", cc: "C++", hpp: "C++",
  cs: "C#", php: "PHP", sql: "SQL", sh: "Shell", bash: "Shell", zsh: "Shell", json: "JSON", jsonc: "JSON", jsonl: "JSONL", yaml: "YAML", yml: "YAML",
  toml: "TOML", css: "CSS", scss: "SCSS", xml: "XML", vue: "Vue", svelte: "Svelte", lua: "Lua", dart: "Dart", ex: "Elixir", exs: "Elixir",
  scala: "Scala", graphql: "GraphQL", gql: "GraphQL", env: "Env", gradle: "Gradle",
  diff: "Diff", patch: "Diff",
};

// A code file's language name ("TypeScript", "Kotlin"), or "" when the file is not code.
export const codeLanguage = (name) => CODE_LANGUAGES[extOf(name)] ?? "";

// A patch's first lines worth reading: each file's name, then its hunks, without git's own header lines.
export function diffLines(text, max = 8) {
  const out = [];
  let inHunk = false;
  for (const line of String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (out.length >= max) break;
    if (/^diff /.test(line)) { inHunk = false; continue; }
    if (/^@@/.test(line)) inHunk = true;
    if (inHunk) { out.push(line); continue; }
    const file = /^(\+\+\+|---) (?:[ab]\/)?([^\t]+)/.exec(line);
    // A deleted file's new name is /dev/null, so its old one stands.
    if (!file || file[2] === "/dev/null") continue;
    if (file[1] === "+++" && /^--- /.test(out.at(-1) ?? "")) out.pop();
    out.push(`${file[1]} ${file[2]}`);
  }
  return out;
}

// The start of a Markdown file as Markdown, for a card: no front matter or pictures, cut at a line's end, an open fence closed.
export function markdownExcerpt(text, max = 900) {
  const { meta, body } = frontMatter(text);
  let src = body.replace(/\r\n?/g, "\n").replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();
  if (!src) return [meta.title || meta.name ? `# ${meta.title || meta.name}` : "", meta.description || meta.summary || ""].filter(Boolean).join("\n\n");
  if (src.length > max) {
    const cut = src.lastIndexOf("\n", max);
    src = (cut > 0 ? src.slice(0, cut) : safeSlice(src, max)).trimEnd();
  }
  let fence = null;
  for (const line of src.split("\n")) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!m) continue;
    if (!fence) fence = m;
    else if (m[0] === fence[0] && m.length >= fence.length) fence = null;
  }
  return sanitizeUtf16(fence ? `${src}\n${fence}` : src);
}

// What a text card draws, from the file's first bytes: a Markdown/text page, a CSV/TSV table or a few code lines.
export function textFace(name, text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const ext = extOf(name);
  if (ext === "csv" || ext === "tsv") {
    const rows = tableRows(text, ext === "tsv", 6, 4);
    return rows.length ? { kind: "table", rows } : null;
  }
  const lang = codeLanguage(name);
  if (lang) {
    const lines = (lang === "Diff" ? diffLines(text) : text.replace(/^\uFEFF/, "").split(/\r?\n/).slice(0, 8)).map((l) => safeSlice(l.replace(/\t/g, "  "), 120));
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.length ? { kind: "code", lang, lines } : null;
  }
  const markdown = EXT_MARKDOWN.has(ext);
  const blocks = documentBlocks(text, markdown, 10);
  return blocks.length ? { kind: "doc", markdown, blocks } : null;
}

// A PDF's page count from its bytes (`/Type /Pages … /Count N`, else the `/Type /Page` objects), or null.
// The dictionary's keys may come in any order, so each `<< … >>` holding /Type /Pages is read for its /Count.
export function pdfPageCount(bytes) {
  if (typeof bytes !== "string") return null;
  let most = 0;
  for (const d of bytes.matchAll(/<<[^<>]{0,800}>>/g)) {
    if (!/\/Type\s*\/Pages\b/.test(d[0])) continue;
    const c = /\/Count\s+(\d+)/.exec(d[0]);
    if (c) most = Math.max(most, Number(c[1]));
  }
  if (most > 0) return most;
  const pages = bytes.match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0;
  return pages > 0 ? pages : null;
}

// The card thumbnail's fixed shape: every generated picture is cropped to THUMB_W x THUMB_H.
// 1.6:1 is the box's shape in a two-column grid; wider boxes crop the bottom (pages keep their top).
export const THUMB_W = 640, THUMB_H = 400;

// sips arguments that turn a w x h picture into exactly W x H with no distortion: scale until it covers, then crop.
// anchor "top" keeps the top of a page (sips reads --cropOffset 0 0 as "centre", so the top is offset row 1);
// "center" keeps the middle (photos).
export function coverPlan(w, h, W = THUMB_W, H = THUMB_H, anchor = "top") {
  if (!(w > 0 && h > 0 && W > 0 && H > 0)) return null;
  const byWidth = w * H <= h * W; // narrower (or equal) than the box: fit the width, crop the height
  const scaled = byWidth ? { w: W, h: Math.max(H, Math.round(h * W / w)) } : { w: Math.max(W, Math.round(w * H / h)), h: H };
  const resample = byWidth ? ["--resampleWidth", String(W)] : ["--resampleHeight", String(H)];
  const crop = ["-c", String(H), String(W)];
  const offset = anchor === "top" && byWidth && scaled.h > H ? ["--cropOffset", "1", "0"] : [];
  return { scaled, args: [...resample, ...crop, ...offset] };
}

// Where a W x H picture sits in a bw x bh box to cover it (CSS object-fit: cover): centred across, top-anchored down
// (anchor "top") or centred ("center"). The box clips what overflows.
export function coverRect(bw, bh, W = THUMB_W, H = THUMB_H, anchor = "top") {
  if (!(bw > 0 && bh > 0 && W > 0 && H > 0)) return { left: 0, top: 0, w: bw, h: bh };
  const s = Math.max(bw / W, bh / H);
  const w = Math.ceil(W * s), h = Math.ceil(H * s);
  return { left: Math.floor((bw - w) / 2), top: anchor === "top" ? 0 : Math.floor((bh - h) / 2), w, h };
}

export function extractHtmlTitle(text) {
  if (typeof text !== "string") return "";
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text);
  if (!m) return "";
  return safeSlice(m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), 80);
}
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
    if (s) return s.length > max ? safeSlice(s, max - 1).trimEnd() + "…" : sanitizeUtf16(s);
  }
  return "(no text)";
}
// A short stretch of `text` around a mention, on one line.
export function around(text, at, len) {
  const from = Math.max(0, at - SNIPPET_BEFORE), to = Math.min(text.length, at + len + SNIPPET_AFTER);
  return (from > 0 ? "…" : "") + safeRange(text, from, to).replace(/\s+/g, " ").trim() + (to < text.length ? "…" : "");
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
// Records Mentions never reads are most of a session's bytes: Pi's compaction summaries and extension entries, and
// tool output (Pi tool results, Claude tool_result turns, Codex call outputs). A marker with an unescaped `":"` can
// only be JSON structure, never text inside a string, so such a line is skipped without paying for JSON.parse.
// SLIM_PERL is the same rule for the session's own Mac, so those bytes never cross the link to a linked machine.
const SKIP_BIG = 4096;
// Tested on the line's first 40 characters: QuickJS tries an anchored regex at every position of a 100 KB line.
const SKIP_PI_TYPES = /^\{"type":"(?:compaction|branch_summary|custom|custom_message)"/;
const SKIP_MARKERS = ['"role":"toolResult"', '"type":"function_call_output"', '"type":"custom_tool_call_output"'];
export function skippableRecord(raw) {
  if (raw.startsWith('{"type":"') && SKIP_PI_TYPES.test(raw.slice(0, 40))) return true;
  if (raw.length < SKIP_BIG || raw.startsWith('{"oc_type"')) return false;
  for (const m of SKIP_MARKERS) if (raw.includes(m)) return true;
  return raw.includes('"type":"tool_result"') && raw.includes('"type":"user"');
}
export const SLIM_SKIP_PERL = '/^\\{"type":"(?:compaction|branch_summary|custom|custom_message)"/ || (length($_) >= 4096 && !/^\\{"oc_type"/ && (/"role":"toolResult"|"type":"function_call_output"|"type":"custom_tool_call_output"/ || (/"type":"tool_result"/ && /"type":"user"/)))';
export const SLIM_PERL = `print unless ${SLIM_SKIP_PERL};`;

// `tail` is the end of a session file (a cut first line is skipped as unparsable). Supports Pi, Antigravity CLI,
// Claude Code, Codex, Cursor and OpenCode records. Result:
//   roots: { [id]: { label, tag, path } }, turns: [{ id, time, label, full, ts }] oldest first, entries: [one per file per turn].
export function parseSession(tail, { cwd, home, now = 0, branch = null, maxTurns = 30 } = {}) {
  return createParser({ cwd, home, now, branch }).feed(tail).snapshot({ now, maxTurns });
}

// The same parse, fed a session in pieces: feed() the complete lines a read brought, snapshot() whenever the view
// needs data. A poll then parses only what the agent appended instead of the whole tail again.
export function createParser({ cwd, home, now = 0, branch = null, keepTurns = 60 } = {}) {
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

  const line = (raw) => {
    if (!raw.startsWith("{") || skippableRecord(raw)) return;
    let o;
    try { o = parseJson(raw); } catch { return; }
    record(o);
  };
  const record = (o) => {

    // ---- OpenCode (exported from opencode.db as `{ oc_type, ts, data }`) ----
    if (typeof o.oc_type === "string") {
      const ts = (last = typeof o.ts === "number" ? o.ts : last);
      const d = o.data ?? {};
      if (o.oc_type === "user") { open(ts, d.text ?? textOf(d.content)); return; }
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
      return;
    }

    // ---- Antigravity CLI (`transcript.jsonl`) ----
    if (o.type === "USER_INPUT" || o.type === "PLANNER_RESPONSE") {
      const ts = (last = stampOf(o, o, last));
      if (o.type === "USER_INPUT") {
        open(ts, unwrapTag(String(o.content ?? ""), "USER_REQUEST"));
        return;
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
      return;
    }

    // ---- Codex (`rollout-*.jsonl`) ----
    if (o.type === "event_msg" || o.type === "response_item") {
      const p = o.payload ?? {};
      const ts = (last = stampOf(o, p, last));
      if (o.type === "event_msg") {
        if (p.type === "user_message" && typeof p.message === "string") openDedup(ts, p.message);
        else if (p.type === "agent_message" && typeof p.message === "string") { if (!cur) open(ts, null); addText(p.message, ts); }
        return;
      }
      if (p.type === "message" && p.role === "user") {
        const txt = textOf(p.content);
        if (!CODEX_BOILERPLATE.test(txt)) openDedup(ts, txt);
        return;
      }
      if (p.type === "message" && p.role === "assistant") {
        if (!cur) open(ts, null);
        addText(textOf(p.content), ts);
        return;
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
        return;
      }
      if (p.type === "function_call") {
        if (!cur) open(ts, null);
        let a = {};
        try { a = typeof p.arguments === "string" ? parseJson(p.arguments) : (p.arguments ?? {}); } catch { /* ignore */ }
        addToolUse(p.name, a, ts);
      }
      return;
    }

    // ---- Claude Code (`~/.claude/projects/<slug>/<id>.jsonl`) ----
    if ((o.type === "user" || o.type === "assistant") && o.message) {
      if (o.isSidechain || o.isMeta) return;
      const m = o.message;
      const ts = (last = stampOf(o, m, last));
      if (o.type === "user") {
        if (Array.isArray(m.content) && m.content.some((x) => x && x.type === "tool_result")) return;
        const txt = textOf(m.content);
        if (labelOf(txt) !== "(no text)") open(ts, txt);
        return;
      }
      if (!Array.isArray(m.content)) return;
      if (!cur) open(ts, null);
      for (const it of m.content) {
        if (it?.type === "tool_use") addToolUse(it.name, it.input ?? {}, ts);
        else if (it?.type === "text") addText(it.text, ts);
      }
      return;
    }

    // ---- Cursor (`~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`) ----
    if (!o.type && (o.role === "user" || o.role === "assistant") && o.message) {
      const m = o.message;
      if (o.role === "user") {
        const rawTxt = textOf(m.content);
        const parsedTs = parseCursorTimestamp(rawTxt);
        const ts = (last = Number.isFinite(parsedTs) ? parsedTs : stampOf(o, m, last));
        open(ts, unwrapTag(rawTxt, "user_query"));
        return;
      }
      if (!Array.isArray(m.content)) return;
      if (!cur) open(last, null);
      for (const it of m.content) {
        if (it?.type === "tool_use") addToolUse(it.name, it.input ?? {}, last);
        else if (it?.type === "text") addText(it.text, last);
      }
      return;
    }

    // ---- Pi (`~/.pi/agent/sessions/--...--/*.jsonl`) ----
    const m = o.message;
    if (o.type !== "message" || !m) return;
    const ts = (last = stampOf(o, m, last));
    if (m.role === "user") { open(ts, textOf(m.content)); return; }
    if (m.role !== "assistant" || !Array.isArray(m.content)) return;
    if (!cur) open(ts, null);
    for (const it of m.content) {
      if (it.type === "toolCall") {
        const a = it.arguments ?? {};
        if ((it.name === "write" || it.name === "edit") && typeof a.path === "string") addWrite(a.path, it.name, ts);
        else if (it.name === "read" && typeof a.path === "string") addRead(a.path, a.offset ?? null, "read", ts);
        else if (it.name === "bash" && typeof a.command === "string") addCommand(a.command, ts);
      } else if (it.type === "text") addText(it.text, ts);
    }
  };
  return {
    feed(text) {
      for (const raw of text.split("\n")) line(raw);
      // Only the newest turns are ever shown; a long-lived parser drops the rest in batches.
      if (turns.length > keepTurns * 2) turns.splice(0, turns.length - keepTurns);
      return this;
    },
    snapshot({ now = 0, maxTurns = 30 } = {}) {
      const kept = turns.slice(-maxTurns), entries = [];
      for (const t of kept) for (const e of t.mentions.values()) entries.push({ ...e, age: ageOf(now - e.ts) });
      return { roots: { ...roots }, turns: kept.map(({ mentions, ...t }) => t), entries, home, cwd, now };
    },
  };
}

// Paths found by a regex only count when they are files on disk (main.js asks the shell); the rest are tool-call paths.
export const softPaths = (data) => [...new Set(data.entries.filter((e) => e.soft).map((e) => e.path))];
export const keepExisting = (data, exists) => ({ ...data, entries: data.entries.filter((e) => !e.soft || exists.has(e.path)) });
// Paths a tool named (read, wrote, edited): they stay listed, but one checked and missing is marked `gone`.
export const hardPaths = (data) => [...new Set(data.entries.filter((e) => !e.soft && !e.isUrl && e.path).map((e) => e.path))];
export const markGone = (data, missing) => missing.size
  ? { ...data, entries: data.entries.map((e) => !e.isUrl && missing.has(e.path) ? { ...e, gone: true } : e) }
  : data;
// The folded group at the bottom of every view that holds files no longer on disk.
export const GONE = { id: "gone", label: "Not on disk" };

// ---- data -> rows ----
const sortKey = (s) => s.toLowerCase().replace(/\d+/g, (d) => d.padStart(16, "0"));
const naturalCompare = (a, b) => {
  const ka = sortKey(a), kb = sortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
};

// Build a trie of files below `base` (using `relOf(item)` for folder segments), compute subtree counts/recency,
// and collapse single-child folder chains (`keepRoot` keeps the root's own name separate from its first child).
function buildTrie(items, base, name, relOf, newestMap) {
  const root = { name, fullPath: base, dirs: new Map(), files: [], count: 0, newest: 0 };
  for (const item of items) {
    let node = root;
    let cur = base;
    for (const seg of relOf(item)) {
      cur = cur === "/" ? `/${seg}` : `${cur}/${seg}`;
      let next = node.dirs.get(seg);
      if (!next) { next = { name: seg, fullPath: cur, dirs: new Map(), files: [], count: 0, newest: 0 }; node.dirs.set(seg, next); }
      node = next;
    }
    node.files.push(item);
  }
  const finish = (node) => {
    let count = node.files.length;
    let latest = 0;
    for (const f of node.files) latest = Math.max(latest, newestMap[f.fk] ?? f.ts ?? 0);
    for (const child of node.dirs.values()) {
      finish(child);
      count += child.count;
      latest = Math.max(latest, child.newest);
    }
    node.count = count;
    node.newest = latest;
  };
  finish(root);
  return root;
}

// Shorten UUIDs / long hex hashes and overly deep compacted folder labels for the tree; the inspector keeps the full path.
export function compactLabel(name, max = 36) {
  if (!name) return "";
  const short = name.split("/").map((seg) => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return seg.slice(0, 8) + "…";
    if (/^[0-9a-f]{24,}$/i.test(seg)) return seg.slice(0, 8) + "…";
    return seg;
  });
  const joined = short.join("/");
  if (joined.length <= max || short.length <= 3) return joined;
  const lead = short[0] === "" && short.length > 4 ? `/${short[1]}` : short[0];
  const tail = short.slice(-2).join("/");
  return `${lead}/…/${tail}`;
}

function compactTrie(node, keepRoot = false) {
  const dirs = [];
  const files = [...node.files];
  const canInline = keepRoot || node.files.length > 0 || node.dirs.size > 1;
  for (const child of node.dirs.values()) {
    const c = compactTrie(child, false);
    // Inline a nested subfolder that holds only one file when this folder has siblings/files of its own.
    if (canInline && c.dirs.length === 0 && c.files.length === 1) {
      const f = c.files[0];
      const subWhere = f.treeWhere ? `${c.name}/${f.treeWhere}` : c.name;
      files.push({ ...f, treeWhere: subWhere });
    } else {
      dirs.push(c);
    }
  }
  dirs.sort((a, b) => naturalCompare(a.name, b.name));
  const out = { ...node, dirs, files };
  if (!keepRoot && out.files.length === 0 && out.dirs.length === 1) {
    const only = out.dirs[0];
    return { ...only, name: out.name ? `${out.name}/${only.name}` : only.name };
  }
  return out;
}

function buildFileRoots(items, { cwd, home, roots, newest }) {
  const liveDir = home ? `${home}/.config/herdr-app` : "";
  const wtFiles = [], liveFiles = [], homeFiles = [], sysFiles = [], urlItems = [];
  for (const x of items) {
    if (x.isUrl) urlItems.push(x);
    else if (inside(x.path, cwd)) wtFiles.push(x);
    else if (liveDir && inside(x.path, liveDir)) liveFiles.push(x);
    else if (home && inside(x.path, home)) homeFiles.push(x);
    else sysFiles.push(x);
  }
  const relSegs = (path, base) => {
    const d = dirBelow(path, base);
    return d ? d.split("/") : [];
  };
  const rootTag = (fullPath) => (/^(?:\/private)?\/tmp(?:\/|$)/.test(fullPath) ? "scratch" : "");
  const top = [];
  if (wtFiles.length) {
    const t = compactTrie(buildTrie(wtFiles, cwd, baseName(cwd), (x) => relSegs(x.path, cwd), newest), true);
    top.push({ id: "r:wt", title: roots.wt?.label ?? baseName(cwd), sub: roots.wt?.tag ?? "workspace", path: tilde(cwd, home), rank: 0, isFolder: true, node: t });
  }
  if (liveFiles.length) {
    const t = compactTrie(buildTrie(liveFiles, liveDir, "~/.config/herdr-app", (x) => relSegs(x.path, liveDir), newest), true);
    top.push({ id: "r:live", title: "~/.config/herdr-app", sub: "live setup", path: "~/.config/herdr-app", rank: 1, isFolder: true, node: t });
  }
  if (homeFiles.length) {
    const ht = buildTrie(homeFiles, home, "~", (x) => relSegs(x.path, home), newest);
    if (ht.files.length) {
      const t = compactTrie(ht, true);
      top.push({ id: `f:${home}`, title: "~", sub: "", path: "~", rank: 2, isFolder: true, node: t });
    } else {
      for (const child of ht.dirs.values()) {
        const c = compactTrie(child, false);
        const label = tilde(c.fullPath, home);
        top.push({ id: `f:${c.fullPath}`, title: label, sub: rootTag(c.fullPath), path: label, rank: 2, isFolder: true, node: c });
      }
    }
  }
  if (sysFiles.length) {
    const st = buildTrie(sysFiles, "/", "/", (x) => {
      const d = dirName(x.path);
      return d === "/" ? [] : d.slice(1).split("/");
    }, newest);
    if (st.files.length) {
      const t = compactTrie(st, true);
      top.push({ id: "f:/", title: "/", sub: "", path: "/", rank: 2, isFolder: true, node: t });
    } else {
      for (const child of st.dirs.values()) {
        const c = compactTrie(child, false);
        top.push({ id: `f:${c.fullPath}`, title: c.fullPath, sub: rootTag(c.fullPath), path: c.fullPath, rank: 2, isFolder: true, node: c });
      }
    }
  }
  if (urlItems.length) {
    let latest = 0;
    for (const u of urlItems) latest = Math.max(latest, newest[u.fk] ?? u.ts ?? 0);
    top.push({ id: `r:${URLS.id}`, title: URLS.label, sub: URLS.tag, path: URLS.path, rank: 3, isFolder: false, node: { dirs: [], files: urlItems, count: urlItems.length, newest: latest } });
  }
  top.sort((a, b) => a.rank - b.rank || b.node.newest - a.node.newest || naturalCompare(a.title, b.title));
  return top;
}

// `view` is "artifacts" (the default), "turn", "files" ("root" is an alias for "files"); `q` filters (and auto-expands
// matching groups/folders); `category` filters Artifacts ("all" | "images" | "videos" | "pages" | "documents" | "other");
// `opened[id]` expands a group or folder; `sel` (a row id) is kept while visible, else `selFile` (a file key) is found
// again after a view switch, else the first file, else the first header.
export function buildView(data, ui = {}) {
  return selectIn(buildRows(data, ui), data, ui);
}

// The selection inside rows `buildRows` made: `sel` while visible, else `selFile`, else the first file, else the first header.
// Cheap, so a key press or a click re-selects without building the rows again.
export function selectIn(base, data, { sel = null, selFile = null } = {}) {
  const rows = base.rows;
  let cur = rows.find((r) => r.id === sel);
  if (!cur && selFile) cur = rows.find((r) => r.fk === selFile);
  if (!cur) cur = rows.find((r) => !r.isHeader) ?? rows[0];
  return { ...base, selId: cur ? cur.id : null, selFile: cur && !cur.isHeader ? cur.fk : selFile, cur: cur ?? null, detail: detailOf(cur, data) };
}

// What a screen lists, before any selection: it depends only on the data and `view`, `q`, `category` and `opened`.
export function buildRows(data, { view = "artifacts", q = "", category = "all", opened = {} } = {}) {
  const mode = view === "root" ? "files" : view;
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
  const hit = (x) => !needle || [x.name, x.dir, x.path ? tilde(x.path, data.home) : "", roots[x.root]?.label ?? "", roots[x.root]?.tag ?? "", x.url ?? "", fileTypeLabel(x)].join(" ").toLowerCase().includes(needle);
  const rows = [];
  let sections = null, counts = null;
  // Files a tool named that are no longer on disk: one folded group at the bottom, closed until opened.
  const goneHead = (count) => ({ id: GONE.id, gid: GONE.id, parentId: null, depth: 0, isHeader: true, isRoot: true, isFolder: false, isFile: false, isImg: false, isGone: true, title: GONE.label, sub: "", count, isClosed: !filtering && !opened[GONE.id], path: "" });
  const goneRow = (x) => ({
    id: `${GONE.id}|${x.fk}`, gid: GONE.id, parentId: GONE.id, depth: 1, fk: x.fk, gone: true, isHeader: false, isRoot: false, isFolder: false, isFile: !x.img, isImg: x.img,
    kind: x.kind, letter: KINDS[x.kind].letter, name: x.name, where: tilde(dirName(x.path), data.home),
    meta: (total[x.fk] > 1 ? `×${total[x.fk]} · ` : "") + ageOf(now - newest[x.fk]), age: ageOf(now - newest[x.fk]), n: total[x.fk], root: x.root, dir: x.dir,
    path: x.path, url: x.url, isUrl: x.isUrl, line: x.line, snippet: x.snippet, mentions: total[x.fk],
  });
  const putGone = (items) => {
    if (!items.length) return;
    const head = goneHead(items.length);
    rows.push(head);
    if (!head.isClosed) for (const x of items) rows.push(goneRow(x));
  };

  if (mode === "artifacts") {
    const seen = new Set(), allItems = [], goneItems = [];
    for (const x of byTime) {
      if (seen.has(x.fk) || !hit(rep[x.fk])) continue;
      seen.add(x.fk);
      const best = rep[x.fk];
      const ts = newest[x.fk] ?? best.ts;
      const cat = artifactCategory(best);
      const pkind = previewKind(best);
      (best.gone ? goneItems : allItems).push({
        id: x.fk, gid: best.gone ? GONE.id : "artifacts", parentId: best.gone ? GONE.id : null, depth: best.gone ? 1 : 0, fk: x.fk, gone: Boolean(best.gone),
        isHeader: false, isRoot: false, isFolder: false, isFile: !best.img, isImg: best.img,
        kind: best.kind, letter: KINDS[best.kind].letter, name: best.name,
        where: best.isUrl ? best.dir : tilde(dirName(best.path), data.home),
        meta: (total[x.fk] > 1 ? `×${total[x.fk]} · ` : "") + ageOf(now - ts),
        age: ageOf(now - ts), ts, n: total[x.fk], root: best.root, dir: best.dir,
        path: best.path, url: best.url, isUrl: best.isUrl, line: best.line, snippet: best.snippet, mentions: total[x.fk],
        category: cat, typeLabel: fileTypeLabel(best), previewKind: pkind, bucket: timeBucket(ts, now),
      });
    }
    counts = { all: allItems.length, images: 0, videos: 0, pages: 0, documents: 0, other: 0 };
    for (const it of allItems) counts[it.category] = (counts[it.category] ?? 0) + 1;
    const activeCat = ARTIFACT_CATEGORIES.some((c) => c.id === category) ? category : "all";
    const filtered = activeCat === "all" ? allItems : allItems.filter((it) => it.category === activeCat);
    const byBucket = new Map();
    for (const it of filtered) {
      let arr = byBucket.get(it.bucket);
      if (!arr) { arr = []; byBucket.set(it.bucket, arr); }
      arr.push(it);
    }
    sections = [];
    for (const [label, items] of byBucket) {
      sections.push({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"), label, items });
      for (const it of items) rows.push(it);
    }
    const goneShown = activeCat === "all" ? goneItems : goneItems.filter((it) => it.category === activeCat);
    if (goneShown.length) {
      const head = goneHead(goneShown.length);
      sections.push({ id: GONE.id, label: GONE.label, items: head.isClosed ? [] : goneShown, gone: true, isClosed: head.isClosed, count: goneShown.length });
      rows.push(head);
      if (!head.isClosed) for (const it of goneShown) rows.push(it);
    }
  } else if (mode === "turn") {
    const groups = [...data.turns].sort((a, b) => a.ts - b.ts).map((t) => ({
      id: t.id, title: t.time, sub: t.label, path: t.full,
      // Written first, then read, then the rest; the newest first inside each.
      items: byTime.filter((x) => x.turn === t.id && !x.gone && hit(x)).sort((a, b) => KINDS[b.kind].rank - KINDS[a.kind].rank).map((x) => ({ ...x, id: `${t.id}|${x.fk}`, n: 1 })),
    })).filter((g) => g.items.length);
    groups.forEach((g) => {
      const isClosed = !filtering && !opened[g.id];
      rows.push({ id: g.id, gid: g.id, parentId: null, depth: 0, isHeader: true, isRoot: true, isFolder: false, isFile: false, isImg: false, title: g.title, sub: g.sub, count: g.items.length, isClosed, path: g.path });
      if (isClosed) return;
      const put = (x, img) => rows.push({
        id: x.id, gid: g.id, parentId: g.id, depth: 1, fk: x.fk, isHeader: false, isRoot: false, isFolder: false, isFile: !img, isImg: img, kind: x.kind, letter: KINDS[x.kind].letter, name: x.name,
        where: x.root === "wt" || x.root === URLS.id ? x.dir : roots[x.root].label + (x.dir ? `/${x.dir}` : ""),
        meta: x.age, age: x.age, n: x.n, root: x.root, dir: x.dir,
        path: x.path, url: x.url, isUrl: x.isUrl, line: x.line, snippet: x.snippet, mentions: total[x.fk],
      });
      for (const x of g.items.filter((x) => !x.img)) put(x, false);
      for (const x of g.items.filter((x) => x.img)) put(x, true);
    });
    const seenGone = new Set(), gone = [];
    for (const x of byTime) if (x.gone && !seenGone.has(x.fk) && hit(rep[x.fk])) { seenGone.add(x.fk); gone.push(rep[x.fk]); }
    putGone(gone);
  } else {
    const seen = new Set(), items = [], gone = [];
    for (const x of byTime) {
      if (seen.has(x.fk) || !hit(rep[x.fk])) continue;
      seen.add(x.fk);
      if (rep[x.fk].gone) gone.push(rep[x.fk]);
      else items.push({ ...rep[x.fk], id: x.fk, n: total[x.fk], age: ageOf(now - newest[x.fk]) });
    }
    const top = buildFileRoots(items, { cwd: data.cwd, home: data.home, roots, newest });
    const putFile = (x, parentId, depth, img) => rows.push({
      id: x.id, gid: parentId, parentId, depth, fk: x.fk, isHeader: false, isRoot: false, isFolder: false, isFile: !img, isImg: img,
      kind: x.kind, letter: KINDS[x.kind].letter, name: x.name,
      where: x.isUrl ? x.dir : (x.treeWhere ? compactLabel(x.treeWhere, 28) : ""),
      meta: (x.n > 1 ? `×${x.n} · ` : "") + x.age, age: x.age, n: x.n, root: x.root, dir: x.dir,
      path: x.path, url: x.url, isUrl: x.isUrl, line: x.line, snippet: x.snippet, mentions: total[x.fk],
    });
    const emitNode = (node, { id, parentId, depth, title, sub, path, isFolder }) => {
      const isClosed = !filtering && !opened[id];
      const shown = isFolder ? compactLabel(title) : title;
      rows.push({ id, gid: id, parentId, depth, isHeader: true, isRoot: depth === 0, isFolder, isFile: false, isImg: false, title: shown, sub, count: node.count, isClosed, path });
      if (isClosed) return;
      for (const child of node.dirs) {
        emitNode(child, { id: `f:${child.fullPath}`, parentId: id, depth: depth + 1, title: child.name, sub: "", path: tilde(child.fullPath, data.home), isFolder: true });
      }
      const files = isFolder
        ? [...node.files].sort((a, b) => KINDS[b.kind].rank - KINDS[a.kind].rank || naturalCompare(a.name, b.name))
        : node.files;
      for (const x of files.filter((x) => !x.img)) putFile(x, id, depth + 1, false);
      for (const x of files.filter((x) => x.img)) putFile(x, id, depth + 1, true);
    };
    top.forEach((g) => emitNode(g.node, { id: g.id, parentId: null, depth: 0, title: g.title, sub: g.sub, path: g.path, isFolder: g.isFolder }));
    putGone(gone);
  }

  return { view: mode, rows, sections, counts, category: mode === "artifacts" ? (ARTIFACT_CATEGORIES.some((c) => c.id === category) ? category : "all") : "all", count: Object.keys(total).length, empty: rows.length === 0 };
}

export function buildArtifacts(data, opts = {}) {
  return buildView(data, { ...opts, view: "artifacts" });
}

// Map session-touched files and URLs into shared FileBrowser `Node[]` roots (preserving workspace/live/home/scratch/links
// grouping, compacted folders, M/R/$ badges, ×N repeat counts, relative timestamps, and folded `Not on disk` entries).
export function buildFileBrowserRoots(data) {
  if (!data || !Array.isArray(data.entries) || !data.entries.length) return [];
  const roots = data.roots ?? {}, now = data.now ?? Date.now();
  const byTime = [...data.entries].sort((a, b) => b.ts - a.ts);
  const total = {}, rep = {}, newest = {};
  for (const e of byTime) {
    total[e.fk] = (total[e.fk] ?? 0) + 1;
    newest[e.fk] ??= e.ts;
    const caption = rep[e.fk]?.caption || e.caption;
    if (!rep[e.fk] || KINDS[e.kind].rank > KINDS[rep[e.fk].kind].rank) rep[e.fk] = e;
    if (caption) rep[e.fk] = { ...rep[e.fk], caption, name: caption };
  }
  const seen = new Set(), items = [], gone = [];
  for (const x of byTime) {
    if (seen.has(x.fk)) continue;
    seen.add(x.fk);
    const best = rep[x.fk];
    const age = ageOf(now - newest[x.fk]);
    const item = { ...best, id: x.fk, n: total[x.fk], age, ts: newest[x.fk] };
    if (best.gone) gone.push(item);
    else items.push(item);
  }

  const badgeTone = (kind) => (kind === "M" ? "w" : kind === "R" ? "r" : kind === "S" ? "x" : "dim");
  const toFileNode = (x, isGone = false) => {
    const meta = (x.n > 1 ? `×${x.n} · ` : "") + x.age;
    const subtitle = x.isUrl
      ? (x.dir || "")
      : isGone
        ? tilde(dirName(x.path), data.home)
        : (x.treeWhere ? compactLabel(x.treeWhere, 28) : "");
    const rowData = {
      id: isGone ? `${GONE.id}|${x.fk}` : x.id,
      fk: x.fk,
      gone: isGone,
      isHeader: false,
      isFile: !x.img,
      isImg: Boolean(x.img),
      kind: x.kind,
      letter: KINDS[x.kind].letter,
      name: x.name,
      where: subtitle,
      meta,
      age: x.age,
      n: x.n,
      root: x.root,
      dir: x.dir,
      path: x.path,
      url: x.url,
      isUrl: Boolean(x.isUrl),
      line: x.line,
      snippet: x.snippet,
      mentions: x.n,
      previewKind: previewKind(x),
      typeLabel: fileTypeLabel(x),
    };
    return {
      id: rowData.id,
      name: x.name,
      path: x.isUrl ? undefined : x.path,
      url: x.isUrl ? x.url : undefined,
      kind: x.isUrl ? "url" : "file",
      subtitle: subtitle || undefined,
      badges: x.isUrl ? [] : [{ text: KINDS[x.kind].letter, tone: badgeTone(x.kind) }],
      icon: x.isUrl ? "external-link" : undefined,
      meta,
      exists: !isGone,
      line: x.line,
      data: rowData,
    };
  };

  const toFolderNode = (trieNode, { id, title, sub, isFolder }) => {
    const shown = isFolder ? compactLabel(title) : title;
    const childFolders = (trieNode.dirs ?? []).map((child) =>
      toFolderNode(child, { id: `f:${child.fullPath}`, title: child.name, sub: "", isFolder: true })
    );
    const sortedFiles = isFolder
      ? [...(trieNode.files ?? [])].sort((a, b) => KINDS[b.kind].rank - KINDS[a.kind].rank || naturalCompare(a.name, b.name))
      : (trieNode.files ?? []);
    const childFiles = sortedFiles.map((f) => toFileNode(f, false));
    return {
      id,
      name: shown,
      kind: "folder",
      subtitle: sub || undefined,
      flat: false,
      children: [...childFolders, ...childFiles],
    };
  };

  const top = buildFileRoots(items, { cwd: data.cwd, home: data.home, roots, newest });
  const out = top.map((g) => toFolderNode(g.node, { id: g.id, title: g.title, sub: g.sub, isFolder: g.isFolder }));
  if (gone.length) {
    out.push({
      id: GONE.id,
      name: GONE.label,
      kind: "folder",
      flat: false,
      children: gone.map((x) => toFileNode(x, true)),
    });
  }
  return out;
}

// What the inspector shows for the selected row.
export function detailOf(cur, data) {
  if (!cur) return null;
  if (cur.isHeader) return { isHeader: true, isFolder: Boolean(cur.isFolder), isFile: false, isImg: false, isUrl: false, isM: false, kind: "", letter: "", name: cur.title, meta: `${cur.count} ${cur.count === 1 ? "file" : "files"}`, path: cur.path };
  const words = KINDS[cur.kind].word;
  return {
    isHeader: false, isFolder: false, isFile: true, isImg: cur.isImg, isUrl: cur.isUrl, isM: cur.kind === "M", kind: cur.kind, letter: cur.letter, name: cur.name,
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
// or null when the key is not the list's own.
export function stepKey(key, rows, selId, opened = {}, filtering = false) {
  if (!rows.length) return null;
  const name = KEY_NAMES[key] ?? null;
  if (!name) return null;
  const i = Math.max(0, rows.findIndex((r) => r.id === selId)), cur = rows[i];
  const topHeads = [];
  rows.forEach((r, j) => { if (r.isHeader && (r.depth ?? 0) === 0) topHeads.push(j); });
  const at = (j) => ({ sel: rows[Math.max(0, Math.min(rows.length - 1, j))].id });
  const isClosed = (gid) => !filtering && !opened[gid];
  const flat = !cur.isHeader && !cur.parentId && (cur.depth ?? 1) === 0;
  // A group's first direct child when open, else its header.
  const enter = (h) => at(rows[h + 1] && (rows[h + 1].depth ?? 1) > (rows[h].depth ?? 0) ? h + 1 : h);
  const parentOf = (idx) => {
    const r = rows[idx];
    if (r.parentId) {
      const pi = rows.findIndex((x) => x.id === r.parentId);
      if (pi >= 0) return pi;
    }
    const d = r.depth ?? (r.isHeader ? 0 : 1);
    for (let j = idx - 1; j >= 0; j--) if (rows[j].isHeader && (rows[j].depth ?? 0) < d) return j;
    return -1;
  };
  switch (name) {
    case "down": return at(i + 1);
    case "up": return at(i - 1);
    case "home": return at(0);
    case "end": return at(rows.length - 1);
    case "next": { const h = topHeads.find((j) => j > i); return h === undefined ? at(i) : enter(h); }
    case "prev": {
      const mine = topHeads.filter((j) => j <= i).pop(), prev = topHeads.filter((j) => j < mine).pop();
      if (mine === undefined) return at(i);
      return enter(prev !== undefined ? prev : mine);
    }
    case "left": {
      // A flat list (Artifacts) may end in a folded group: its own rows still step left and right.
      if (!topHeads.length || flat) return at(i - 1);
      if (cur.isHeader && !isClosed(cur.gid)) return { toggle: cur.gid };
      const p = parentOf(i);
      return p < 0 ? at(i) : at(p);
    }
    case "right":
      if (!topHeads.length || flat) return at(i + 1);
      if (!cur.isHeader) return null;
      return isClosed(cur.gid) ? { toggle: cur.gid } : enter(i);
  }
}
