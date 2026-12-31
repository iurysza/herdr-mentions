// The Project scope's pure logic (artifact-index.js) in plain Node: `node mod/mentions/check-artifacts.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^import [^;]*;\r?\n/gm, "").replace(/^export (function|const) /gm, "$1 ");
const m = new Function(`${strip("model.js")}\n${strip("artifact-search.js")}\n${strip("artifact-index.js")}
return { parseArtifactIndex, sortArtifacts, mergeIndexes, splitFiles, parseCatalog, detectProject, buildProjectRows, artifactRow, canSaveRow, saveTitle, targetKey, savedKeys, addArgs, pinArgs, removeArgs, nexusError, ARTIFACT_KINDS, KIND_FILTERS, isPress, editionOf, coveredDay, pressSubtitle, PROJECT_LAYOUTS, freshProjectUI, textFace, markdownExcerpt, diffLines, fileTypeLabel, canAnnotateInPlannotator, READ_INSIDE, INSIDE_FILE_MAX, nextInside, splitInside, insideDoc, insideOf, insideSnippet };`)();
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

// The record in artifacts-index-v1.md, field for field.
const SPEC = {
  id: "art_a1b2c3d4", project: "proj", title: "Lead Agent Architecture Blueprint", kind: "report", source: "file",
  path: "/Users/u/.projects/proj/artifacts/lead-agent-architecture-blueprint.html", relPath: "lead-agent-architecture-blueprint.html", url: null,
  previewMode: "browser", exists: true, bytes: 95764, tags: ["architecture", "interactive"], summary: "Interactive blueprint for the home Mac Lead and Chief stack.",
  pinned: true, cardId: "crd_01MASXBCM6D2F0BVNA6Q2FM7M4", taskId: "lead-agent-arch-research", author: "t3n1", sessionId: "19fbb7e7",
  createdAt: "2026-12-26T20:12:00Z", updatedAt: "2026-12-26T20:12:00Z",
};
const rec = (n, o = {}) => ({ ...SPEC, id: `art_0000000${n}`, title: `Doc ${n}`, path: `/w/doc${n}.md`, previewMode: "markdown", tags: [], summary: null, pinned: false, cardId: null, ...o });
const file = (...artifacts) => JSON.stringify({ schemaVersion: 1, project: "proj", updatedAt: "2026-12-28T19:00:00Z", artifacts });
const parse = (...a) => m.parseArtifactIndex(file(...a), "proj");

check("a v1 index parses, with every kind and preview mode", () => {
  const { artifacts: [a], problem } = parse(SPEC);
  assert.equal(problem, null);
  assert.deepEqual([a.id, a.title, a.kind, a.pinned, a.exists, a.cardId, a.tags], [SPEC.id, SPEC.title, "report", true, true, SPEC.cardId, SPEC.tags]);
  for (const kind of ["report", "studio", "spec", "media", "diff", "link", "other"]) assert.equal(parse(rec(1, { kind })).artifacts[0].kind, kind);
  assert.equal(parse(rec(1, { kind: "hologram" })).artifacts[0].kind, "other");
  const modes = { markdown: "markdown", json: "text", text: "text", image: "image", browser: "html" };
  for (const [previewMode, kind] of Object.entries(modes)) assert.equal(m.artifactRow(parse(rec(1, { previewMode })).artifacts[0], 0).previewKind, kind);
  const binary = (p) => m.artifactRow(parse(rec(1, { path: p, previewMode: "binary" })).artifacts[0], 0).previewKind;
  assert.deepEqual([binary("/w/a.pdf"), binary("/w/a.mp4"), binary("/w/a.mp3")], ["pdf", "video", "audio"]);
  const link = m.artifactRow(parse(rec(1, { path: null, url: "https://example.com/a", source: "url", previewMode: "link" })).artifacts[0], 0);
  assert.deepEqual([link.isUrl, link.previewKind], [true, "url"]);
  assert.equal(m.artifactRow(parse(rec(1, { path: "/w/studio", source: "bundle", previewMode: "browser" })).artifacts[0], 0).path, "/w/studio/index.html");
});

