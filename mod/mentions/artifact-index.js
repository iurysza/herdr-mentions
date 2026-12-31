// A project's persistent artifacts, the logic with no Herdr in it: read `~/.projects/<slug>/artifacts/index.json` (schema v1,
// owned by the `nexus artifact` CLI), filter and sort it, find the project a terminal belongs to, and word the CLI calls that
// change it. The index is only ever read here: every write goes through `nexus`, which locks and replaces it atomically.
import { ageOf, artifactCategory, baseName, fileTypeLabel, linkCard, parseJson, previewKind } from "./model.js";
import { holdsAll, insideOf, searchWords } from "./artifact-search.js";

export const INDEX_SCHEMA = 1;
/** The Project view's kind filter: `label` names the pill, `one` the chip on a row. */
export const ARTIFACT_KINDS = [
  { id: "all", label: "All", one: "" },
  { id: "report", label: "Reports", one: "Report" },
  { id: "studio", label: "Studios", one: "Studio" },
  { id: "spec", label: "Specs", one: "Spec" },
  { id: "media", label: "Media", one: "Media" },
  { id: "diff", label: "Diffs", one: "Diff" },
  { id: "link", label: "Links", one: "Link" },
  { id: "other", label: "Other", one: "Other" },
];
/** The filter pills: the kinds, and Press after All. Press is a set of reports, not a kind a record can have. */
export const KIND_FILTERS = [ARTIFACT_KINDS[0], { id: "press", label: "Press", tip: "Daily reports, Front Pages and Weekly Editions" }, ...ARTIFACT_KINDS.slice(1)];
const KIND_IDS = new Set(ARTIFACT_KINDS.map((k) => k.id).filter((id) => id !== "all"));
const kindName = (id) => ARTIFACT_KINDS.find((k) => k.id === id)?.one ?? "Other";

