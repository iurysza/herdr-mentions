// Mentions' real action methods with host calls captured: `node mod/mentions/check-actions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^import [^;]*;\r?\n/gm, "").replace(/^export function /gm, "function ");
const source = strip("panel-focus.js") + strip("main.js").replace("export default class Mentions", "globalThis.Mentions = class Mentions");
const plain = (x) => JSON.parse(JSON.stringify(x));
// model.js's pure helpers, as main.js imports them.
const model = (() => {
  const c = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "model.js"), "utf8").replace(/^export (function|const) /gm, "$1 ")
    + "\nglobalThis.m = { GONE, SLIM_SKIP_PERL, AGENTS, THUMB_W, THUMB_H, audioProgress, formatAudioTime, nextAudioRate, coverPlan, coverRect, pdfPageCount, textFace, DEFAULT_EXTERNAL_DOMAINS, externalDomains, linkCard, opensExternally, canAnnotateInPlannotator, describeProblem, describePreviewProblem, shortPath, remoteCachePath, splitAddress, pickRow, previewKind, fileTypeLabel };", c);
  return c.m;
})();
const FILE = "/Users/u/work tree/relatório's draft.txt";
const row = { path: FILE, line: 42, isUrl: false, isImg: false, kind: "R" };

function element() {
  const target = { kids: [], ops: {}, child(x) { this.kids.push(x); return el; }, children(xs) { this.kids.push(...xs); return el; }, when(on, fn) { return on ? fn(el) : el; } };
  const el = new Proxy(target, { get(t, key) { return key in t ? t[key] : (...a) => { t.ops[key] = a[0]; return el; }; } });
  return el;
}
const texts = (node) => typeof node === "string" ? [node] : (node?.kids ?? []).flatMap(texts);

function make({ result = { code: 0, stdout: "", stderr: "" }, error = null, overlay = false } = {}) {
  const calls = [], launched = [], notices = [], kept = {}, written = [];
  const forbidden = () => { throw new Error("Actions must not read or mutate panel state"); };
  // Only the keyboard request is shared: the panel's own record (t3.panels) stays the layout's.
  const only = (f) => (key, ...rest) => key === "t3.panelFocus" ? f(key, ...rest) : forbidden();
  const ctx = vm.createContext({
    View: class {}, div: element, svg: element, image: element, h_flex: element, v_flex: element, props: () => overlay ? { overlay: "o" } : {}, layout: () => ({}), settings: () => ({}), home: () => "/Users/u", appHome: () => "/app", theme: () => ({ background: "#141416", raised: "#1e1e22", border: "#303036", foreground: "#f0f0f2", dim: "#888890" }), Input: { new: element }, Date,
    Editor: { new: element }, EditorState: { new: () => ({ release() {} }) }, TextView: { markdown: element }, readTextFile: async () => "", writeTextFile: async (p, content) => { written.push({ path: p, content }); }, extractHtmlTitle: () => "T", ...model,
    ARTIFACT_CATEGORIES: [
      { id: "all", label: "All" }, { id: "images", label: "Images" }, { id: "videos", label: "Videos" },
      { id: "pages", label: "Pages" }, { id: "documents", label: "Documents" }, { id: "other", label: "Other" },
    ],
    spaces: forbidden, shared: only((k) => kept[k]), setShared: only((k, v) => { kept[k] = plain(v); }),
    run: (...args) => calls.push(plain(args)),
    exec: (command, args) => {
      launched.push({ command, args: plain(args) });
      if (error) return Promise.reject(error);
      return Promise.resolve(typeof result === "function" ? result(command, args) : result);
    },
    notify: (n) => notices.push(plain(n)),
  });
  vm.runInContext(source, ctx);
  const mod = new ctx.Mentions();
  mod.cached = new Map();
  return { mod, calls, launched, notices, kept, written };
}

let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log("ok  " + name); }

