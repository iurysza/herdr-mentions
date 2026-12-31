// The Project scope's Calendar, the logic with no Herdr in it: which day an artifact was created and modified, the month grid
// with its ISO weeks and activity dots, and the period's artifacts as sections, bundles and rows. Modelled on Iury's Obsidian
// notes-calendar 1.5.0. Dates come from the index's createdAt and updatedAt only, never from a file's own times. A Press report
// is the exception: it stands on the day it covers (`covered`, from artifact-index.js), not the morning after, when it was written.
//
// Days, weeks and months are named "2026-12-29", "2026-W53" and "2026-12". A day is the local one; stepping from day to day is
// done in UTC, where every day has 24 hours.
import { clock, safeSlice } from "./model.js";

const DAY_MS = 86400000;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const ACTIVITY_LEVELS = 4;
/** nexus may write a record twice as it registers it, a second apart: an update this soon is still the creation. */
const SAME_SAVE_MS = 60000;
/** Which kind leads a bundle, as notes-calendar's role priority: what concludes the work, then what supports it. */
const KIND_ORDER = ["report", "spec", "studio", "diff", "media", "link", "other"];
const KIND_WORDS = { report: ["report", "reports"], spec: ["spec", "specs"], studio: ["studio", "studios"], diff: ["diff", "diffs"], media: ["media file", "media files"], link: ["link", "links"], other: ["other", "other"] };
const kindRank = (kind) => { const i = KIND_ORDER.indexOf(kind); return i < 0 ? KIND_ORDER.length : i; };

/** `month` null: this month. `pick` a day or a week, null for the whole month. `open` the folds that differ from their default. */
export const freshCalendar = () => ({ month: null, pick: null, open: {}, sel: null });

// ---- days, weeks and months ----