check("card text: a patch reads as a diff without git's headers; Markdown keeps its marks, loses front matter and closes a cut fence", () => {
  assert.equal(m.PROJECT_LAYOUTS[0].key, "cards", "Cards is the default");
  const patch = "diff --git a/src/a.js b/src/a.js\nindex 1..2 100644\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+new\n--- not a file\ndiff --git a/b.js b/b.js\ndeleted file mode 100644\n--- a/b.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone";
  assert.deepEqual(m.diffLines(patch, 20), ["+++ src/a.js", "@@ -1 +1 @@", "-old", "+new", "--- not a file", "--- b.js", "@@ -1 +0,0 @@", "-gone"]);
  assert.deepEqual(m.textFace("/w/a.patch", patch).lang, "Diff");
  assert.equal(m.fileTypeLabel({ path: "/w/a.diff" }), "Diff");
  assert.equal(m.markdownExcerpt("---\ntitle: T\n---\n# Plan\n\n**Bold** ![x](y.png)\n"), "# Plan\n\n**Bold**");
  assert.equal(m.markdownExcerpt("---\ntitle: Only\ndescription: About it\n---\n"), "# Only\n\nAbout it");
  assert.equal(m.markdownExcerpt("# A\n```js\none\ntwo\nthree\n```\n", 14), "# A\n```js\none\n```");
  assert.doesNotThrow(() => encodeURIComponent(m.markdownExcerpt("x".repeat(9) + "\u{1F451}", 10)));
  assert.equal(m.markdownExcerpt(""), "");
});

check("a missing, empty, corrupt or newer index never throws", () => {
  for (const raw of [null, undefined, "", " \n"]) assert.deepEqual(m.parseArtifactIndex(raw, "p"), { artifacts: [], problem: "missing" });
  for (const raw of ["{", "[]", "null", "3", "{}", '{"schemaVersion":1,"artifacts":{}}']) assert.deepEqual(m.parseArtifactIndex(raw, "p"), { artifacts: [], problem: "corrupt" }, raw);
  assert.equal(m.parseArtifactIndex('{"schemaVersion":2,"artifacts":[]}', "p").problem, "version");
  assert.deepEqual(m.parseArtifactIndex('{"schemaVersion":1,"artifacts":null}', "p"), { artifacts: [], problem: null });
});

check("one bad record is dropped, the rest stay, and wrong field types fall back", () => {
  const bad = [null, 4, { ...rec(1), id: "art_XYZ" }, rec(1, { path: null, url: null }), rec(1, { path: "relative.md" }), rec(1, { path: null, url: "javascript:alert(1)" })];
  assert.deepEqual(parse(...bad, rec(2)).artifacts.map((a) => a.id), ["art_00000002"]);
  const a = parse(rec(3, { title: " ", tags: null, summary: 5, pinned: "yes", exists: undefined })).artifacts[0];
  assert.deepEqual([a.title, a.tags, a.summary, a.pinned, a.exists], ["doc3.md", [], null, false, true]);
  assert.equal(m.parseArtifactIndex(file(rec(1, { project: "--evil" })), "proj").artifacts[0].project, "proj", "the folder names the project, not the record");
});

check("sorted by pinned, then the newest update, then the id, across projects too", () => {
  const day = (d) => ({ updatedAt: `2026-12-${d}T00:00:00Z` });
  const { artifacts, problems } = m.mergeIndexes([
    { slug: "a", raw: file(rec(4, day("10")), rec(3, day("10")), rec(1, { ...day("01"), pinned: true })) },
    { slug: "b", raw: file(rec(5, day("20"))) }, { slug: "c", raw: "{" }, { slug: "d", raw: "" }]);
  assert.deepEqual(artifacts.map((a) => a.id.at(-1)), ["1", "5", "3", "4"]);
  assert.deepEqual(problems, [{ slug: "c", problem: "corrupt" }]);
});