(async () => {
  await check("Herdr Files selects and shows the slot before sending the absolute path", () => {
    const { mod, calls, launched } = make();
    assert.equal(mod.act("enter", row, {}), true);
    assert.deepEqual(calls, [
      ["layout.select", { stack: "panel-body", child: "files" }],
      ["layout.show", { id: "panel" }],
      [`t3-files.open:${FILE}`],
    ]);
    assert.deepEqual(launched, []); // no silent default-app fallback
  });

  await check("repeated Files opens stay delegated, with no custom shared-state mutation", () => {
    const { mod, calls } = make();
    mod.openInFiles(FILE);
    mod.openInFiles(FILE);
    assert.equal(calls.length, 6);
    assert.deepEqual(calls.slice(0, 3), calls.slice(3));
  });

  await check("Herdr Files asks for the keyboard, so Ctrl+Tab goes on from the preview; the overlay copy doesn't", () => {
    const { mod, kept } = make();
    mod.openInFiles(FILE);
    assert.equal(kept["t3.panelFocus"].slot, "files");
    const first = kept["t3.panelFocus"].n;
    mod.openInFiles(FILE);
    assert.ok(kept["t3.panelFocus"].n > first, "a new request each time");
    const popup = make({ overlay: true });
    popup.mod.openInFiles(FILE);
    assert.deepEqual(popup.kept, {});
  });

  await check("Neovim keeps the tracked pane, safe argv and positive line number", () => {
    const { mod, calls, launched } = make();
    mod.lastPane = "agent-pane";
    assert.equal(mod.act("e", row, {}), true);
    assert.deepEqual(calls, [["pane.split", { direction: "right", pane: "agent-pane", argv: ["nvim", "+42", "--", FILE] }]]);
    assert.deepEqual(launched, []);
    for (const line of [null, 0, -1, 1.5]) {
      const { mod, calls } = make();
      mod.nvim({ ...row, line });
      assert.deepEqual(calls, [["pane.split", { direction: "right", argv: ["nvim", "--", FILE] }]]);
    }
  });

  await check("Default app uses macOS open with literal argv and no Reveal flag", async () => {
    const { mod, launched, notices, calls } = make();
    assert.equal(mod.act("o", row, {}), true);
    await Promise.resolve();
    assert.deepEqual(launched, [{ command: "/usr/bin/open", args: ["--", FILE] }]);
    assert.deepEqual(notices, []);
    assert.deepEqual(calls, []);
  });

  await check("default-app nonzero exits and rejected launches report a native error", async () => {
    for (const options of [
      { result: { code: 1, stdout: "", stderr: "No application can open this file." } },
      { result: { code: 2, stdout: "", stderr: "" } },
      { error: new Error("Launch failed") },
    ]) {
      const { mod, notices } = make(options);
      await mod.openDefault(FILE);
      assert.equal(notices.length, 1);
      assert.equal(notices[0].title, "Couldn't open this file");
      assert.equal(notices[0].level, "error");
      assert.match(notices[0].body, options.error ? /Launch failed/ : options.result.stderr ? /No application/ : /code 2/);
    }
  });

  await check("URLs retain their existing open route and reject file-only openers", () => {
    const { mod, calls, launched } = make();
    const url = { ...row, path: null, isUrl: true, url: "https://example.com/report?lang=pt#summary" };
    assert.equal(mod.act("enter", url, {}), true);
    assert.deepEqual(launched, [{ command: "open", args: [url.url] }]);
    assert.deepEqual(calls, []);
    assert.equal(mod.act("e", url, {}), false);
    assert.equal(mod.act("o", url, {}), false);
    assert.equal(mod.act("e", { ...row, isImg: true }, {}), false);
  });

  await check("text files offer exactly three named openers and Copy path, with Diff removed", () => {
    const { mod } = make();
    const detail = { isHeader: false, isUrl: false, isImg: false, isM: true, kind: "M", name: "draft.txt", path: FILE };
    const labels = texts(mod.inspector({ detail, cur: row }, {}));
    assert.deepEqual(labels.filter((s) => ["Herdr Files", "Neovim", "Default app", "Open", "Reveal"].includes(s)), ["Herdr Files", "Neovim", "Default app"]);
    assert.ok(labels.includes("Copy path"));
    assert.equal(labels.includes("Diff"), false);
    assert.equal(mod.act("d", { ...row, kind: "M" }, {}), false);
    const urlLabels = texts(mod.inspector({ detail: { ...detail, isUrl: true, isM: false }, cur: row }, {}));
    assert.deepEqual(urlLabels.filter((s) => ["Herdr Files", "Neovim", "Default app", "Open", "Reveal"].includes(s)), ["Open"]);
  });

  await check("categoryBar keeps every category label visible regardless of active selection", () => {
    const { mod } = make();
    const counts = { all: 75, images: 4, videos: 0, pages: 2, documents: 12, other: 57 };
    for (const active of ["all", "images", "videos", "pages", "documents", "other"]) {
      const tree = mod.categoryBar({ category: active, counts }, {});
      const rendered = texts(tree);
      for (const lbl of ["All", "Images", "Videos", "Pages", "Documents", "Other"]) {
        assert.ok(rendered.includes(lbl), `missing label ${lbl} when active=${active}: ${JSON.stringify(rendered)}`);
      }
      assert.ok(rendered.includes("75"), `All count missing when active=${active}`);
    }
  });

  await check("every page card gets its picture, past the 12-a-batch cap, and web links get one too", async () => {
    const { mod } = make();
    Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), closed: false, cacheId: "c", cacheSerial: 0 });
    const pages = Array.from({ length: 30 }, (_, i) => ({ path: `/r/p${i}.html`, previewKind: "html" }));
    const links = [{ url: "https://example.com/a", previewKind: "url" }, { url: "mailto:x@y.z", previewKind: "url" }];
    mod.view = () => ({ view: "artifacts", rows: [...pages, ...links] });
    const made = [];
    mod.generateQuickLook = async (p) => { made.push(p); return `cache/${p}.png`; };
    mod.generateLinkShot = async (u) => { made.push(u); return "cache/web.png"; };
    const tasks = [];
    const cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
    mod.cacheArtifacts(mod.view(), cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    for (const p of pages) assert.equal(mod.qlThumbs.get(p.path), `cache/${p.path}.png`, p.path);
    assert.equal(mod.qlThumbs.get("https://example.com/a"), "cache/web.png");
    assert.equal(made.length, 31, "each made once; a mailto link gets none");
    assert.equal(mod.htmlTitles.size, 30, "every page title read, past the 24 cap");
  });

  await check("cards fill their box: pictures are cropped to the card shape and laid over it like object-fit cover", async () => {
    const { mod, launched } = make({ result: { code: 0, stdout: "  pixelWidth: 960\n  pixelHeight: 960\n", stderr: "" } });
    assert.equal(await mod.coverCrop("/cache/p.png", "top"), true);
    const sipsCall = launched.find((c) => c.command === "sips");
    assert.deepEqual(sipsCall.args, ["--resampleWidth", String(model.THUMB_W), "-c", String(model.THUMB_H), String(model.THUMB_W), "--cropOffset", "1", "0", "/cache/p.png", "--out", "/cache/p.png"]);
    // The drawn picture covers the box (at least as wide and tall), from the top, centred across, in every grid width.
    for (const w of [300, 420, 619, 700, 1000]) {
      mod.panelWidth = w;
      const cols = w >= 880 ? 4 : w >= 620 ? 3 : 2;
      const real = (w - 20 - (cols - 1) * 8) / cols - 14;
      for (const bw of [real - 12, real, real + 12]) {
        const { left, top, w: iw, h: ih } = mod.coverImage("cache/p.png", "top").ops;
        assert.ok(left <= 0 && left + iw >= bw && top === 0 && ih >= 112, `panel ${w}, box ${bw}: ${JSON.stringify({ left, iw, ih })}`);
        assert.ok(Math.abs(iw / ih - model.THUMB_W / model.THUMB_H) < 0.02, "no distortion");
      }
    }
    const c = mod.coverImage("cache/p.png", "center").ops;
    assert.ok(c.top <= 0);
  });

  await check("text cards draw Plannotator faces: a page, a table, code with its language; PDFs show their page count", () => {
    const { mod } = make();
    Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), panelWidth: 420 });
    const t = new Proxy({}, { get: () => "#808080" });
    const card = (r, face) => { mod.excerpts.set(r.path, face); return texts(mod.artifactThumb(r, t)); };
    const md = { path: "/r/plan.md", name: "plan.md", previewKind: "markdown", typeLabel: "Markdown" };
    assert.deepEqual(card(md, model.textFace("plan.md", "Intro **bold**\n- [x] done\n")), ["plan", "Intro bold", "done"], "untitled Markdown gets its name as title");
    const csv = { path: "/r/d.csv", name: "d.csv", previewKind: "text", typeLabel: "CSV table" };
    assert.deepEqual(card(csv, model.textFace("d.csv", "a,b\n1,2\n")), ["a", "b", "1", "2"]);
    const kt = { path: "/r/M.kt", name: "M.kt", previewKind: "text", typeLabel: "Kotlin" };
    assert.deepEqual(card(kt, model.textFace("M.kt", "fun main() {}\n")), ["fun main() {}", "Kotlin"]);
    const pdf = { path: "/r/s.pdf", name: "s.pdf", previewKind: "pdf", typeLabel: "PDF" };
    assert.equal(mod.cardTypeLabel(pdf), "PDF");
    mod.pdfPages.set(pdf.path, 3);
    assert.equal(mod.cardTypeLabel(pdf), "PDF \u00b7 3 pages");
    mod.pdfPages.set(pdf.path, 1);
    assert.equal(mod.cardTypeLabel(pdf), "PDF \u00b7 1 page");
    assert.ok(texts(mod.artifactThumb(pdf, t)).includes("1 page"));
  });

  await check("listed sign-in sites are never shot or previewed inline: Enter/click opens the system browser with literal argv", async () => {
    const { mod, launched } = make();
    mod.externalDomains = model.DEFAULT_EXTERNAL_DOMAINS.slice();
    Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), closed: false, cacheId: "c", cacheSerial: 0 });
    const pr = { ...row, id: "pr", path: null, isUrl: true, previewKind: "url", url: "https://github.com/sumup/mobile-platform-images/pull/81", name: "81" };
    const jira = { ...row, id: "j", path: null, isUrl: true, previewKind: "url", url: "https://sumupteam.atlassian.net/browse/SA-132612", name: "SA-132612" };
    const open = { ...row, id: "o", path: null, isUrl: true, previewKind: "url", url: "https://example.com/a", name: "a" };
    mod.view = () => ({ view: "artifacts", rows: [pr, jira, open] });
    const shot = [];
    mod.generateLinkShot = async (u) => { shot.push(u); return "cache/web.png"; };
    const tasks = [];
    const cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
    mod.cacheArtifacts(mod.view(), cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.deepEqual(shot, ["https://example.com/a"], "only the unlisted link is shot");
    mod.ui = { view: "artifacts" };
    let previewed = 0;
    mod.browserOpen = () => { previewed++; };
    assert.equal(mod.act("enter", pr, cx), true);
    mod.openPreview(jira, cx); // a card click
    assert.equal(previewed, 0, "no inline browser for listed sites");
    assert.equal(mod.previewItem ?? null, null);
    assert.deepEqual(launched, [{ command: "/usr/bin/open", args: [pr.url] }, { command: "/usr/bin/open", args: [jira.url] }]);
    // The card draws the unfurl face with the URL's title, and the hover mark shows only while hovered.
    const t = new Proxy({}, { get: () => "#808080" });
    assert.ok(texts(mod.artifactThumb(pr, t)).includes("sumup/mobile-platform-images #81"));
    assert.ok(texts(mod.artifactThumb(jira, t)).includes("SA-132612"));
    const hasMark = (node) => node?.ops?.accessibility_label === "Opens in your browser" || (node?.kids ?? []).some(hasMark);
    const v = { selId: null };
    assert.equal(hasMark(mod.artifactCard(pr, v, t)), false);
    mod.hoverCard = pr.id;
    assert.equal(hasMark(mod.artifactCard(pr, v, t)), true);
    mod.hoverCard = open.id;
    assert.equal(hasMark(mod.artifactCard(open, v, t)), false, "inline links get no external mark");
    mod.openExternally("javascript:alert(1)");
    assert.equal(launched.length, 2, "only http(s) goes to open");
  });

  await check("markdown card lines keep a fixed height and never shrink into each other", () => {
    const { mod } = make();
    const t = new Proxy({}, { get: () => "#808080" });
    const md = { path: "/r/SKILL.md", name: "SKILL.md", previewKind: "markdown", typeLabel: "Markdown" };
    mod.excerpts = new Map([[md.path, model.textFace("SKILL.md", "# PR description\n## Goal\nWrite a long paragraph.\n- item\n")]]);
    const face = mod.artifactThumb(md, t).kids[0];
    assert.ok(face.kids.length >= 4);
    for (const ln of face.kids) {
      assert.ok("flex_none" in ln.ops, "line must not shrink");
      assert.match(String(ln.ops.line_height), /^\d+px$/, "explicit line height");
    }
  });

  await check("problems draw a calm empty state on every screen: title, help, one-line ~ detail, never red", async () => {
    const { mod } = make();
    const t = new Proxy({}, { get: (_o, k) => k === "ansi1" ? "#ff0000" : "#808080" });
    const reds = (node) => (Object.values(node?.ops ?? {}).includes("#ff0000") ? 1 : 0) + (node?.kids ?? []).reduce((n, k) => n + reds(k), 0);
    const file = "/Users/u/.pi/agent/sessions/--x--/2026-11-30T11-06-10-536Z_01a22c22-3ae8-7052-91c2-ebb9ca40f873.jsonl";
    mod.ui = { view: "turn", q: "", category: "all" };
    mod.last = "t1";
    mod.state = { terminal: "t1", error: "Unsupported agent in t1 (zsh).", problem: model.describeProblem("Unsupported agent in t1 (zsh).", "/Users/u") };
    for (const tree of [mod.list({ empty: true, rows: [] }, t), mod.artifactsGrid({ empty: true, rows: [], sections: [], category: "all", counts: {} }, t)]) {
      const words = texts(tree);
      assert.ok(words.includes("Agent not supported"), JSON.stringify(words));
      assert.ok(words.includes("t1 runs zsh"));
      assert.equal(reds(tree), 0, "no red text");
    }
    // A session file not written yet keeps the last good list and never becomes an error; with no list yet it waits calmly.
    let synced = 0;
    mod.sync = () => { synced++; };
    const forgot = [];
    mod.reader = { forget: (t) => forgot.push(t) };
    const good = { terminal: "t1", data: { roots: {}, turns: [], entries: [] } };
    mod.state = good;
    mod.refreshFailed("t1", new Error(`Session file not found: ${file}`), {});
    assert.equal(mod.state, good);
    assert.equal(synced, 0);
    assert.deepEqual(forgot, ["t1"], "the next sync resolves the session again");
    mod.state = {};
    mod.refreshFailed("t1", new Error(`Session file not found: ${file}`), {});
    assert.equal(mod.state.problem.tone, "wait");
    const waiting = mod.list({ empty: true, rows: [] }, t);
    assert.ok(texts(waiting).includes("Waiting for this session\u2026"));
    assert.equal(reds(waiting), 0);
    // Preview errors use the same calm face, with the shortened path.
    const r = { path: "/Users/u/gone.md", name: "gone.md", previewKind: "markdown" };
    assert.equal(model.describePreviewProblem("This file is no longer on disk.", r.path, "/Users/u").detail, "~/gone.md");
  });

  await check("remote files: previews pull a bounded copy through hc on the other Mac, and Open in app opens that copy", async () => {
    const { mod, launched } = make({ result: { code: 0, stdout: "ok", stderr: "" } });
    mod.cacheId = "v1";
    mod.remoteCopies = new Map();
    mod.state = { machine: "work-herdr", home: "/Users/iury.souza" };
    const src = "/Users/iury.souza/dev/shot one.png";
    const copy = await mod.localCopy(src);
    assert.ok(copy.endsWith("-shot_one.png") && copy.includes("/v1-remote/work-herdr/"), copy);
    const pull = launched[0];
    assert.equal(pull.command, "sh");
    assert.match(pull.args[1], /exec --on "\$1" head -c "\$3" -- "\$2"/);
    assert.deepEqual(pull.args.slice(3), ["work-herdr", src, String(8 * 1024 * 1024), copy], "literal argv, 8 MB cap");
    await mod.localCopy(src);
    assert.equal(launched.length, 1, "copied once");
    await mod.openDefault(src);
    assert.deepEqual(launched[1], { command: "/usr/bin/open", args: ["--", copy] });
    // Enter on a remote file previews it (Herdr Files and Neovim are this Mac's), and no Neovim is offered.
    let previewed = null;
    mod.openPreview = (r) => { previewed = r; };
    const r = { ...row, path: src, isImg: false };
    assert.equal(mod.act("enter", r, {}), true);
    assert.equal(previewed, r);
    assert.equal(mod.act("e", r, {}), false);
    const t = new Proxy({}, { get: () => "#808080" });
    const detail = { isHeader: false, isUrl: false, isImg: false, isM: true, kind: "M", name: "a.txt", path: src };
    const labels = texts(mod.inspector({ detail, cur: row }, t));
    assert.ok(labels.includes("Preview") && !labels.includes("Neovim") && !labels.includes("Herdr Files"), JSON.stringify(labels));
    // The header says where the agent runs.
    assert.ok(texts(mod.remoteBadge(t)).includes("remote: work-herdr"));
    mod.state = {};
    assert.equal(mod.remoteBadge(t), null);
    assert.equal(await mod.localCopy("/x"), "/x", "a local session uses the file itself");
  });

  await check("a failed remote pull is not cached, so the next look tries again", async () => {
    const { mod, launched } = make({ result: { code: 1, stdout: "", stderr: "" } });
    Object.assign(mod, { cacheId: "v1", remoteCopies: new Map(), state: { machine: "work-herdr" } });
    assert.equal(await mod.localCopy("/gone.png"), null);
    assert.equal(await mod.localCopy("/gone.png"), null);
    assert.equal(launched.length, 2);
  });

  await check("Artifacts cards show hover Plannotator button for docs/pages/links (hidden on images/external) and launch inside embedded browser", async () => {
    const { mod, launched } = make({
      result: (cmd, args) => {
        if (args.includes("start")) {
          return { code: 0, stdout: JSON.stringify({ ok: true, id: "p1", pid: 4242, url: "http://localhost:55123", stateFile: "/tmp/p1.json" }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });
    const t = new Proxy({}, { get: () => "#808080" });
    Object.assign(mod, {
      externalDomains: ["github.com"],
      excerpts: new Map(),
      htmlTitles: new Map(),
      qlThumbs: new Map(),
      pdfPages: new Map(),
      cached: new Map(),
      state: { terminal: "t7", agent: "pi", title: "Pi", cwd: "/tmp" },
      ui: { view: "artifacts", selId: null, selFile: null },
      previewSeq: 0,
      bNav: { url: "", title: "", canBack: false, canForward: false },
      bZoom: 1,
      bFrames: [],
      bIncoming: null,
      bError: "",
      bStatus: "",
      bLoading: false,
    });

    const hasBtn = (node, targetId) => {
      if (!node || typeof node !== "object") return false;
      if (node.ops?.id === targetId) return true;
      return (node.kids || []).some((c) => hasBtn(c, targetId));
    };

    const docCard = { id: "doc1", name: "spec.md", path: "/tmp/spec.md", previewKind: "markdown", age: "1m" };
    const imgCard = { id: "img1", name: "shot.png", path: "/tmp/shot.png", previewKind: "image", age: "1m" };
    const extCard = { id: "ext1", name: "github.com", isUrl: true, url: "https://github.com/o/r", previewKind: "url", age: "1m" };

    mod.hoverCard = "doc1";
    assert.ok(hasBtn(mod.artifactCard(docCard, { selId: null }, t), "m-art-ann-doc1"), "doc card shows Plannotator button on hover");
    mod.hoverCard = "img1";
    assert.ok(!hasBtn(mod.artifactCard(imgCard, { selId: "img1" }, t), "m-art-ann-img1"), "image card hides Plannotator button");
    mod.hoverCard = "ext1";
    assert.ok(!hasBtn(mod.artifactCard(extCard, { selId: "ext1" }, t), "m-art-ann-ext1"), "sign-in external URL hides Plannotator button");

    let openedUrl = null;
    mod.browserOpen = (u) => { openedUrl = u; };
    mod.browserPause = () => {};
    const tasks = [];
    const cx = {
      notify() {},
      spawn(fn) { tasks.push(fn(cx)); },
      timer: { after() {} },
    };
    mod.openPlannotator(docCard, cx);
    await Promise.all(tasks);

    assert.equal(openedUrl, "http://localhost:55123", "opens Plannotator loopback URL in embedded browser");
    const startCall = launched.find((c) => c.args.includes("start"));
    assert.ok(startCall, "invokes plannotator-session.mjs start");
    assert.ok(startCall.args.includes("--terminal") && startCall.args.includes("t7"), "binds to active agent terminal");

    // Closing preview stops the background Plannotator process.
    mod.closePreview(cx);
    await new Promise((r) => setTimeout(r, 20));
    const stopCall = launched.find((c) => c.args.includes("stop"));
    assert.ok(stopCall && stopCall.args.includes("/tmp/p1.json"), "stops Plannotator on Back/close");
  });

  await check("a markdown preview has an Annotate button and the a key; Plannotator's own view drops both and Back closes it", async () => {
    const { mod, launched } = make({
      result: (cmd, args) => args.includes("start")
        ? { code: 0, stdout: JSON.stringify({ ok: true, id: "p2", pid: 1, url: "http://localhost:55124", stateFile: "/tmp/p2.json" }), stderr: "" }
        : { code: 0, stdout: "{}", stderr: "" },
    });
    const t = new Proxy({}, { get: () => "#808080" });
    Object.assign(mod, {
      externalDomains: ["github.com"], qlThumbs: new Map(), state: { terminal: "t7", agent: "pi", title: "Pi" },
      ui: { view: "artifacts" }, previewSeq: 0, bNav: { url: "", title: "", canBack: false, canForward: false }, bZoom: 1,
      browserOpen() {}, browserPause() {}, browserSend() {},
      bFrames: [], bError: "", bStatus: "", bLoading: false, bDialog: null, bIncoming: null,
    });
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);
    const doc = { id: "d", name: "plan.md", path: "/tmp/plan.md", previewKind: "markdown" };
    const img = { id: "i", name: "s.png", path: "/tmp/s.png", previewKind: "image", isImg: true };
    const tasks = [];
    const cx = { notify() {}, spawn(fn) { tasks.push(fn(cx)); }, timer: { after() {} } };
    mod.previewItem = doc;
    mod.previewState = { kind: "markdown", mode: "preview", text: "# hi", loading: false };
    const btn = find(mod.previewView(t), "m-p-annotate");
    assert.ok(btn, "Annotate button in the preview bar");
    assert.equal(btn.ops.tooltip, "Annotate in Plannotator (a)");
    mod.previewState = { kind: "markdown", mode: "source", text: "# hi", loading: false, editor: {} };
    assert.ok(find(mod.previewView(t), "m-p-annotate"), "also in source mode");
    mod.previewItem = img;
    mod.previewState = { kind: "image", mode: "preview", loading: false };
    assert.ok(!find(mod.previewView(t), "m-p-annotate"), "not on an image");
    assert.equal(mod.key("a", cx), false, "a does nothing on an image");

    mod.previewItem = doc;
    mod.previewState = { kind: "markdown", mode: "preview", text: "# hi", loading: false };
    assert.equal(mod.key("a", cx), true, "a opens Plannotator from the preview");
    await Promise.all(tasks.splice(0));
    assert.equal(mod.previewState.kind, "plannotator");
    assert.equal(mod.previewItem, doc);
    assert.ok(launched.some((c) => c.args.includes("start") && c.args.includes("/tmp/plan.md")));
    assert.ok(!find(mod.previewView(t), "m-p-annotate"), "no Annotate button inside Plannotator");
    const starts = launched.filter((c) => c.args.includes("start")).length;
    assert.equal(mod.key("a", cx), false, "a inside Plannotator does not start another");
    assert.equal(launched.filter((c) => c.args.includes("start")).length, starts);

    // Back stops Plannotator and leaves no preview behind.
    assert.equal(mod.key("escape", cx), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(launched.some((c) => c.args.includes("stop") && c.args.includes("/tmp/p2.json")), "Back stops it");
    assert.equal(mod.previewItem, null);
    assert.equal(mod.previewState, null);
  });

  await check("the grid's Annotate icon has its own colour, so it never draws blank", () => {
    const { mod } = make();
    const t = new Proxy({}, { get: (_o, k) => `#${String(k)}` });
    Object.assign(mod, { externalDomains: [], excerpts: new Map(), htmlTitles: new Map(), qlThumbs: new Map(), pdfPages: new Map(), hoverCard: "d1" });
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);
    const card = mod.artifactCard({ id: "d1", name: "a.md", path: "/tmp/a.md", previewKind: "markdown", age: "1m" }, { selId: null }, t);
    const btn = find(card, "m-art-ann-d1");
    assert.ok(btn);
    const icon = btn.kids.find((k) => k.ops?.text_color);
    assert.ok(icon, "the svg sets text_color itself");
    assert.equal(icon.ops.text_color, "#foreground");
    // Hover keeps a tinted fill, never the solid light surface the old icon vanished on.
    const hovered = element();
    btn.ops.hover(hovered);
    assert.notEqual(hovered.ops?.bg, "#solid");
    assert.ok(!("text_color" in (hovered.ops ?? {})), "hover does not try to recolour the icon through its parent");
    // A gone file has no Annotate button.
    mod.hoverCard = "g1";
    assert.ok(!find(mod.artifactCard({ id: "g1", gone: true, name: "b.md", path: "/tmp/b.md", previewKind: "markdown", age: "1m" }, { selId: null }, t), "m-art-ann-g1"));
  });

  await check("the grid shows Not on disk as a closed fold button that space and enter open", () => {
    const { mod } = make();
    const t = new Proxy({}, { get: () => "#808080" });
    Object.assign(mod, { panelWidth: 700, ui: { view: "artifacts", q: "", opened: {} }, state: { data: null }, externalDomains: [], excerpts: new Map(), htmlTitles: new Map(), qlThumbs: new Map(), pdfPages: new Map() });
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);
    const item = { id: "k", name: "keep.md", path: "/k.md", previewKind: "markdown", age: "1m" };
    const gone = { id: "gone|x", gone: true, name: "x.md", path: "/x.md", previewKind: "markdown", age: "1m" };
    const v = (closed) => ({ empty: false, rows: [], category: "all", counts: {}, selId: null,
      sections: [{ id: "today", label: "Today", items: [item] }, { id: "gone", label: "Not on disk", items: closed ? [] : [gone], gone: true, isClosed: closed, count: 1 }] });
    const closed = mod.artifactsGrid(v(true), t);
    const head = find(closed, "m-art-gone");
    assert.ok(head && texts(head).includes("Not on disk") && texts(head).includes("1"));
    assert.ok(!find(closed, "m-art-gone|x"), "closed by default: its cards are not drawn");
    assert.ok(find(mod.artifactsGrid(v(false), t), "m-art-gone|x"), "open: its cards are drawn");
    let toggled = [];
    mod.toggle = (gid) => toggled.push(gid);
    const header = { isHeader: true, gid: "gone" };
    assert.equal(mod.act("space", header, {}), true);
    assert.equal(mod.act("enter", header, {}), true);
    assert.deepEqual(toggled, ["gone", "gone"]);
  });

  await check("a click anywhere gives the list the keyboard, unless a control inside kept it", () => {
    const { mod } = make();
    const h = { focuses: 0, focus() { this.focuses++; } };
    mod.listFocus = h;
    // Header, inspector, footer, markdown preview: nothing inside claims the click, the root focuses the list.
    mod.usingKeys = true;
    assert.equal(mod.rootMouseDown(), true);
    assert.equal(h.focuses, 1);
    assert.equal(mod.usingKeys, false, "a click shows no keyboard ring");
    // Source editor or the browser's dialog: the inner handler runs first (mouse down bubbles up), the root leaves it.
    mod.keepClickFocus();
    assert.equal(mod.rootMouseDown(), false);
    assert.equal(h.focuses, 1, "the editor keeps the keyboard");
    // The mark is for one click only.
    assert.equal(mod.rootMouseDown(), true);
    assert.equal(h.focuses, 2);
  });

  await check("the root, the source editor and the browser's dialog are wired for click focus", () => {
    const src = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
    assert.match(src, /\.track_focus\(this\.listFocus\)\.tab_index\(0\)\s*\.on_mouse_down\("left", \(\) => this\.rootMouseDown\(\)\)/, "root falls back to the list");
    assert.match(src, /id\("m-preview-code"\)[^\n]*\n\s*\.on_mouse_down\("left", \(\) => this\.keepClickFocus\(\)\)/, "source editor keeps its keyboard");
    assert.match(src, /bg\("#00000066"\)\n\s*\.on_mouse_down\("left", \(\) => this\.keepClickFocus\(\)\)\n\s*\.child\(v_flex\(\)\.w\(340\)/, "browser dialog keeps its keyboard");
    // Those that already stop the event never reach the root: filter box, live page, settings dialog.
    for (const id of ["m-filter", "m-browser-view", "m-settings-backdrop"]) {
      const at = src.indexOf(`id("${id}")`);
      assert.ok(at > 0, `${id} drawn`);
    }
    assert.match(src, /on_mouse_down\("left", \(_e, cx\) => \{ this\.filterInput\.focus\(\); cx\.stop_propagation\(\); \}\)/);
    assert.match(src, /on_mouse_down\("left", \(e, cx\) => \{ if \(this\.bDialog\) return; this\.browserFocus\.focus\(\);[^\n]*cx\.stop_propagation\(\); \}\)/);
    assert.match(src, /id\("m-settings-backdrop"\)[^\n]*\n\s*\.on_mouse_down\("left", \(_e, cx\) => cx\.stop_propagation\(\)\)/);
  });

  await check("audio preview uses the native GPUI player and audiod client, handles keys, and stops on close", async () => {
    const { mod } = make({ result: { code: 0, stdout: "ok", stderr: "" } });
    const t = new Proxy({}, { get: () => "#808080" });
    const sent = [];
    const openedBrowser = [];
    let paused = 0;
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);
    Object.assign(mod, {
      ui: { view: "artifacts", q: "" },
      state: { data: null, machine: null, home: "/Users/u" },
      externalDomains: [],
      qlThumbs: new Map(),
      bNav: { url: "", title: "", canBack: false, canForward: false },
      previewSeq: 0,
      closed: false,
      browserFocus: { focus() {} },
      listFocus: { focus() {} },
      browserOpen: (url) => openedBrowser.push(url),
      browserPause: () => { paused++; },
      ensureAudio: async () => true,
      audioSend: (msg) => sent.push(msg),
    });
    const jobs = [];
    const cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); } };
    const mp3 = { id: "a1", name: "clip.mp3", path: "/Users/u/clip.mp3", previewKind: "audio", typeLabel: "MP3 audio", age: "1m" };
    // Artifacts card renders a play icon + audio type label.
    const thumb = mod.artifactThumb(mp3, t);
    assert.ok(texts(thumb).includes("MP3 audio"));
    // Opening preview loads via audiod (not headless Chromium) and renders the native player.
    mod.openPreview(mp3, cx);
    await Promise.all(jobs);
    assert.deepEqual(openedBrowser, [], "does not open headless browser for audio");
    assert.deepEqual(plain(sent), [{ t: "load", path: "/Users/u/clip.mp3", autoplay: false }]);
    // Simulate state message from audiod.
    mod.onAudioMsg({ t: "state", path: "/Users/u/clip.mp3", playing: false, time: 12, duration: 120, rate: 1, volume: 1, ended: false });
    const tree = mod.previewView(t);
    assert.ok(find(tree, "m-audio-player"), "renders native GPUI audio player");
    assert.ok(find(tree, "m-audio-play"), "renders play/pause button");
    assert.ok(find(tree, "m-audio-bar"), "renders seek timeline");
    assert.ok(!find(tree, "m-browser-view"), "does not mount browser viewport for audio");
    assert.ok(!find(tree, "m-p-annotate"), "no Annotate button on audio");
    assert.ok(!find(tree, "m-p-nvim"), "no Neovim button on audio");
    assert.ok(!find(tree, "m-p-zoom"), "no page zoom pill on audio");
    assert.ok(find(tree, "m-p-ext"), "keeps Open in Default app button");
    assert.ok(texts(find(tree, "m-audio-time")).includes("0:12"));
    assert.ok(texts(find(tree, "m-audio-duration")).includes("2:00"));
    // Keyboard shortcuts: space toggles, right seeks +5s, m mutes, r cycles speed.
    assert.equal(mod.key("space", cx), true);
    assert.equal(mod.key("right", cx), true);
    assert.equal(mod.key("m", cx), true);
    assert.equal(mod.key("r", cx), true);
    assert.deepEqual(plain(sent.slice(1)), [
      { t: "toggle" },
      { t: "seek", time: 17 },
      { t: "volume", volume: 0 },
      { t: "rate", rate: 1.25 },
    ]);
    // Closing preview stops audio playback cleanly.
    mod.closePreview(cx);
    assert.ok(paused >= 1);
    assert.deepEqual(plain(sent.at(-1)), { t: "stop" });
  });

  await check("audio preview shows a calm missing-file state when the audio file is gone", async () => {
    const { mod } = make({ result: { code: 0, stdout: "", stderr: "" } });
    const sent = [];
    Object.assign(mod, {
      ui: { view: "artifacts", q: "" },
      state: { data: null, machine: null, home: "/Users/u" },
      externalDomains: [],
      qlThumbs: new Map(),
      previewSeq: 0,
      closed: false,
      browserFocus: { focus() {} },
      listFocus: { focus() {} },
      browserPause: () => {},
      ensureAudio: async () => true,
      audioSend: (msg) => sent.push(msg),
    });
    const jobs = [];
    const cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); } };
    mod.openPreview({ id: "a2", name: "gone.mp3", path: "/Users/u/gone.mp3", previewKind: "audio", typeLabel: "MP3 audio" }, cx);
    await Promise.all(jobs);
    assert.deepEqual(sent, []);
    assert.match(mod.previewState.error, /no longer on disk/i);
  });

  console.log(`\n${passed} action checks passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