const two = (n) => String(n).padStart(2, "0");
const utc = (day) => { const [y, m, d] = day.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const keyOf = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`; };
export const addDays = (day, n) => keyOf(utc(day) + n * DAY_MS);
export const monthOf = (day) => day.split("-", 2).join("-");
export const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** 0 for Monday to 6 for Sunday. */
const weekday = (day) => (new Date(utc(day)).getUTCDay() + 6) % 7;

/** An index timestamp in ms, or null. A bare date is that day here, not at Greenwich; Go's zero time is no date. */
export function stampMs(value) {
  const m = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})(T.+)?$/.exec(value.trim()) : null;
  if (!m || Number(m[1]) < 1971 || keyOf(utc(`${m[1]}-${m[2]}-${m[3]}`)) !== `${m[1]}-${m[2]}-${m[3]}`) return null;
  const ms = m[4] ? Date.parse(value.trim()) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** A day's ISO 8601 week, "2026-W53": the week belongs to the year its Thursday is in. */
export function isoWeek(day) {
  const thursday = addDays(day, 3 - weekday(day)), year = Number(thursday.split("-")[0]);
  return `${year}-W${two(Math.floor((utc(thursday) - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1)}`;
}

/** An ISO week's seven days, Monday first. */
export function weekDays(week) {
  const [year, n] = week.split("-W"), jan4 = `${year}-01-04`;
  const monday = addDays(jan4, (Number(n) - 1) * 7 - weekday(jan4));
  return WEEKDAYS.map((_, i) => addDays(monday, i));
}

export function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number), at = y * 12 + (m - 1) + by;
  return `${Math.floor(at / 12)}-${two((at % 12) + 1)}`;
}

/** The whole weeks a month touches: `[{ week, days }]`. */
export function monthWeeks(month) {
  const weeks = [], after = `${shiftMonth(month, 1)}-01`;
  for (let day = addDays(`${month}-01`, -weekday(`${month}-01`)); day < after; day = addDays(day, 7)) weeks.push({ week: isoWeek(day), days: weekDays(isoWeek(day)) });
  return weeks;
}

const isWeek = (pick) => pick.includes("-W");
/** Whether a day is in what is shown: the picked day, the picked week, or the month. */
const inPeriod = ({ month, pick }) => {
  if (!pick) return (day) => monthOf(day) === month;
  if (!isWeek(pick)) return (day) => day === pick;
  const days = new Set(weekDays(pick));
  return (day) => days.has(day);
};

export const monthTitle = (month) => { const [y, m] = month.split("-"); return `${MONTH_NAMES[Number(m) - 1]} ${y}`; };
const monthName = (day) => MONTH_NAMES[Number(day.split("-")[1]) - 1];
const shortDay = (day) => `${safeSlice(monthName(day), 3)} ${Number(day.split("-")[2])}`;
export const dayTitle = (day) => `${DAY_NAMES[weekday(day)]}, ${monthName(day)} ${Number(day.split("-")[2])}`;
export function periodTitle({ month, pick }) {
  if (!pick) return monthTitle(month);
  if (!isWeek(pick)) return dayTitle(pick);
  const days = weekDays(pick);
  return `Week ${Number(pick.split("-W")[1])}, ${shortDay(days[0])} to ${shortDay(days[6])}`;
}

/** The state after a day or week is pressed: picked, or the whole month again when it already was. A day outside the month turns to its own. */
export function togglePick(cal, pick, month) {
  if (cal.pick === pick) return { ...cal, pick: null };
  return { ...cal, pick, month: isWeek(pick) ? month : monthOf(pick) };
}

/** 0 to 4 dots: a day's count against its month's busiest day. Any activity is at least one. */
export const activityLevel = (count, peak) => count > 0 && peak > 0 ? Math.min(ACTIVITY_LEVELS, Math.max(1, Math.ceil(count / peak * ACTIVITY_LEVELS))) : 0;

// ---- titles, breadcrumbs and icons ----

const UUID = /(?:[-_\s]*[([{]\s*|[-_\s]+|^)[0-9a-f]{8}([-_ ])[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{12}(?:\s*[)\]}])?(?![0-9a-z])/gi;
const DATE_PREFIX = /^(?:19|20)\d{2}([-_ .]?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])(?:T\d{2}[-:]?\d{2}(?:[-:]?\d{2})?Z?)?(?:\s*[-_:—–]+\s*|\s+)(?=\S)/;

/** A title without its leading date and UUIDs; the file keeps its name. A date inside or alone stays: it is what the title says. */
export function displayTitle(title) {
  const whole = String(title ?? "").trim();
  let s = whole.replace(/--(?:evt|evd)-[0-9a-f-]+(?=\.|$)/i, "").replace(UUID, "").replace(DATE_PREFIX, "").replace(/^[-_\s:—–]+|[-_\s:—–]+$/g, "");
  if (!s || /^\.\w+$/.test(s)) return whole;
  // What is left of a file name reads as words.
  if (s !== whole && !/\s/.test(s) && /^[\w.-]+$/.test(s)) {
    s = s.replace(/(.)\.[a-z][a-z0-9]{0,8}$/i, "$1").replace(/--+/g, " — ").replace(/[-_]+/g, " ");
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  return s;
}

/** What a series of titles shares: the words before a colon or a dash, or before a number ("Scout 01 …"). Null when there are none. */
export function titlePrefix(title) {
  const m = /^(\S.{1,58}?)(?::\s|\s+[—–|-]\s)/.exec(title) ?? /^([^\d]{2,58}?)\s+#?\d+(?=\s|$)/.exec(title);
  return m ? m[1].trim() : null;
}

const words = (segment) => { const s = segment.replace(/[-_]+/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

const folderName = (d) => words(d.replace(UUID, "").replace(DATE_PREFIX, ""));

/** Folders that hold many runs' files: sharing one says nothing, a folder inside it does. */
const SHELVES = new Set(["reports", "handoffs", "studios", "specs", "explainers", "crew", "links", "media", "assets", "scratch", "plans"]);

/** The folders an artifact is in, inside its project's artifacts; null when it is elsewhere. */
function foldersOf(a) {
  const root = `/.projects/${a.project}/artifacts/`, i = a.path ? a.path.indexOf(root) : -1;
  return i < 0 ? null : a.path.slice(i + root.length).split("/").slice(0, -1).filter(Boolean);
}

/** The folder one run wrote to: "sync-audit" for sync-audit/shots/a.png, "reports/tabs" for reports/tabs/a.png. Null when it is on a shelf or loose. */
export function runFolder(a) {
  const dirs = foldersOf(a) ?? [], n = SHELVES.has(dirs[0]) ? 2 : 1;
  return dirs.length >= n ? dirs.filter((_, i) => i < n).join("/") : null;
}

/** Where an artifact comes from: a link's site, its folders inside the project's artifacts, or the folder a file outside is in. */
export function sourceCrumbs(a) {
  if (a.url) return [a.url.replace(/^https?:\/\/(?:www\.)?/i, "").split(/[/?#]/)[0]];
  return (foldersOf(a) ?? a.path.split("/").slice(-2, -1)).map(folderName).filter(Boolean);
}

const FILLER = new Set(["a", "an", "and", "for", "in", "into", "of", "on", "the", "to", "with"]);
const stems = (s) => (String(s ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w)).map((w) => w.replace(/(..)s$/, "$1"));
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Whether most of a folder's words are already in a title: "Okf iwe bench" under "OKF / iwe Isolated Benchmark". */
export function restates(folder, title) {
  const has = stems(title), own = stems(folder);
  return own.filter((w) => has.some((h) => sameWord(w, h))).length * 2 > own.length || !own.length;
}

/**
 * The quiet line under an artifact's title, in List and Calendar: "Report · #architecture #nexus". Its kind, its project (`project`,
 * given only when several show), a link's site, then its tags, or without tags the folders that say something new: not a shelf, nor
 * what the title or the bundle it is in (`under`) already says. Board card IDs are for the tooltip.
 */
export function rowSubtitle(r, { project = null, under = null } = {}) {
  const a = r.artifact, crumbs = sourceCrumbs(a), tags = a.tags.map((x) => `#${x}`).join(" ");
  const site = a.url && !r.name.toLowerCase().includes(crumbs[0].toLowerCase()) ? crumbs[0] : null;
  const folders = a.url || tags ? [] : crumbs.filter((c) => !SHELVES.has(c.toLowerCase()) && !restates(c, r.name) && !(under && restates(c, under)));
  return [r.kindLabel, project, site, tags || folders.join(" \u203a ")].filter(Boolean).join(" \u00b7 ");
}

/** The icon that says what an artifact is. */
export function kindIcon(r) {
  if (r.previewKind === "video") return "film";
  if (r.previewKind === "audio") return "volume-2";
  return { report: "file-text", spec: "square-pen", studio: "app-window", media: "image", diff: "code-xml", link: "link" }[r.artifact.kind] ?? "file";
}

// ---- bundles ----

/**
 * A section's items as groups: those of one board card, else of one run (task, session, then the folder it wrote to), else with a title prefix in common,
 * always within a project. An item alone at one step tries the next. Each group is led by its kind, then the newest; groups are
 * newest first.
 */
export function bundleItems(items) {
  const steps = [
    (x) => x.row.artifact.cardId && `card:${x.row.artifact.cardId}`,
    (x) => x.row.artifact.taskId && `task:${x.row.artifact.taskId}`,
    (x) => x.row.artifact.sessionId && `session:${x.row.artifact.sessionId}`,
    (x) => { const dir = runFolder(x.row.artifact); return dir && `folder:${dir}`; },
    (x) => { const p = titlePrefix(x.title); return p && `title:${p.toLowerCase()}`; },
  ];
  const groups = [];
  let rest = items;
  for (const step of steps) {
    const by = new Map(), alone = [];
    for (const x of rest) {
      const key = step(x);
      if (!key) { alone.push(x); continue; }
      const id = `${x.row.artifact.project}|${key}`;
      if (by.has(id)) by.get(id).push(x); else by.set(id, [x]);
    }
    for (const [key, xs] of by) if (xs.length > 1) groups.push({ key, items: xs }); else alone.push(...xs);
    rest = alone;
  }
  for (const x of rest) groups.push({ key: x.row.id, items: [x] });
  return groups.map(({ key, items: xs }) => {
    const sorted = [...xs].sort((a, b) => kindRank(a.row.artifact.kind) - kindRank(b.row.artifact.kind) || b.at - a.at || (a.row.id < b.row.id ? -1 : 1));
    const prefixes = new Set(sorted.map((x) => titlePrefix(x.title)?.toLowerCase() ?? ""));
    const shared = prefixes.size === 1 && !prefixes.has("") ? titlePrefix(sorted[0].title) : null;
    const folder = key.includes("|folder:") ? folderName(runFolder(sorted[0].row.artifact).split("/").pop()) : null;
    return { key, items: sorted, at: Math.max(...xs.map((x) => x.at)), title: folder || shared || sorted[0].title };
  }).sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1));
}

