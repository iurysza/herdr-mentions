// The Calendar's pure logic (artifact-calendar.js) in plain Node: `node mod/mentions/check-calendar.cjs`.
// Days are local, so the checks run in one zone; the last one runs them all again on the far side of the date line.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
process.env.TZ ||= "Europe/Berlin";

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^import [^;]*;\r?\n/gm, "").replace(/^export (function|const) /gm, "$1 ");
const inScope = (files, names) => `(() => { ${files.map(strip).join("\n")}\nreturn { ${names} }; })()`;
const m = new Function(`const model = ${inScope(["model.js"], "ageOf, artifactCategory, baseName, clock, fileTypeLabel, linkCard, parseJson, previewKind, safeRange, safeSlice, stepKey")};
const { ageOf, artifactCategory, baseName, clock, fileTypeLabel, linkCard, parseJson, previewKind, safeSlice, safeRange } = model;
return { ...model, ...${inScope(["artifact-search.js", "artifact-index.js"], "parseArtifactIndex, buildProjectRows, PROJECT_LAYOUTS, nextLayout")},
  ...${inScope(["artifact-calendar.js"], "isoWeek, weekDays, monthWeeks, shiftMonth, addDays, stampMs, dayOf, activityLevel, togglePick, freshCalendar, displayTitle, titlePrefix, sourceCrumbs, runFolder, kindIcon, bundleItems, kindSummary, restates, rowSubtitle, buildCalendar, periodTitle")} };`)();
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

const local = (day, hour = 12, min = 0) => { const [y, mo, d] = day.split("-").map(Number); return new Date(y, mo - 1, d, hour, min).toISOString(); };
const NOW = Date.parse(local("2026-12-29", 18));
let seq = 0;
const rec = (title, created, o = {}) => ({ id: `art_${(++seq).toString(16).padStart(8, "0")}`, title, kind: "report", source: "file", path: `/h/.projects/app/artifacts/${title.replace(/\W+/g, "-")}.md`, url: null,
  previewMode: "markdown", exists: true, tags: [], cardId: null, taskId: null, sessionId: null, createdAt: created, updatedAt: created, ...o });
const rowsOf = (...records) => m.buildProjectRows(m.parseArtifactIndex(JSON.stringify({ schemaVersion: 1, artifacts: records }), "app").artifacts, {}, NOW).rows;
const cal = (records, state = {}, opts = {}) => m.buildCalendar(rowsOf(...records), { ...m.freshCalendar(), ...state }, { now: NOW, ...opts });
const lines = (c) => c.entries.map((e) => `${"  ".repeat(e.depth)}${e.title}`);

check("ISO weeks: 53-week years, the days round New Year, and back from a week to its days", () => {
  for (const [day, week] of [["2026-12-29", "2026-W53"], ["2027-01-03", "2026-W53"], ["2027-01-04", "2027-W01"], ["2024-12-30", "2025-W01"], ["2021-01-03", "2020-W53"], ["2023-01-01", "2022-W52"], ["2026-01-01", "2026-W01"], ["2026-06-15", "2026-W25"]]) {
    assert.equal(m.isoWeek(day), week, day);
    assert.ok(m.weekDays(week).includes(day), `${week} holds ${day}`);
  }
  assert.deepEqual([m.weekDays("2026-W53")[0], m.weekDays("2026-W53")[6]], ["2026-12-28", "2027-01-03"]);
  // Every day for ten years: seven to a week, in step, across both clock changes.
  for (let d = "2020-01-06", i = 0; i < 3660; i++, d = m.addDays(d, 1)) assert.equal(m.weekDays(m.isoWeek(d))[i % 7], d);
});

check("the month grid is whole weeks, Monday first, and months turn over the year", () => {
  const dec = m.monthWeeks("2026-12");
  assert.deepEqual(dec.map((w) => w.week), ["2026-W49", "2026-W50", "2026-W51", "2026-W52", "2026-W53"]);
  assert.deepEqual([dec[0].days[0], dec[4].days[6]], ["2026-11-30", "2027-01-03"]);
  assert.equal(m.monthWeeks("2027-02").length, 4, "a February that starts on a Monday");
  assert.equal(m.monthWeeks("2026-08").length, 6);
  assert.deepEqual([m.shiftMonth("2026-12", 1), m.shiftMonth("2026-01", -1), m.shiftMonth("2026-05", -17)], ["2027-01", "2025-12", "2024-12"]);
});