check("kind, tag, pinned and search filters combine, and counts keep the other filters", () => {
  const items = m.sortArtifacts(parse(
    rec(1, { kind: "report", tags: ["perf", "ui"], summary: "Cold start" }), rec(2, { kind: "spec", tags: ["ui"], pinned: true, cardId: "crd_AUTH" }),
    rec(3, { kind: "spec", path: "/w/queue/retry.md" }), rec(4, { kind: "link", path: null, url: "https://Example.com/Guide" })).artifacts);
  const ids = (ui) => m.buildProjectRows(items, ui, 0).rows.map((r) => r.artifact.id.at(-1)).sort().join("");
  assert.equal(ids({}), "1234");
  assert.equal(ids({ kind: "spec" }), "23");
  assert.equal(ids({ kind: "nonsense" }), "1234");
  assert.equal(ids({ tag: "ui" }), "12");
  assert.equal(ids({ pinned: true }), "2");
  assert.equal(ids({ kind: "report", tag: "ui", q: "cold" }), "1");
  for (const [q, want] of [["doc 3", "3"], ["COLD", "1"], ["perf", "1"], ["queue/retry", "3"], ["crd_auth", "2"], ["guide", "4"], ["start cold", "1"], ["nothing", ""]]) assert.equal(ids({ q }), want, q);
  const v = m.buildProjectRows(items, { kind: "spec", tag: "ui" }, 0);
  assert.deepEqual([v.counts.all, v.counts.report, v.counts.spec, v.counts.link], [2, 1, 1, 0]);
  assert.deepEqual(m.buildProjectRows(items, {}, 0).tags, [{ name: "ui", n: 2 }, { name: "perf", n: 1 }]);
  assert.equal(m.buildProjectRows(items, { q: "nothing" }, 0).total, 4);
});

// ---- Press ----

const J = "/h/.projects";
const front = (n, day, o = {}) => rec(n, { title: `Front Page ${day}`, path: `${J}/_journal/front-page/${day}.html`, tags: ["press", "front-page"], ...o });
const daily = (n, slug, day, o = {}) => rec(n, { title: `Journal ${day}`, path: `${J}/${slug}/journal/${day}.html`, tags: ["press"], ...o });

check("Press is the reports the Press wrote, today's tags and its first editions' alike", () => {
  const one = (o, project = "app") => m.parseArtifactIndex(file(rec(1, o)), project).artifacts[0];
  for (const [o, press, edition] of [
    [{ tags: ["press"] }, true, null], [{ tags: ["press", "front-page"] }, true, "Front Page"], [{ tags: ["press", "weekly"] }, true, "Weekly"],
    [{ tags: ["journal"], author: "press" }, true, null], [{ tags: ["journal", "front-page"], author: "press" }, true, "Front Page"], [{ tags: ["journal", "weekly"], author: "press" }, true, "Weekly"],
    [{ tags: ["journal"], author: "t3n1" }, false, null], [{ tags: ["weekly"] }, false, null], [{ tags: ["press"], kind: "media" }, false, null], [{}, false, null],
  ]) assert.deepEqual([m.isPress(one(o)), m.editionOf(one(o))], [press, edition], JSON.stringify(o));
  for (const slug of ["_journal", "chief-bridge"]) assert.equal(m.editionOf(one({ tags: ["weekly"] }, slug)), "Weekly");
});

check("the day a report covers: tags, file name, title, then folders; a week is its Sunday; none is null", () => {
  const day = (o) => m.coveredDay(parse(rec(1, { title: "T", path: "/w/a.html", tags: ["press"], ...o })).artifacts[0]);
  for (const [o, want] of [
    [{ path: "/w/2026-12-28.html" }, "2026-12-28"], [{ path: "/w/2026-12-30/daily-2026-12-29.html" }, "2026-12-29"], [{ path: "/w/2026-12-30/index.html" }, "2026-12-30"],
    [{ title: "Report 2026-12-27" }, "2026-12-27"], [{ tags: ["press", "2026-12-26"], path: "/w/2026-12-28.html" }, "2026-12-26"], [{ tags: ["press", "date:2026-12-26"] }, "2026-12-26"],
    [{ path: "/w/weekly/2026-W53.html" }, "2027-01-03"], [{ path: "/w/weekly/2026-W01.html" }, "2026-01-04"], [{ path: "/w/2026-W60.html" }, null],
    [{ path: "/w/2026-02-30.html" }, null], [{ path: "/w/12026-12-281.html" }, null], [{}, null], [{ tags: [], path: "/w/2026-12-28.html" }, null],
  ]) assert.equal(day(o), want, JSON.stringify(o));
});

