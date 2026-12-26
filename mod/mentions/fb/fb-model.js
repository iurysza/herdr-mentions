// Pure model for the shared Herdr file browser (Mentions + Project).
// No herdr, gpui or node imports: loaded directly by Node checks and plannotator-session.mjs.

/**
 * @typedef {{ text: string, tone?: 'dim' | 'warn' | 'accent' | 'r' | 'w' | 'x' | 'inline' }} Badge
 * @typedef {{
 *   id: string,
 *   name: string,
 *   path?: string,
 *   url?: string,
 *   kind: 'file' | 'url' | 'folder',
 *   subtitle?: string,
 *   children?: Node[],
 *   badges?: Badge[],
 *   meta?: string,
 *   sort?: number,
 *   editable?: boolean,
 *   exists?: boolean,
 *   icon?: string,
 *   flat?: boolean,
 *   line?: number,
 *   data?: any
 * }} Node
 * @typedef {{
 *   id: string,
 *   depth: number,
 *   node: Node,
 *   isFolder: boolean,
 *   isOpen: boolean,
 *   count: number,
 *   match: boolean,
 *   parentId: string | null,
 *   displayName: string,
 *   collapsedIds: string[]
 * }} Row
 * @typedef {{ id: string, expanded: boolean, mode: 'preview' | 'source' | 'edit' }} PreviewState
 * @typedef {{ open: Set<string>, sel: string | null, query: string, preview: PreviewState | null }} BrowserState
 */

const EXT_MD = new Set(["md", "markdown", "mdx"]);
const EXT_IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif", "heic", "tiff"]);
const EXT_AUDIO = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"]);
const EXT_VIDEO = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v"]);
const EXT_HTML = new Set(["html", "htm"]);
const EXT_JSON = new Set(["json", "jsonc", "jsonl"]);
const EXT_BINARY = new Set(["pdf", "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "dmg", "pkg", "exe", "bin", "wasm", "dylib", "so", "a", "o", "pyc", "class", "jar", "sqlite", "db", "woff", "woff2", "ttf", "otf", "eot"]);

const CODE_FENCE = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
  json: "json", jsonc: "json", jsonl: "json",
  sh: "sh", bash: "sh", zsh: "sh",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp",
  css: "css", scss: "scss", html: "html", htm: "html", xml: "xml", svg: "xml",
  yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", sql: "sql", diff: "diff", patch: "diff",
  lua: "lua", luau: "lua",
};

/** Precomputed natural sort key: lowercase with digit runs zero-padded for single-pass comparison. */
export const sortKey = (name) => String(name ?? "").toLowerCase().replace(/\d+/g, (d) => d.padStart(16, "0"));

const cmpKeyed = (x, y, a, b) => (x < y ? -1 : x > y ? 1 : a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));

/** Natural case-insensitive comparison. */
export const naturalCompare = (a, b) => cmpKeyed(sortKey(a), sortKey(b), String(a ?? ""), String(b ?? ""));