check("dots: 1 to 4 against the month's own busiest day, each artifact once a day", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => m.activityLevel(n, 8)), [0, 1, 1, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual([m.activityLevel(1, 100), m.activityLevel(1, 1), m.activityLevel(0, 0)], [1, 4, 0]);
  const many = (day, n) => Array.from({ length: n }, (_, i) => rec(`${day} ${i}`, local(day)));
  const c = cal([...many("2026-12-10", 8), ...many("2026-12-11", 2), ...many("2026-11-30", 1), rec("both", local("2026-12-12", 9), { updatedAt: local("2026-12-12", 17) })]);
  const at = Object.fromEntries(c.weeks.flatMap((w) => w.days).map((d) => [d.day, d]));
  assert.deepEqual([at["2026-12-10"].level, at["2026-12-11"].level, at["2026-12-09"].level], [4, 1, 0]);
  assert.deepEqual([at["2026-11-30"].level, at["2026-11-30"].inMonth], [4, false], "a day of the month before is scaled by that month");
  assert.equal(at["2026-12-12"].count, 1, "created and modified on one day counts once");
  assert.ok(at["2026-12-29"].today);
});

const spread = () => [rec("Mon", local("2026-12-21")), rec("Sun", local("2026-12-27", 23, 59)), rec("Next Mon", local("2026-12-28", 0, 1)), rec("Early", local("2026-12-02")), rec("New year", local("2027-01-01"))];
const names = (c) => c.entries.filter((e) => e.row).map((e) => e.title);

check("a day, a week and the month filter by local date; pressing the picked one again shows the month", () => {
  const items = spread();
  assert.deepEqual(names(cal(items)), ["Next Mon", "Sun", "Mon", "Early"]);
  assert.deepEqual(names(cal(items, { pick: "2026-12-27" })), ["Sun"]);
  assert.deepEqual(names(cal(items, { pick: "2026-W52" })), ["Sun", "Mon"]);
  assert.deepEqual(names(cal(items, { pick: "2026-W53" })), ["New year", "Next Mon"], "a week runs past the month's end");
  assert.deepEqual(names(cal(items, { month: "2027-01" })), ["New year"]);
  const s = m.freshCalendar(), day = m.togglePick(s, "2026-12-27", "2026-12"), week = m.togglePick(day, "2026-W52", "2026-12");
  assert.deepEqual([day.pick, week.pick, m.togglePick(week, "2026-W52", "2026-12").pick, m.togglePick(day, "2026-12-27", "2026-12").pick], ["2026-12-27", "2026-W52", null, null]);
  assert.equal(m.togglePick(s, "2027-01-01", "2026-12").month, "2027-01", "a day of the next month turns to it");
  assert.deepEqual([null, "2026-12-29", "2026-W53"].map((pick) => m.periodTitle({ month: "2026-12", pick })), ["December 2026", "Tuesday, December 29", "Week 53, Dec 28 to Jan 3"]);
});

check("only valid index dates count; the rest are told, never guessed", () => {
  for (const bad of [null, "", "soon", "2026-13-01", "2026-02-30T10:00:00Z", "0001-01-01T00:00:00Z", 5]) assert.equal(m.stampMs(bad), null, String(bad));
  assert.equal(m.dayOf(m.stampMs("2026-12-29")), "2026-12-29", "a bare date is that day here");
  const c = cal([rec("Dated", local("2026-12-29")), rec("None", ""), rec("Bad", "yesterday"), rec("Half", "", { updatedAt: local("2026-12-28") })]);
  assert.equal(c.undated, 2);
  assert.deepEqual(lines(c), ["Created", "  Dated", "Modified", "  Half"]);
});