check("one project's Press holds its own reports and everyone's editions, once each; its other filters never see them", () => {
  const files = [
    { slug: "_journal", raw: file(front(1, "2026-12-28"), front(2, "2026-12-27")) },
    { slug: "app", raw: file(daily(3, "app", "2026-12-28", { updatedAt: "2026-12-30T00:00:00Z" }), rec(4), front(5, "2026-12-28")) },
    { slug: "chief-bridge", raw: file(rec(6, { title: "Weekly", path: `${J}/_journal/weekly/2026-W52.html`, tags: ["press", "weekly"] }), rec(7)) },
    { slug: "other", raw: file(daily(8, "other", "2026-12-28")) }];
  const { artifacts } = m.mergeIndexes(files, "app"), view = (ui) => m.buildProjectRows(artifacts, ui, 0, undefined, "app"), ids = (v) => v.rows.map((r) => r.artifact.id.at(-1)).join("");
  const press = view({ kind: "press" });
  assert.equal(ids(press), "5326", "the newest day covered first, its Front Page before the project's own; no other project's daily");
  assert.deepEqual(press.rows.map((r) => m.pressSubtitle(r, "App")), ["Front Page", "App", "Front Page", "Weekly"]);
  assert.equal(m.pressSubtitle({ ...press.rows[0], artifact: { ...press.rows[0].artifact, summary: "Headline" } }, "App"), "Front Page \u00b7 Headline");
  assert.deepEqual([press.kind, press.total, press.counts.all, press.counts.report, press.counts.press], ["press", 5, 3, 3, 4]);
  assert.deepEqual([ids(view({})).split("").sort().join(""), view({}).total], ["345", 3]);
  assert.equal(view({ kind: "report", q: "weekly" }).rows.length, 0);
  assert.equal(ids(view({ kind: "press", q: "weekly" })), "6");
  assert.equal(m.buildProjectRows(m.mergeIndexes(files).artifacts, { kind: "press" }, 0).rows.length, 6, "with no project, every report");
  assert.deepEqual(m.KIND_FILTERS.map((k) => k.id), ["all", "press", ...m.ARTIFACT_KINDS.slice(1).map((k) => k.id)]);
});

check("a terminal's project: its label, then its space, then the deepest folder", () => {
  const projects = m.parseCatalog([
    { slug: "a", raw: JSON.stringify({ name: "Alpha", folders: [{ path: "/dev/tools" }], herdr: { spaceName: "Alpha Space" } }) },
    { slug: "b", raw: JSON.stringify({ folders: [{ path: "/dev/tools/b" }] }) }, { slug: "c", raw: "{" }]);
  const at = (o) => m.detectProject({ projects, root: "/h/.projects", ...o });
  assert.equal(at({ label: "b", spaceName: "Alpha", cwd: "/dev/tools" }), "b");
  assert.equal(at({ label: "../x", cwd: "/" }), null);
  assert.equal(at({ spaceName: "Alpha Space", cwd: "/dev/tools/b" }), "a");
  assert.equal(at({ cwd: "/dev/tools/b/src" }), "b");
  assert.equal(at({ cwd: "/dev/tools/bee" }), "a");
  assert.equal(at({ cwd: "/h/.projects/c/artifacts" }), "c");
  assert.equal(at({ cwd: "/dev" }), null);
  assert.deepEqual(m.splitFiles("\x1ea\x1f{1}\n\x1e../b\x1fx\x1ec\x1f"), [{ slug: "a", raw: "{1}\n" }, { slug: "c", raw: "" }]);
  assert.deepEqual(m.splitFiles("\x1e_journal\x1fx"), [{ slug: "_journal", raw: "x" }]);
});