/** Lowercase extension without leading dot, or "". */
export function extOf(nameOrPath) {
  const base = String(nameOrPath ?? "").split("/").at(-1) ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

/** Code-fence language hint for syntax-highlighted source display. */
export function codeFenceLang(nameOrPath) {
  const base = String(nameOrPath ?? "").split("/").at(-1) ?? "";
  if (/^(gnu)?makefile$/i.test(base)) return "makefile";
  if (/^dockerfile$/i.test(base)) return "dockerfile";
  return CODE_FENCE[extOf(base)] ?? "";
}

// A consumer's `previewMode` (proj's names) as a preview kind; "binary" is refined by extension below.
const MODE_KIND = { markdown: "markdown", json: "json", image: "image", browser: "html", text: "text" };

/** Kinds read as text: shown, sourced and edited as text. Everything else never goes through readTextFile. */
export const TEXT_KINDS = new Set(["markdown", "json", "html", "text"]);
export const isTextKind = (kind) => TEXT_KINDS.has(kind);

/** Classify a node for preview rendering: its `previewMode` when the consumer gives one, else its extension. */
export function previewKind(node) {
  if (!node) return "text";
  if (node.kind === "url" || (!node.path && node.url)) return "url";
  const ext = extOf(node.path || node.name);
  const byExt = EXT_AUDIO.has(ext) ? "audio" : EXT_VIDEO.has(ext) ? "video" : ext === "pdf" ? "pdf" : "binary";
  if (node.previewMode === "binary") return byExt;
  if (MODE_KIND[node.previewMode]) return MODE_KIND[node.previewMode];
  if (EXT_MD.has(ext)) return "markdown";
  if (EXT_IMG.has(ext)) return "image";
  if (EXT_AUDIO.has(ext) || EXT_VIDEO.has(ext) || EXT_BINARY.has(ext)) return byExt;
  if (EXT_HTML.has(ext)) return "html";
  if (EXT_JSON.has(ext)) return "json";
  return "text";
}

/** The `<title>` of an HTML page, else "". */
export function htmlTitle(text) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(text ?? ""));
  return m ? m[1].replace(/\s+/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").trim() : "";
}

/** "812 B", "4.2 KB", "1.3 MB". */
export function humanBytes(n) {
  const b = Number(n) || 0;
  return b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;
}

/** Whether a node can be sent to `plannotator annotate` (markdown, text/code/json, html, or URL). */
export function canAnnotateNode(node) {
  if (!node || node.kind === "folder") return false;
  if (node.exists === false) return false;
  if (node.kind === "url") return Boolean(node.url);
  if (!node.path) return false;
  const ext = extOf(node.path || node.name);
  if (EXT_IMG.has(ext) || EXT_AUDIO.has(ext) || EXT_VIDEO.has(ext) || EXT_BINARY.has(ext)) return false;
  return isTextKind(previewKind(node));
}

/** Extract loopback Plannotator URL from CLI stderr output. */
export function extractPlannotatorUrl(output) {
  if (typeof output !== "string" || !output) return null;
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s"'<>]*/i.exec(output);
  return m ? m[0].replace(/[.,;)]+$/, "") : null;
}

/** Parse `plannotator --json` stdout into a delivery decision; `target` is the record's, when it names one. */
export function parsePlannotatorResult(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return { shouldSend: false, decision: "dismissed", message: "" };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") {
      const decision = String(parsed.decision ?? "").toLowerCase();
      const message = String(parsed.message ?? parsed.feedback ?? "").trim();
      const t = parsed.target;
      const target = typeof t === "string" && t ? { target: t } : Array.isArray(t) && t.length ? { target: t.map(String) } : {};
      if (decision === "dismissed") return { shouldSend: false, decision: "dismissed", message: "" };
      if (decision === "approved" && !message) return { shouldSend: false, decision: "approved", message: "" };
      if (message) return { shouldSend: true, decision: decision || "annotated", message, ...target };
      return { shouldSend: false, decision: decision || "dismissed", message: "" };
    }
  } catch { /* fall through to plaintext */ }
  if (/^Review session closed without feedback\.?$/i.test(trimmed)) {
    return { shouldSend: false, decision: "dismissed", message: "" };
  }
  return { shouldSend: true, decision: "annotated", message: trimmed };
}

/**
 * The line naming what the feedback is on: `plannotator --json` returns bare feedback and leaves that to the caller.
 * `recordTarget` (the JSON record's) wins over `target`, the path the session was started with.
 */
export function feedbackTargetLine({ mode = "annotate", recordTarget = undefined, target = "", commit = "", cwd = "", isFolder = false }) {
  if (mode === "review") return commit ? `Commit: ${commit}${cwd ? ` in ${cwd}` : ""}` : "";
  if (Array.isArray(recordTarget) && recordTarget.length) return `Files: ${recordTarget.join(", ")}`;
  const value = typeof recordTarget === "string" && recordTarget ? recordTarget : target;
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return `URL: ${value}`;
  return `${isFolder ? "Folder" : "File"}: ${value}`;
}

