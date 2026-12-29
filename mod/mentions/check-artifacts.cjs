// The Project scope's pure logic (artifact-index.js) in plain Node: `node mod/mentions/check-artifacts.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^import [^;]*;\r?\n/gm, "").replace(/^export (function|const) /gm, "$1 ");
const m = new Function(`${strip("model.js")}\n${strip("artifact-index.js")}
return { parseArtifactIndex, sortArtifacts, mergeIndexes, splitFiles, parseCatalog, detectProject, buildProjectRows, artifactRow, canSaveRow, saveTitle, targetKey, savedKeys, addArgs, pinArgs, removeArgs, nexusError, ARTIFACT_KINDS, PROJECT_LAYOUTS, freshProjectUI, textFace, markdownExcerpt, diffLines, fileTypeLabel, canAnnotateInPlannotator };`)();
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

console.log(`\n${passed} artifact checks passed`);