check("what can be saved, its title, and the nexus words", () => {
  const f = { path: "/w/retry_plan-v2.md", name: "retry_plan-v2.md", isUrl: false }, u = { url: "https://example.com/docs", name: "docs", isUrl: true };
  assert.ok(m.canSaveRow(f) && m.canSaveRow(u));
  for (const r of [null, { ...f, gone: true }, { ...f, isHeader: true }, { ...f, artifact: {} }, { ...u, url: "file:///etc/passwd" }, { isUrl: false, path: "rel.md" }]) assert.ok(!m.canSaveRow(r));
  assert.equal(m.saveTitle(f), "Retry Plan V2");
  assert.equal(m.saveTitle({ ...f, name: "The plan" }), "The plan");
  assert.equal(m.saveTitle({ ...f, name: "--pin me" }), "pin me", "a title can't become a flag");
  assert.deepEqual(m.addArgs("proj", { ...u, name: "API guide" }), ["artifact", "add", "proj", u.url, "--title", "API guide", "--json"]);
  const a = parse(SPEC).artifacts[0];
  assert.deepEqual(m.pinArgs(a), ["artifact", "unpin", "proj", SPEC.id, "--json"]);
  assert.deepEqual(m.pinArgs({ ...a, pinned: false }), ["artifact", "pin", "proj", SPEC.id, "--json"]);
  assert.deepEqual(m.removeArgs(a), ["artifact", "rm", "proj", SPEC.id, "--json"]);
  const keys = m.savedKeys(parse(rec(1, { path: null, url: "https://example.com" })).artifacts);
  assert.ok(keys.has(m.targetKey("proj", { url: "HTTPS://Example.com/" })) && !keys.has(m.targetKey("other", { url: "https://example.com" })));
});

check("a nexus failure becomes one sentence", () => {
  assert.match(m.nexusError({ code: 2, stderr: 'Error [USAGE]: unknown subcommand "artifact". Next: x' }), /no artifact command yet/);
  assert.equal(m.nexusError({ code: 4, stderr: "Error [NOT_FOUND]: artifact art_1 not found. Next: list" }), "artifact art_1 not found.");
  assert.equal(m.nexusError({ code: -1, stderr: "No such file or directory" }), "nexus isn't on Herdr's PATH.");
  assert.equal(m.nexusError({ code: 7 }), "nexus exited with code 7.");
});

// ---- searching inside files ----