/** A name fit to show another machine's agent: one plain file name, else "" (nothing is named). Never a path to open. */
export function safeFeedbackLabel(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 255 || value === "." || value === "..") return "";
  return /[/\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? "" : value;
}

/** The `feedbackLabel` when the file or the agent is on another machine: the base name of the file's own path, never of a copy made here. */
export function remoteFeedbackLabel(remotePath) {
  return safeFeedbackLabel(typeof remotePath === "string" ? remotePath.split("/").pop() : "");
}

/** Whether an hc address is another machine's terminal: `machine/tN`, where this computer's is a bare `tN`. */
export function isRemoteTerminal(address) {
  return typeof address === "string" && address.includes("/");
}

/** Put `line` under the feedback's `# …` title (Pi's Plannotator card reads that title first), or on top without one. */
export function withFeedbackTarget(message, line) {
  const text = String(message ?? "");
  if (!line || !text) return text;
  const lines = text.split("\n");
  if (lines.includes(line)) return text;
  if (!/^# /.test(lines[0])) return `${line}\n\n${text}`;
  const rest = lines.slice(1).join("\n").replace(/^\s+/, "");
  return rest ? `${lines[0]}\n\n${line}\n\n${rest}` : `${lines[0]}\n\n${line}`;
}

/** Replace a leading home prefix with "~". */
export function shortPath(p, homeDir = "") {
  const s = String(p ?? "");
  if (!homeDir || !s) return s;
  const h = homeDir.replace(/\/+$/, "");
  return s === h ? "~" : s.startsWith(h + "/") ? "~" + s.slice(h.length) : s;
}

/**
 * Build nested folder `Node[]` trees from flat entries carrying a relative path.
 * @param {any[]} entries
 * @param {{
 *   stripPrefix?: string,
 *   idPrefix?: string,
 *   relOf?: (e: any) => string,
 *   toNode: (e: any, name: string, rel: string) => Node,
 *   sortFolders?: boolean
 * }} opts
 * @returns {Node[]}
 */
export function buildTreeFromPaths(entries, { stripPrefix = "", idPrefix = "dir:", relOf = (e) => e.rel ?? e.relPath ?? e.name ?? "", toNode, sortFolders = true }) {
  /** @type {{ node: Node | null, folders: Map<string, any>, files: Node[] }} */
  const root = { node: null, folders: new Map(), files: [] };
  const prefix = stripPrefix ? (stripPrefix.endsWith("/") ? stripPrefix : stripPrefix + "/") : "";

  for (const entry of entries ?? []) {
    let rel = String(relOf(entry) ?? "").replace(/^\/+/, "");
    if (prefix && rel.startsWith(prefix)) rel = rel.slice(prefix.length);
    const parts = rel.split("/").filter(Boolean);
    if (!parts.length) continue;

    let cur = root;
    let accum = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      accum = accum ? `${accum}/${seg}` : seg;
      let next = cur.folders.get(seg);
      if (!next) {
        next = {
          node: { id: `${idPrefix}${accum}`, name: seg, kind: "folder", children: [] },
          folders: new Map(),
          files: [],
        };
        cur.folders.set(seg, next);
      }
      cur = next;
    }
    const leafName = parts[parts.length - 1];
    cur.files.push(toNode(entry, leafName, rel));
  }

  const finalize = (bucket) => {
    const folders = [...bucket.folders.values()].map((sub) => {
      sub.node.children = finalize(sub);
      return sub.node;
    });
    if (sortFolders) {
      const keyed = folders.map((n) => ({ n, k: sortKey(n.name) }));
      keyed.sort((a, b) => (a.n.sort ?? 0) - (b.n.sort ?? 0) || cmpKeyed(a.k, b.k, a.n.name, b.n.name));
      folders.splice(0, folders.length, ...keyed.map((x) => x.n));
    }
    const files = bucket.files.slice();
    if (sortFolders) {
      const keyed = files.map((n) => ({ n, k: sortKey(n.name) }));
      keyed.sort((a, b) => (a.n.sort ?? 0) - (b.n.sort ?? 0) || cmpKeyed(a.k, b.k, a.n.name, b.n.name));
      files.splice(0, files.length, ...keyed.map((x) => x.n));
    }
    return [...folders, ...files];
  };

  return finalize(root);
}