check("Created and Modified fold, and an empty one is left out", () => {
  const items = [rec("Same", local("2026-12-28")), rec("Later", local("2026-12-01"), { updatedAt: local("2026-12-29") })];
  assert.deepEqual(lines(cal(items)), ["Created", "  Same", "  Later", "Modified", "  Later"]);
  assert.deepEqual(lines(cal(items, { pick: "2026-12-28" })), ["Created", "  Same"]);
  assert.deepEqual(lines(cal(items, { pick: "2026-12-29" })), ["Modified", "  Later"]);
  assert.deepEqual(cal(items, { pick: "2026-12-05" }).entries, []);
  assert.deepEqual(lines(cal(items, { open: { "section:created": false } })), ["Created", "Modified", "  Later"]);
  assert.deepEqual(names(cal([rec("Saved twice", "2026-12-29T11:11:34Z", { updatedAt: "2026-12-29T11:11:35Z" })])), ["Saved twice"], "nexus's second write is not an edit");
});

check("titles lose a leading date and UUIDs, and keep the dates they are about", () => {
  const id = "4f9d2c1a-7b3e-4c55-9a10-2d6e8f0b1c22";
  for (const [raw, want] of [
    ["2026-12-28-crash-triage", "Crash triage"], ["2026-12-28 Crash triage", "Crash triage"], ["2026-12-28: Crash triage", "Crash triage"], ["20261228_standup_notes.md", "Standup notes"],
    [`Release readiness ${id}`, "Release readiness"], [`Release readiness (${id})`, "Release readiness"], [`${id}-handoff.md`, "Handoff"], ["2026-12-28--sync--evt-4f9d2c1a", "Sync"],
    ["Plan for 2026-12-28", "Plan for 2026-12-28"], ["2026-12-28", "2026-12-28"], [id, id], ["2026 roadmap", "2026 roadmap"], ["Cold start audit", "Cold start audit"], ["retry-plan.md", "retry-plan.md"],
  ]) assert.equal(m.displayTitle(raw), want, raw);
  const [row] = rowsOf(rec("2026-12-28-crash-triage", local("2026-12-28"), { path: "/x/2026-12-28-crash-triage.md" }));
  assert.deepEqual([row.name, row.path], ["2026-12-28-crash-triage", "/x/2026-12-28-crash-triage.md"], "only the shown title changes");
});

check("bundles: card, then run, then title; the kind that concludes leads; newest first", () => {
  const card = { cardId: "crd_A" }, task = { taskId: "tsk_1" }, session = { sessionId: "s1" };
  const items = [
    rec("Flow", local("2026-12-20", 15), { ...card, kind: "media" }), rec("Contract", local("2026-12-20", 14), { ...card, kind: "spec" }), rec("Findings", local("2026-12-20", 9), card),
    rec("Run a", local("2026-12-21", 9), task), rec("Run b", local("2026-12-21", 10), task), rec("Chat a", local("2026-12-19", 9), session), rec("Chat b", local("2026-12-19", 10), session),
    rec("Scout 01 Cold", local("2026-12-22", 9), { taskId: "t8" }), rec("Scout 02 Warm", local("2026-12-22", 10), { taskId: "t9" }), rec("Alone", local("2026-12-23")), rec("Lone card", local("2026-12-01"), { cardId: "crd_B" })];
  const c = cal(items);
  assert.deepEqual(lines(c), ["Created", "  Alone", "  Scout", "  Run b", "  Findings", "  Chat b", "  Lone card"]);
  const b = c.entries.find((e) => e.title === "Findings");
  assert.deepEqual([b.type, b.count, b.isClosed, b.sub], ["bundle", 3, true, "1 report, 1 spec, 1 media file"]);
  assert.deepEqual(names(cal(items, { open: { [b.gid]: true } })).filter((n) => ["Findings", "Contract", "Flow"].includes(n)), ["Findings", "Contract", "Flow"]);
  assert.equal(names(cal(items, {}, { unfold: true })).length, items.length, "a search opens every bundle");
  for (const [title, want] of [["Calendar view: decision log", "Calendar view"], ["Agent bench — run", "Agent bench"], ["Panelist 3 Opus", "Panelist"], ["Nexus Dev Guide", null], ["2026 roadmap", null]]) assert.equal(m.titlePrefix(title), want, title);
});