const PAGE = `<!doctype html><html><head><title>Beacon</title><style>.heroCard{color:red}</style></head><body data-screen="onboarding">
<h1 id="launchPanel">Launch</h1><p>Retries use <b>expo</b>nential back&shy;off &amp; caf&eacute; &#8212; it&#39;s calm</p><!-- hiddenNote -->
<script>function computeRetryDelay(attempt) { return attempt * window.__baseMs; }</script></body></html>`;
// Real files, read by the real script.
function inside(files, fn) {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "inside-"));
  const write = (name, body) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
  const stat = (a) => { const s = fs.statSync(a.path); return { ...a, stamp: `${Math.floor(s.mtimeMs)}-${s.size}` }; };
  const docs = new Map(), asked = [];
  const load = (items) => {
    for (let batch; (batch = m.nextInside(items, docs)).length;) {
      const r = require("node:child_process").spawnSync("perl", ["-e", m.READ_INSIDE, "--", String(m.INSIDE_FILE_MAX), ...batch.map((a) => a.path)], { encoding: "utf8", maxBuffer: 1 << 24 });
      assert.deepEqual([r.status, r.stderr], [0, ""]);
      for (const [i, record] of m.splitInside(r.stdout)) { asked.push(path.basename(batch[i].path)); docs.set(batch[i].path, m.insideDoc(batch[i], record)); }
    }
  };
  try {
    const items = Object.entries(files).map(([name, { body, ...o }], i) => stat(parse(rec(i + 1, { title: `Doc ${i + 1}`, path: write(name, body), ...o })).artifacts[0]));
    const find = (q, ui = {}, from = items) => m.buildProjectRows(from, { q, ...ui }, 0, docs).rows;
    fn({ items, docs, asked, load, write, stat, find, names: (...a) => find(...a).map((r) => path.basename(r.path)) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

check("a page is searched by what it shows and by its source: prose, functions, ids, attributes, CSS, comments", () => {
  inside({ "page.html": { body: PAGE, previewMode: "browser" }, "other.md": { body: "# Nothing here" } }, ({ items, load, names }) => {
    assert.deepEqual(names("computeRetryDelay"), [], "nothing is read yet");
    load(items);
    for (const q of ["exponential", "café — it's calm", "& café", "computeretrydelay", "computeRetryDelay(attempt)", "RetryDel", "window.__baseMs", "launchPanel", 'data-screen="onboarding"', "heroCard", "hiddenNote", "&eacute;"]) assert.deepEqual(names(q), ["page.html"], q);
    for (const q of ["e", "=>", "é", "()"]) assert.deepEqual(names(q).includes("page.html"), PAGE.includes(q) || q === "é", q);
    assert.deepEqual(names("missingSymbol"), []);
    assert.deepEqual(names("compute missingSymbol"), []);
  });
});

check("Markdown, JSON, code and diffs match, and words may be split between the record and the file", () => {
  inside({ "a.md": { body: "The offline queue\nreplays", title: "Sync plan" }, "b.json": { body: '{"maxRetries": 3}' }, "c.ts": { body: "export type Flavor = 1" }, "d.patch": { body: "-old\n+const CACHE_TTL = 1" }, "e.svg": { body: "<svg><text>Lagoon</text></svg>" } }, ({ items, load, names, find }) => {
    load(items);
    for (const [q, want] of [["maxretries", "b.json"], ["type flavor", "c.ts"], ["cache_ttl", "d.patch"], ["lagoon", "e.svg"], ["PLAN queue", "a.md"]]) assert.deepEqual(names(q), [want], q);
    assert.deepEqual(find("plan queue")[0].inside, ["queue"], "only the word the record lacks");
    assert.equal(find("sync plan")[0].inside, null);
  });
});

check("titles come first, then the rest of the record, then files; pinned and newest order each; filters and audience still apply", () => {
  inside({ "1.md": { body: "beacon", title: "One", pinned: true }, "2.md": { body: "x", title: "Beacon" }, "3.md": { body: "x", title: "Three", summary: "A beacon" }, "4.md": { body: "beacon", title: "Four", kind: "spec" },
    "5.md": { body: "beacon", title: "Five", audience: "internal" } }, ({ items, docs, load, names }) => {
    load(items);
    assert.deepEqual(names("beacon"), ["2.md", "3.md", "1.md", "4.md"]);
    assert.deepEqual(names("beacon", { audience: "all" }), ["2.md", "3.md", "1.md", "4.md", "5.md"]);
    assert.deepEqual(names("beacon", { kind: "spec" }), ["4.md"]);
    assert.deepEqual(names("beacon", { pinned: true }), ["1.md"]);
    const v = m.buildProjectRows(items, { q: "beacon" }, 0, docs);
    assert.deepEqual([v.counts.all, v.counts.spec, v.hidden, v.total], [4, 1, 1, 4]);
  });
});

check("binary, missing and linked artifacts are never read as text, and still match by their record", () => {
  const nul = Buffer.concat([Buffer.from("secretword"), Buffer.from([0, 1, 2])]);
  inside({ "a.png": { body: "secretword" }, "b.pdf": { body: "secretword" }, "c.dat2": { body: nul }, "d": { body: "secretword" } }, ({ items, docs, asked, load, names, find }) => {
    const link = parse(rec(8, { path: null, url: "https://example.com/secret-page", source: "url" })).artifacts[0], gone = { ...items[3], path: "/none/gone.md", exists: false, stamp: "" };
    const all = [...items, link, gone, { ...items[3], id: "art_0000000a", path: "/none/unknown.md", stamp: undefined }];
    load(all);
    assert.deepEqual(asked, ["c.dat2", "d"]);
    assert.equal(docs.get(items[2].path).text, "");
    assert.deepEqual(names("secretword"), ["d"]);
    assert.deepEqual(find("secret-page", {}, all).map((r) => r.isUrl), [true]);
    assert.deepEqual(names("a.png"), ["a.png"]);
  });
});

check("a file is read once, and again only when its time or size changes", () => {
  inside({ "a.md": { body: "alpha" }, "b.md": { body: "beta" } }, ({ items, asked, load, write, stat, names }) => {
    load(items); load(items);
    assert.deepEqual(asked, ["a.md", "b.md"]);
    write("a.md", "gamma!");
    const next = items.map(stat);
    assert.deepEqual(names("alpha", {}, next), ["a.md"], "its last text answers until it is read again");
    load(next);
    assert.deepEqual(asked, ["a.md", "b.md", "a.md"]);
    assert.deepEqual([names("alpha", {}, next), names("gamma", {}, next)], [[], ["a.md"]]);
    fs.utimesSync(next[1].path, new Date(), new Date(Date.now() + 5));
    load(next.map(stat));
    assert.equal(asked.length, 4, "the same size, a few milliseconds later");
  });
});

check("a giant file is read to its cap, a bundle by its index.html, and embedded images are left out", () => {
  const big = `start ${"filler ".repeat(200000)} pastTheCap`;
  inside({ "big.txt": { body: big }, "img.html": { body: `<img src="data:image/png;base64,${"QUJD".repeat(500)}"> after` }, "studio/index.html": { body: PAGE } }, ({ items, docs, load, names }) => {
    const bundle = { ...items[2], path: path.dirname(items[2].path), source: "bundle" }, all = [items[0], items[1], bundle];
    load(all);
    assert.deepEqual([names("start", {}, all), names("pastTheCap", {}, all)], [["big.txt"], []]);
    assert.ok(docs.get(items[1].path).text.length < 200);
    assert.deepEqual(names("computeRetryDelay", {}, all), ["index.html"]);
  });
});

check("batches stay small, and what is for the user is read first", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ path: `/w/${i}.md`, exists: true, stamp: "1-10", audience: i === 59 ? "user" : "internal" }));
  const batch = m.nextInside(items, new Map());
  assert.deepEqual([batch.length, batch[0].path], [24, "/w/59.md"]);
  assert.equal(m.nextInside(items.map((a) => ({ ...a, stamp: "1-700000" })), new Map()).length, 1);
});