function matchesQuery(node, needle) {
  if (!needle) return true;
  if (node.name && node.name.toLowerCase().includes(needle)) return true;
  if (node.path && node.path.toLowerCase().includes(needle)) return true;
  if (node.url && node.url.toLowerCase().includes(needle)) return true;
  if (node.subtitle && node.subtitle.toLowerCase().includes(needle)) return true;
  return false;
}

/**
 * Flatten a forest of `Node`s into visible `Row`s, respecting fold state, single-child folder flattening,
 * and substring filtering (which keeps ancestors of matching leaves and auto-opens them).
 * @param {Node[]} roots
 * @param {{ open?: Set<string>, query?: string, flatten?: boolean }} [opts]
 * @returns {Row[]}
 */
export function buildRows(roots, { open = new Set(), query = "", flatten = true } = {}) {
  const needle = String(query ?? "").trim().toLowerCase();
  const filtering = needle.length > 0;

  // Single-pass filter + leaf count annotation so rendering and flattening stay O(N).
  const annotate = (node) => {
    if (node.kind !== "folder") {
      const hit = matchesQuery(node, needle);
      return filtering && !hit ? null : { node, children: [], count: 1, match: filtering && hit };
    }
    const kids = [];
    let count = 0;
    const selfHit = filtering && matchesQuery(node, needle);
    for (const c of node.children ?? []) {
      const res = selfHit && c.kind !== "folder"
        ? { node: c, children: [], count: 1, match: matchesQuery(c, needle) }
        : annotate(c);
      if (res) {
        kids.push(res);
        count += res.count;
      }
    }
    if (filtering && !selfHit && kids.length === 0) return null;
    return { node, children: kids, count, match: selfHit };
  };

  /** @type {Row[]} */
  const rows = [];

  const emit = (items, depth, parentId) => {
    for (const item of items) {
      if (item.node.kind !== "folder") {
        rows.push({
          id: item.node.id,
          depth,
          node: item.node,
          isFolder: false,
          isOpen: false,
          count: 0,
          match: item.match,
          parentId,
          displayName: item.node.name,
          collapsedIds: [item.node.id],
        });
        continue;
      }

      // Collapse single-child folder chains (a / b / c) unless a folder opts out via `flat: false`.
      let cur = item;
      let displayName = cur.node.name;
      const collapsedIds = [cur.node.id];
      while (
        flatten
        && cur.node.flat !== false
        && cur.children.length === 1
        && cur.children[0].node.kind === "folder"
        && cur.children[0].node.flat !== false
      ) {
        cur = cur.children[0];
        displayName += ` / ${cur.node.name}`;
        collapsedIds.push(cur.node.id);
      }

      const isOpen = filtering
        ? cur.children.length > 0
        : collapsedIds.every((id) => open.has(id));

      rows.push({
        id: cur.node.id,
        depth,
        node: cur.node,
        isFolder: true,
        isOpen,
        count: cur.count,
        match: item.match || cur.match,
        parentId,
        displayName,
        collapsedIds,
      });

      if (isOpen && cur.children.length > 0) {
        emit(cur.children, depth + 1, cur.node.id);
      }
    }
  };

  const annotated = [];
  for (const r of roots ?? []) {
    const a = annotate(r);
    if (a) annotated.push(a);
  }
  emit(annotated, 0, null);
  return rows;
}