check("without a card or a run ID, the folder a run wrote to bundles its files; a shared shelf does not", () => {
  const at = (rel, title, o) => rec(title, local("2026-12-26"), { path: `/h/.projects/app/artifacts/${rel}`, ...o });
  const dir = (rel) => m.runFolder({ project: "app", path: `/h/.projects/app/artifacts/${rel}` });
  assert.deepEqual(["tabs-audit/shots/a.png", "tabs-audit/a.md", "reports/tabs/a.png", "reports/a.md", "a.md"].map(dir), ["tabs-audit", "tabs-audit", "reports/tabs", null, null]);
  assert.equal(m.runFolder({ project: "app", path: "/h/dev/app/a.md" }), null);
  const c = cal([at("2026-12-26-tabs-audit/shots/a.png", "Wide", { kind: "media" }), at("2026-12-26-tabs-audit/b.md", "Findings"), at("reports/x.md", "One"), at("reports/y.md", "Two")]);
  assert.deepEqual(lines(c).sort(), ["  One", "  Tabs audit", "  Two", "Created"].sort());
  assert.equal(c.entries.find((e) => e.type === "bundle").sub, "1 report, 1 media file");
  assert.ok(!m.buildCalendar(rowsOf(at("a/x.md", "One"), { ...at("b/x.md", "Two") }), m.freshCalendar(), { now: NOW }).entries.some((e) => e.type === "bundle"));
});