const text = (v) => (typeof v === "string" && v.trim() ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
const isWeb = (url) => /^https?:\/\/[^/?#\s]/i.test(url ?? "");
/** A project's folder name (or the Press's own `_journal`), safe as a path segment and as a CLI word. */
export const isSlug = (s) => typeof s === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s);

/** How the Project scope draws its rows; the first is the default. */
export const PROJECT_LAYOUTS = [{ key: "cards", label: "Cards" }, { key: "list", label: "List" }, { key: "calendar", label: "Calendar" }];
/** The layout `v` goes to next. */
export const nextLayout = (key) => PROJECT_LAYOUTS[(PROJECT_LAYOUTS.findIndex((l) => l.key === key) + 1) % PROJECT_LAYOUTS.length];

/** Whose artifacts show: Iury's own, or also what agents hand each other. The first is the default. */
export const AUDIENCES = [{ key: "user", label: "For me" }, { key: "all", label: "All" }];

export const freshProjectUI = () => ({ audience: "user", q: "", kind: "all", tag: null, pinned: false, tagsOpen: false, sel: null });

// One record as the view uses it, or null when it can't be opened or named to the CLI. `project` is the folder it was read
// from, whatever the record says.
function record(raw, project) {
  if (!raw || typeof raw !== "object" || !/^art_[0-9a-f]{8}$/.test(raw.id ?? "")) return null;
  const url = isWeb(raw.url) ? raw.url : null;
  const path = !url && typeof raw.path === "string" && raw.path.startsWith("/") ? raw.path : null;
  if (!url && !path) return null;
  return {
    id: raw.id, project, path, url,
    title: text(raw.title) ?? (url || baseName(path)),
    kind: KIND_IDS.has(raw.kind) ? raw.kind : "other",
    // Anything but "internal" is for the user: records from before there was an audience have none.
    audience: raw.audience === "internal" ? "internal" : "user",
    source: url ? "url" : raw.source === "bundle" ? "bundle" : "file",
    previewMode: text(raw.previewMode) ?? "",
    exists: raw.exists !== false,
    tags: [...new Set(list(raw.tags).filter((x) => text(x)))],
    summary: text(raw.summary), pinned: raw.pinned === true, cardId: text(raw.cardId), author: text(raw.author),
    taskId: text(raw.taskId), relPath: text(raw.relPath), sessionId: text(raw.sessionId), createdAt: text(raw.createdAt) ?? "",
    updatedAt: text(raw.updatedAt) ?? text(raw.createdAt) ?? "",
  };
}

/**
 * One index.json: `{ artifacts, problem }`. `problem` is null, "missing" (no file, or an empty one), "corrupt" (not JSON, or
 * not an index) or "version" (a schema this build doesn't know). A bad record is dropped on its own; the rest still show.
 */
export function parseArtifactIndex(raw, project) {
  if (raw == null || !String(raw).trim()) return { artifacts: [], problem: "missing" };
  let doc;
  try { doc = parseJson(raw); } catch { return { artifacts: [], problem: "corrupt" }; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { artifacts: [], problem: "corrupt" };
  if (doc.schemaVersion !== INDEX_SCHEMA) return { artifacts: [], problem: doc.schemaVersion === undefined ? "corrupt" : "version" };
  if (doc.artifacts != null && !Array.isArray(doc.artifacts)) return { artifacts: [], problem: "corrupt" };
  return { artifacts: list(doc.artifacts).map((r) => record(r, project)).filter(Boolean), problem: null };
}

/** Pinned first, then the newest update, then the id. Timestamps are UTC RFC 3339 of one width, but parse them anyway. */
export function sortArtifacts(items) {
  const at = (a) => Date.parse(a.updatedAt) || 0;
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || at(b) - at(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ---- Press ----

/** Where Press editions about every project may be kept, besides the project the Press is set to file them under. */
const PRESS_DESKS = new Set(["_journal", "chief-bridge"]);

/** A report the Press wrote: tagged "press", or registered by it (its first editions are tagged "journal", with "press" as author). */
export const isPress = (a) => a.kind === "report" && (a.author === "press" || a.tags.includes("press") || a.tags.includes("front-page") || (a.tags.includes("weekly") && PRESS_DESKS.has(a.project)));
/** An edition about every project, by name; null for one project's own report, and for what isn't Press. */
export const editionOf = (a) => !isPress(a) ? null : a.tags.includes("front-page") ? "Front Page" : a.tags.includes("weekly") ? "Weekly" : null;

const dayKey = (y, m, d) => { const at = new Date(Date.UTC(y, m - 1, d)); return at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? at.toISOString().split("T")[0] : null; };
// The last day or ISO week a text names; a week is its Sunday, the last day it covers.
function dayIn(s) {
  let day = null;
  for (const m of String(s ?? "").matchAll(/(?:^|\D)(20\d{2})-(?:(\d{2})-(\d{2})|W(\d{2}))(?!\d)/g)) {
    const y = Number(m[1]), week = Number(m[4]);
    if (m[2]) day = dayKey(y, Number(m[2]), Number(m[3])) ?? day;
    else if (week >= 1 && week <= 53) day = new Date(Date.UTC(y, 0, 4 + week * 7 - (new Date(Date.UTC(y, 0, 4)).getUTCDay() || 7))).toISOString().split("T")[0];
  }
  return day;
}

/** The day a Press report is about, "2026-12-28": from its tags, file name, title, then folders, innermost first. Null when none says. */
export function coveredDay(a) {
  if (!isPress(a)) return null;
  const [file, ...folders] = (a.path ?? a.url ?? "").split("/").reverse();
  for (const s of [...a.tags, file, a.title, ...folders]) { const day = dayIn(s); if (day) return day; }
  return null;
}

/** The quiet line under a Press report: which edition or whose report it is, then its headline. */
export const pressSubtitle = (r, project) => [r.edition ?? project, r.artifact.summary].filter(Boolean).join(" \u00b7 ");

/**
 * Several projects' files (`[{ slug, raw }]`) as one sorted list, with the ones that could not be read named in `problems`.
 * With `home`, the other projects give only their Press editions about every project, each page once.
 */
export function mergeIndexes(files, home = null) {
  const artifacts = [], problems = [], pages = new Set();
  for (const { slug, raw } of home ? [...files].sort((a, b) => Number(b.slug === home) - Number(a.slug === home)) : files) {
    const r = parseArtifactIndex(raw, slug);
    for (const a of r.artifacts) {
      const page = a.url ?? a.path;
      if (home && slug !== home && (!editionOf(a) || pages.has(page))) continue;
      pages.add(page);
      artifacts.push(a);
    }
    if (r.problem && r.problem !== "missing") problems.push({ slug, problem: r.problem });
  }
  return { artifacts: sortArtifacts(artifacts), problems };
}

/** "\x1e<slug>\x1f<file>" blocks, as main.js's shell reads print them. */
export function splitFiles(out) {
  return String(out ?? "").split("\x1e").slice(1).flatMap((part) => {
    const cut = part.indexOf("\x1f"), slug = part.slice(0, cut);
    return cut > 0 && isSlug(slug) ? [{ slug, raw: part.slice(cut + 1) }] : [];
  });
}

// ---- which project ----

/** The projects on this Mac, from their project.json files: slug, name, folders and the space each works in. */
export function parseCatalog(files) {
  return files.map(({ slug, raw }) => {
    let d = null;
    try { d = parseJson(raw); } catch { /* the slug alone still names it */ }
    return {
      slug, name: text(d?.name) ?? slug, space: text(d?.herdr?.spaceName),
      folders: list(d?.folders).map((f) => (typeof f === "string" ? f : f?.path)).filter((p) => typeof p === "string" && p.startsWith("/")),
    };
  });
}

/**
 * The project a terminal works in: its `project` label, else the project whose space it is in, else the one whose folder holds
 * its folder (the deepest). The order herdr-inbox's Project page uses. Null: none, and the view shows every project.
 */
export function detectProject({ label = "", spaceName = "", cwd = "", projects = [], root = "" }) {
  if (isSlug(label)) return label;
  const named = spaceName ? projects.find((p) => p.space === spaceName || p.name === spaceName) : null;
  if (named) return named.slug;
  let best = null;
  for (const p of projects) {
    for (const dir of [...p.folders, `${root}/${p.slug}`]) {
      const d = dir.replace(/\/+$/, "");
      if (d && (cwd === d || cwd.startsWith(d + "/")) && (!best || d.length > best.len)) best = { slug: p.slug, len: d.length };
    }
  }
  return best?.slug ?? null;
}

// ---- rows ----

const MODE_KIND = { markdown: "markdown", json: "text", text: "text", image: "image", browser: "html", link: "url" };

// All of a row but its age and whether its file is there, kept as long as the record.
const rowMemo = new WeakMap();
function rowOf(a) {
  const path = a.source === "bundle" && !/\.html?$/i.test(a.path) ? `${a.path.replace(/\/+$/, "")}/index.html` : a.path;
  const base = { path, url: a.url, isUrl: Boolean(a.url), name: a.title };
  // "binary" says nothing about how to show it, so a PDF, a video or audio goes by its extension.
  const kind = a.url ? "url" : MODE_KIND[a.previewMode] ?? previewKind(base);
  return {
    ...base, id: `${a.project}|${a.id}`, fk: `artifact:${a.project}|${a.id}`, artifact: a, depth: 0, isHeader: false, isFolder: false,
    isImg: kind === "image", previewKind: kind, category: artifactCategory(base), typeLabel: fileTypeLabel(base),
    kindLabel: kindName(a.kind), at: Date.parse(a.updatedAt), inside: null, edition: editionOf(a), covered: coveredDay(a),
  };
}

/** An artifact as a row the preview, Plannotator and the keyboard already know how to use. A bundle opens its index.html. */
export function artifactRow(a, now, inside = null) {
  let row = rowMemo.get(a);
  if (!row) rowMemo.set(a, row = rowOf(a));
  return { ...row, gone: !a.exists, age: Number.isFinite(row.at) ? ageOf(now - row.at) : "", inside };
}

// An artifact's title and its whole record in lower case, kept as long as the record.
const metaMemo = new WeakMap();
function metaOf(a) {
  let m = metaMemo.get(a);
  if (!m) metaMemo.set(a, m = { title: a.title.toLowerCase(),
    all: [a.title, a.summary, a.tags.join(" "), a.kind, a.path, a.relPath, a.url, a.cardId, a.taskId].filter(Boolean).join("\n").toLowerCase() });
  return m;
}

/** Press rows: pinned, then the newest day covered, then the day's Front Page and Weekly before the projects' own. Else as they were. */
const EDITIONS = ["Front Page", "Weekly", null];
const editionDay = (r) => r.covered ?? r.artifact.updatedAt.split("T")[0];
const byEdition = (a, b) => {
  const x = editionDay(a), y = editionDay(b);
  return Number(b.artifact.pinned) - Number(a.artifact.pinned) || (x < y ? 1 : x > y ? -1 : 0) || EDITIONS.indexOf(a.edition) - EDITIONS.indexOf(b.edition);
};

const RANK = { title: 0, record: 1, inside: 2 }, NO_DOCS = new Map();

/**
 * The rows for the filters in `ui`, in the order given (sortArtifacts). Every word of the search must be in the record (title,
 * summary, tags, kind, path, URL, card or task) or in the file (`docs`: artifact-search.js, by path). A search puts titles first,
 * then the rest of the record, then files, each in the order given; a row found by its file has the words found only there in
 * `inside`. Each count is what its pill would show with the other filters kept. `total` is what the audience holds before the
 * other filters, and `hidden` how many internal artifacts pass them but not the audience.
 * With `home`, artifacts of other projects are Press editions (`mergeIndexes`) and show only under Press, which lists the newest
 * day covered first.
 */
export function buildProjectRows(artifacts, { audience = "user", q = "", kind = "all", tag = null, pinned = false } = {}, now = Date.now(), docs = NO_DOCS, home = null) {
  const words = searchWords(q), forUser = (a) => audience === "all" || a.audience !== "internal";
  // Each match, with the words only its file holds.
  const found = [];
  for (const a of artifacts) {
    if (!words.length) { found.push({ a, rank: 0, inside: null }); continue; }
    const meta = metaOf(a), inside = words.filter((w) => !meta.all.includes(w));
    if (!inside.length) { found.push({ a, rank: words.every((w) => meta.title.includes(w)) ? RANK.title : RANK.record, inside: null }); continue; }
    const doc = insideOf(docs, a);
    if (doc && holdsAll(doc, inside)) found.push({ a, rank: RANK.inside, inside });
  }
  const press = kind === "press", active = press || KIND_IDS.has(kind) ? kind : "all";
  const mine = (a) => !home || a.project === home, here = (a) => press || mine(a);
  const inKind = (a) => here(a) && (active === "all" || (press ? isPress(a) : a.kind === active)), inTag = (a) => !tag || a.tags.includes(tag), inPin = (a) => !pinned || a.pinned;
  const counts = Object.fromEntries(KIND_FILTERS.map((k) => [k.id, 0])), tagCount = new Map(), ranks = [[], [], []];
  let hidden = 0;
  for (const { a, rank, inside } of found) {
    const passes = inKind(a) && inTag(a) && inPin(a);
    if (!forUser(a)) { if (passes) hidden++; continue; }
    if (inTag(a) && inPin(a)) {
      if (mine(a)) { counts.all++; counts[a.kind]++; }
      if (isPress(a)) counts.press++;
    }
    if (inKind(a) && inPin(a)) for (const x of a.tags) tagCount.set(x, (tagCount.get(x) ?? 0) + 1);
    if (passes) ranks[rank].push(artifactRow(a, now, inside));
  }
  const tags = [...tagCount].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
  if (press) for (const rows of ranks) rows.sort(byEdition);
  const total = artifacts.reduce((n, a) => n + Number(here(a) && forUser(a)), 0);
  return { rows: ranks.flat(), counts, tags, kind: active, total, hidden, filtered: Boolean(words.length || active !== "all" || tag || pinned) };
}

// ---- saving a session's mention, and the CLI ----

/** What two addresses of one page or file share, as nexus deduplicates them. */
export const targetKey = (project, { path, url }) => `${project}\n${url
  ? url.trim().replace(/^(https?:\/\/)([^/?#]*)/i, (_m, scheme, host) => scheme.toLowerCase() + host.toLowerCase()).replace(/^(https?:\/\/[^/?#]*)\/$/, "$1")
  : path}`;
/** The `targetKey`s already in the index. */
export const savedKeys = (artifacts) => new Set(artifacts.map((a) => targetKey(a.project, a)));

/** Whether a mention can become an artifact: a file on this Mac's disk, or a web page. */
export const canSaveRow = (r) => Boolean(r) && !r.isHeader && !r.isFolder && !r.gone && !r.artifact && (r.isUrl ? isWeb(r.url) : Boolean(r.path?.startsWith("/")));

/** A mention's title: the caption it was linked with, else its file name in words ("retry-plan.md" → "Retry Plan"). */
export function saveTitle(r) {
  const base = r.isUrl ? "" : baseName(r.path);
  let title = r.name && r.name !== base ? r.name : "";
  if (r.isUrl && (!title || r.url.includes(title))) title = linkCard(r.url).title || title || r.url;
  if (!title) title = base.replace(/(.)\.[A-Za-z][A-Za-z0-9]{0,8}$/, "$1").split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || base;
  // A leading dash would read as another flag.
  return title.replace(/\s+/g, " ").trim().replace(/^-+\s*/, "") || base || r.url;
}

export const addArgs = (slug, r) => ["artifact", "add", slug, r.isUrl ? r.url : r.path, "--title", saveTitle(r), "--json"];
export const pinArgs = (a) => ["artifact", a.pinned ? "unpin" : "pin", a.project, a.id, "--json"];
export const removeArgs = (a) => ["artifact", "rm", a.project, a.id, "--json"];

/** Why a nexus call failed, in one sentence. */
export function nexusError(res) {
  const out = `${res?.stderr ?? ""}\n${res?.stdout ?? ""}`.trim();
  if (/unknown (sub)?command "artifact"/i.test(out)) return "This nexus has no artifact command yet. Update nexus, then try again.";
  if (res?.code === -1 && /not found|no such file|ENOENT/i.test(out)) return "nexus isn't on Herdr's PATH.";
  let line = "";
  try { const d = JSON.parse(res?.stdout || res?.stderr); line = d?.error?.message ?? (typeof d?.error === "string" ? d.error : ""); } catch { /* plain text */ }
  line ||= out.split("\n").find((l) => /^Error\b/.test(l)) ?? out.split("\n")[0] ?? "";
  return line.replace(/^Error( \[[A-Z_]+\])?:\s*/, "").replace(/\s*Next:.*$/, "").trim() || `nexus exited with code ${res?.code ?? "?"}.`;
}