check("the snippet is one trimmed line round the match, from the page before its code", () => {
  const doc = (seen, code, state = "h", p = "/w/a.html") => m.insideDoc({ path: p, stamp: "1-1" }, [state, "", seen, code].join("\x1f"));
  const d = doc("Intro\nThe quick brown fox jumps over the lazy dog and keeps running\nEnd", "<p>fox</p>\nfunction computeDelay(a) { return a; }");
  assert.deepEqual({ ...m.insideSnippet(d, ["jumps"], 12) }, { before: "\u2026brown fox ", hit: "jumps", after: " over the lazy dog and keeps running", code: false });
  assert.deepEqual({ ...m.insideSnippet(d, ["computedelay"], 12) }, { before: "function ", hit: "computeDelay", after: "(a) { return a; }", code: true });
  assert.equal(m.insideSnippet(d, ["fox", "jumps"], 40).hit, "fox jumps", "words that stand together show together");
  assert.equal(m.insideSnippet(d, ["fox", "lazy", "running"], 40).hit, "running", "else the longest");
  assert.equal(m.insideSnippet(d, ["absent"]), null);
  assert.equal(m.insideSnippet(null, ["x"]), null);
  assert.equal(m.insideSnippet(doc("", "# Plan here", "t", "/w/a.md"), ["plan"]).code, false);
  const emoji = m.insideSnippet(doc("", "\u{1F451}".repeat(30) + "needle" + "\u{1F451}".repeat(200), "t"), ["needle"], 11);
  assert.doesNotThrow(() => encodeURIComponent(emoji.before + emoji.after));
  assert.equal(m.insideSnippet(doc("", "\u0130stanbul needle", "t"), ["needle"]).hit, "needle", "a letter that grows in lower case moves nothing");
});

console.log(`\n${passed} artifact checks passed`);