/** "2 reports, 1 spec", in the order the bundle lists them. */
export function kindSummary(items) {
  const n = new Map();
  for (const x of items) n.set(x.row.artifact.kind, (n.get(x.row.artifact.kind) ?? 0) + 1);
  return [...n].sort((a, b) => kindRank(a[0]) - kindRank(b[0])).map(([kind, c]) => `${c} ${KIND_WORDS[kind][c === 1 ? 0 : 1]}`).join(", ");
}

// ---- the view ----

const SECTIONS = [["press", "Press"], ["created", "Created"], ["modified", "Modified"]];

/**
 * The Calendar for the artifact rows the filters leave (`buildProjectRows`).
 * `weeks` is the grid. `entries` is the list under it, flat and in screen order, as stepKey walks it: a section, a bundle, or an
 * item that carries its artifact row. An empty section is left out. `opened` says which folds are open, `undated` counts the rows
 * with no valid date, `latest` is the last day with any activity. `projectName` names each line's project; leave it out when only
 * one project shows. `pressLine` words the line under a Press report, when only those show.
 */
export function buildCalendar(rows, cal, { now = Date.now(), projectName = null, unfold = false, pressLine = null } = {}) {
  const today = dayOf(now), month = cal.month ?? monthOf(today), shown = inPeriod({ month, pick: cal.pick });
  const perDay = new Map(), peaks = new Map(), found = { press: [], created: [], modified: [] }, inView = new Set();
  let undated = 0;
  for (const row of rows) {
    const created = stampMs(row.artifact.createdAt), updated = stampMs(row.artifact.updatedAt);
    const press = stampMs(row.covered);
    const at = press !== null ? { press, created: null, modified: null }
      : { press, created, modified: updated !== null && (created === null || Math.abs(updated - created) >= SAME_SAVE_MS) ? updated : null };
    if (at.press === null && at.created === null && at.modified === null) { undated++; continue; }
    const title = displayTitle(row.name), days = new Set();
    for (const [section] of SECTIONS) {
      if (at[section] === null) continue;
      const day = dayOf(at[section]);
      days.add(day);
      if (shown(day)) { found[section].push({ row, title, at: at[section], day }); inView.add(row.id); }
    }
    // Created and modified on one day is one piece of that day's work.
    for (const day of days) perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  let latest = null;
  for (const [day, n] of perDay) {
    peaks.set(monthOf(day), Math.max(peaks.get(monthOf(day)) ?? 0, n));
    if (!latest || day > latest) latest = day;
  }
  const picked = cal.pick && isWeek(cal.pick) ? cal.pick : null;
  const weeks = monthWeeks(month).map(({ week, days }) => ({
    week, n: Number(week.split("-W")[1]), on: week === picked,
    days: days.map((day) => {
      const count = perDay.get(day) ?? 0, peak = peaks.get(monthOf(day)) ?? 0;
      return { day, n: Number(day.split("-")[2]), count, peak, level: activityLevel(count, peak), inMonth: monthOf(day) === month, today: day === today, on: day === cal.pick, inWeek: week === picked };
    }),
  }));

  const single = Boolean(cal.pick) && !picked, when = (x) => single && x.row.covered === null ? clock(x.at) : shortDay(x.day);
  const entries = [], opened = {};
  for (const [section, name] of SECTIONS) {
    const items = found[section];
    if (!items.length) continue;
    const id = `section:${section}`;
    opened[id] = cal.open[id] ?? true;
    entries.push({ id, gid: id, type: "section", isHeader: true, depth: 0, parentId: null, isClosed: !opened[id], title: name, count: items.length });
    if (!opened[id]) continue;
    // Each edition is a page of its own, whoever wrote it, and the rows come with the day's Front Page first.
    const groups = section === "press" ? items.sort((a, b) => b.at - a.at).map((x) => ({ items: [x] })) : bundleItems(items);
    for (const g of groups) {
      const lead = g.items[0], a = lead.row.artifact, project = projectName?.(a.project) ?? null;
      const item = (x, parentId, depth, from) => ({ id: `${section}:${x.row.id}`, type: "item", isHeader: false, depth, parentId, row: x.row, title: x.title, sub: pressLine ? pressLine(x.row) : rowSubtitle(x.row, from), when: when(x), icon: kindIcon(x.row) });
      if (g.items.length === 1) { entries.push(item(lead, id, 1, { project })); continue; }
      const gid = `${section}:bundle:${g.key}`;
      opened[gid] = cal.open[gid] ?? unfold;
      entries.push({ id: gid, gid, type: "bundle", isHeader: true, depth: 1, parentId: id, isClosed: !opened[gid], title: g.title, count: g.items.length, cardId: g.items.every((x) => x.row.artifact.cardId === a.cardId) ? a.cardId : null, internal: g.items.every((x) => x.row.artifact.audience === "internal"),
        sub: [kindSummary(g.items), project].filter(Boolean).join(" \u00b7 "), when: when(g.items.reduce((b, x) => x.at > b.at ? x : b)) });
      // The bundle's own line names the project once for all of them.
      if (opened[gid]) for (const x of g.items) entries.push(item(x, gid, 2, { under: g.title }));
    }
  }
  return { month, pick: cal.pick, title: periodTitle({ month, pick: cal.pick }), weeks, entries, opened, undated, latest, inView, count: inView.size };
}