/** Find a node by id anywhere in a forest (including inside collapsed folders). */
export function findNodeById(roots, id) {
  if (!id) return null;
  for (const n of roots ?? []) {
    if (n.id === id) return n;
    if (n.children?.length) {
      const hit = findNodeById(n.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

/** Collect all non-folder nodes in depth-first tree order (for sibling stepping). */
export function leafRows(rows) {
  return (rows ?? []).filter((r) => !r.isFolder);
}

const KIND_GROUP = { image: "image", video: "video", audio: "audio", pdf: "pdf", html: "html", markdown: "document", json: "document", text: "document" };

/** A file's preview category for Prev/Next: image, video, audio, pdf, html, document (markdown, text, code) or other. */
export function previewGroupOf(node) {
  if (!node || node.kind === "folder") return "other";
  return KIND_GROUP[previewKind(node)] ?? "other";
}

/**
 * The preview's Prev/Next list: visible, existing files in `rows` that share the opened file's preview group, in row order,
 * each id once. `index` is -1 when the opened file isn't among them; there is no wrap at either end.
 * @param {Row[]} rows
 * @param {string | null} currentId
 */
export function previewSequence(rows, currentId) {
  const none = { items: [], index: -1, total: 0, prev: null, next: null };
  if (!currentId) return none;
  const cur = (rows ?? []).find((r) => r.id === currentId && !r.isFolder);
  if (!cur) return none;
  const group = previewGroupOf(cur.node);
  const seen = new Set();
  const items = [];
  for (const r of rows ?? []) {
    if (r.isFolder || r.node.kind === "folder" || r.node.exists === false || seen.has(r.id)) continue;
    if (previewGroupOf(r.node) !== group) continue;
    seen.add(r.id);
    items.push(r.node);
  }
  const index = items.findIndex((n) => n.id === currentId);
  if (index < 0) return { ...none, items, total: items.length };
  return { items, index, total: items.length, prev: items[index - 1] ?? null, next: items[index + 1] ?? null };
}

/** Initial browser state. */
export function initialState(openIds = []) {
  return {
    open: new Set(openIds),
    sel: null,
    query: "",
    preview: null,
  };
}

/**
 * Map a normalized key name and current row to a high-level intent.
 * @param {string} key
 * @param {Row | null} row
 * @param {{ inPreview?: boolean, extraKeys?: Record<string, string> | null }} [opts]
 */
export function keyIntent(key, row, { inPreview = false, extraKeys = null } = {}) {
  if (!key) return null;
  if (inPreview) {
    if (key === "escape" || key === "backspace") return { type: "close-preview" };
    if (key === "[" || key === "left" || key === "ArrowLeft") return { type: "step", d: -1 };
    if (key === "]" || key === "right" || key === "ArrowRight") return { type: "step", d: 1 };
    if (key === "s") return { type: "source" };
    if (key === "f" || key === "enter") return { type: "expand" };
    if (key === "a") return { type: "action", id: "annotate" };
    if (key === "e") return { type: "action", id: "nvim" };
    if (key === "o") return { type: "action", id: "open" };
    if (key === "y") return { type: "action", id: "copy" };
    if (extraKeys && extraKeys[key]) return { type: "action", id: extraKeys[key] };
    return null;
  }

  if (key === "j" || key === "down" || key === "ArrowDown") return { type: "move", d: 1 };
  if (key === "k" || key === "up" || key === "ArrowUp") return { type: "move", d: -1 };
  if (key === "g" || key === "home") return { type: "edge", to: "first" };
  if (key === "G" || key === "end") return { type: "edge", to: "last" };
  if (key === "h" || key === "left" || key === "ArrowLeft") return { type: "fold" };
  if (key === "l" || key === "right" || key === "ArrowRight") return { type: "unfold" };
  if (key === "enter") return row?.isFolder ? { type: "toggle" } : { type: "preview" };
  if (key === " " || key === "space") return row?.isFolder ? { type: "toggle" } : { type: "preview" };
  if (key === "/") return { type: "filter" };
  if (key === "escape") return { type: "escape" };
  if (key === "a") return { type: "action", id: "annotate" };
  if (key === "e") return { type: "action", id: "nvim" };
  if (key === "o") return { type: "action", id: "open" };
  if (key === "y") return { type: "action", id: "copy" };
  if (extraKeys && extraKeys[key]) return { type: "action", id: extraKeys[key] };
  return null;
}

/**
 * Pure state reducer over visible `rows`.
 * @param {BrowserState} state
 * @param {any} intent
 * @param {Row[]} rows
 * @returns {BrowserState}
 */
export function reduce(state, intent, rows) {
  if (!intent) return state;
  const list = rows ?? [];
  const idx = state.sel ? list.findIndex((r) => r.id === state.sel) : -1;
  const cur = idx >= 0 ? list[idx] : null;

  switch (intent.type) {
    case "move": {
      if (!list.length) return state;
      const nextIdx = idx < 0
        ? (intent.d > 0 ? 0 : list.length - 1)
        : Math.max(0, Math.min(list.length - 1, idx + intent.d));
      const nextId = list[nextIdx].id;
      return nextId === state.sel ? state : { ...state, sel: nextId };
    }
    case "edge": {
      if (!list.length) return state;
      const nextId = intent.to === "first" ? list[0].id : list[list.length - 1].id;
      return nextId === state.sel ? state : { ...state, sel: nextId };
    }
    case "select": {
      return intent.id === state.sel ? state : { ...state, sel: intent.id ?? null };
    }
    case "fold": {
      if (!cur) return state;
      if (cur.isFolder && cur.isOpen) {
        const open = new Set(state.open);
        for (const id of cur.collapsedIds) open.delete(id);
        return { ...state, open };
      }
      if (cur.parentId) return { ...state, sel: cur.parentId };
      return state;
    }
    case "unfold": {
      if (!cur) return state;
      if (cur.isFolder && !cur.isOpen) {
        const open = new Set(state.open);
        for (const id of cur.collapsedIds) open.add(id);
        return { ...state, open };
      }
      if (cur.isFolder && cur.isOpen && idx + 1 < list.length && list[idx + 1].depth > cur.depth) {
        return { ...state, sel: list[idx + 1].id };
      }
      return state;
    }
    case "toggle": {
      const target = intent.id ? list.find((r) => r.id === intent.id) : cur;
      if (!target || !target.isFolder) return state;
      const open = new Set(state.open);
      if (target.isOpen) {
        for (const id of target.collapsedIds) open.delete(id);
      } else {
        for (const id of target.collapsedIds) open.add(id);
      }
      return { ...state, open, sel: target.id };
    }
    case "preview": {
      const target = intent.id ? list.find((r) => r.id === intent.id) : cur;
      if (!target || target.isFolder) return state;
      return {
        ...state,
        sel: target.id,
        preview: {
          id: target.id,
          expanded: intent.expanded ?? state.preview?.expanded ?? false,
          mode: intent.mode ?? "preview",
        },
      };
    }
    case "close-preview": {
      return state.preview ? { ...state, preview: null } : state;
    }
    case "expand": {
      if (!state.preview) return state;
      return { ...state, preview: { ...state.preview, expanded: !state.preview.expanded } };
    }
    case "source": {
      if (!state.preview) return state;
      const mode = state.preview.mode === "source" ? "preview" : "source";
      return { ...state, preview: { ...state.preview, mode } };
    }
    case "step": {
      if (!state.preview) return state;
      const nav = previewSequence(list, state.preview.id);
      const next = intent.d < 0 ? nav.prev : nav.next;
      if (!next) return state;
      return {
        ...state,
        sel: next.id,
        preview: { ...state.preview, id: next.id, mode: "preview" },
      };
    }
    case "set-query": {
      const query = String(intent.query ?? "");
      return query === state.query ? state : { ...state, query };
    }
    case "clear-query": {
      return state.query ? { ...state, query: "" } : state;
    }
    case "sync": {
      const selOk = state.sel && list.some((r) => r.id === state.sel);
      const sel = selOk ? state.sel : (list[0]?.id ?? null);
      const previewOk = !state.preview || Boolean(intent.hasPreviewNode ?? list.some((r) => r.id === state.preview.id));
      const preview = previewOk ? state.preview : null;
      if (sel === state.sel && preview === state.preview) return state;
      return { ...state, sel, preview };
    }
    default:
      return state;
  }
}