check("a Press report stands on the day it covers, not the day it was written; without a day it stays where it was", () => {
  const press = (title, name, o) => rec(title, local("2026-12-24", 6, 45), { path: `/h/.projects/app/journal/${name}.html`, tags: ["press"], taskId: "tsk_1", updatedAt: local("2026-12-25"), ...o });
  const items = [press("Daily", "2026-12-23"), press("Front", "2026-12-23", { tags: ["press", "front-page"] }), press("Week", "2026-W52"), press("Essay", "essay"), rec("Note", local("2026-12-24"))];
  const days = Object.fromEntries(cal(items).weeks.flatMap((w) => w.days).map((d) => [d.day, d.count]));
  assert.deepEqual(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-27"].map((d) => days[d]), [2, 2, 1, 1]);
  const wed = cal(items, { pick: "2026-12-23" }, { pressLine: (r) => r.edition ?? "App" });
  assert.deepEqual(lines(wed), ["Press", "  Daily", "  Front"], "each on its own line, never bundled");
  assert.deepEqual(wed.entries.slice(1).map((e) => [e.sub, e.when]), [["App", "Dec 23"], ["Front Page", "Dec 23"]], "a day, not a made-up time");
  assert.deepEqual(names(cal(items, { pick: "2026-12-24" })).sort(), ["Essay", "Note"]);
});

check("rows say where they come from and what they are", () => {
  const src = (o) => m.sourceCrumbs({ project: "app", url: null, path: "", ...o });
  assert.deepEqual(src({ path: "/h/.projects/app/artifacts/browser-10x/decision-room/a.md" }), ["Browser 10x", "Decision room"]);
  assert.deepEqual(src({ path: "/h/.projects/app/artifacts/a.md" }), []);
  assert.deepEqual(src({ path: "/h/dev/my-repo/a.md" }), ["My repo"]);
  assert.deepEqual(src({ url: "https://www.example.com/docs?q=1" }), ["example.com"]);
  const icon = (o) => m.kindIcon(rowsOf(rec("x", "", o))[0]);
  assert.deepEqual([icon({}), icon({ kind: "spec" }), icon({ kind: "media", path: "/a.mp4", previewMode: "binary" }), icon({ kind: "link", path: null, url: "https://a.b" })], ["file-text", "square-pen", "film", "link"]);
});

check("a subtitle names the project only among several, and never a card ID or a folder the title already says", () => {
  const sub = (title, rel, o, opts) => m.rowSubtitle(rowsOf(rec(title, "", { path: rel && `/h/.projects/app/artifacts/${rel}`, cardId: "crd_01MB3Q80BYF6P5BNNN2ZJSJD65", ...o }))[0], opts);
  const okf = ["OKF / iwe Isolated Benchmark on Nexus (Astra 6.3)", "okf-iwe-benchmark/report.html"];
  assert.equal(sub(...okf, { tags: ["architecture", "nexus"] }), "Report \u00b7 #architecture #nexus");
  assert.equal(sub(...okf, { tags: ["nexus"] }, { project: "App" }), "Report \u00b7 App \u00b7 #nexus");
  assert.equal(sub(...okf), "Report");
  assert.equal(sub("Backup Strategy for ~/.projects & Project KBs", "projects-backup-design/a.html"), "Report");
  assert.equal(sub("Findings", "reports/a.md"), "Report", "a shelf says nothing");
  assert.equal(sub("Studio", "studios/sidebar-project-hierarchy/v1/studio.html", { kind: "studio" }), "Studio \u00b7 Sidebar project hierarchy \u203a V1");
  assert.equal(sub("Findings", "tabs-audit/a.md", {}, { under: "Tabs audit" }), "Report", "its bundle says it");
  assert.equal(sub("Offline guide", null, { kind: "link", url: "https://www.example.com/a", tags: ["sync"] }), "Link \u00b7 example.com \u00b7 #sync");
  assert.equal(sub("https://example.com/a", null, { kind: "link", url: "https://example.com/a" }), "Link");
  assert.deepEqual([m.restates("Okf iwe bench", okf[0]), m.restates("Sync audit", "Sync queue"), m.restates("Tabs audit", "Findings")], [true, false, false]);
});

check("Calendar lines and bundle heads name the project only when every project shows", () => {
  const items = [rec("Solo", local("2026-12-28")), rec("Flow", local("2026-12-20"), { cardId: "crd_01ABCDEFGHIJ" }), rec("Plan", local("2026-12-20"), { cardId: "crd_01ABCDEFGHIJ" })];
  const lines = (opts) => cal(items, {}, { unfold: true, ...opts }).entries.filter((e) => e.type !== "section").map((e) => [e.type, e.sub, e.cardId ?? null]);
  assert.deepEqual(lines({}), [["item", "Report", null], ["bundle", "2 reports", "crd_01ABCDEFGHIJ"], ["item", "Report", null], ["item", "Report", null]]);
  assert.deepEqual(lines({ projectName: () => "App" }).map(([, s]) => s), ["Report \u00b7 App", "2 reports \u00b7 App", "Report", "Report"]);
});

check("j, k, h and l walk and fold the Calendar's lines", () => {
  const c = cal([rec("Scout 1", local("2026-12-28")), rec("Scout 2", local("2026-12-28"))]), [head, bundle] = c.entries;
  assert.deepEqual(m.stepKey("j", c.entries, head.id, c.opened), { sel: bundle.id });
  assert.deepEqual(m.stepKey("l", c.entries, bundle.id, c.opened), { toggle: bundle.gid });
  assert.deepEqual(m.stepKey("h", c.entries, head.id, c.opened), { toggle: head.gid });
});

check("Cards, List, Calendar, in that order and round again", () => {
  assert.deepEqual(m.PROJECT_LAYOUTS.map((l) => l.key), ["cards", "list", "calendar"]);
  assert.deepEqual(["cards", "list", "calendar"].map((k) => m.nextLayout(k).key), ["list", "calendar", "cards"]);
});

if (!process.env.CALENDAR_CHILD) for (const TZ of ["Pacific/Auckland", "America/Los_Angeles"]) check(`the same in ${TZ}`, () => {
  const r = require("node:child_process").spawnSync(process.execPath, [__filename], { env: { ...process.env, TZ, CALENDAR_CHILD: "1" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
console.log(`\n${passed} calendar checks passed`);
