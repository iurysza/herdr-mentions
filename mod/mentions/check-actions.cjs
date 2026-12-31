// Mentions' real action methods with host calls captured: `node mod/mentions/check-actions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8")
  .replace(/^import [^;]*;\r?\n/gm, "")
  .replace(/^export (async function|function|const|class) /gm, "$1 ");
// The size scale and shared parts, which main.js and the file browser both import.
const parts = ["fb/color.js", "fb/tip.js", "fb/tokens.js", "fb/button.js", "fb/parts.js"].map(strip).join("\n");
const source = parts + strip("panel-focus.js") + strip("main.js").replace("export default class Mentions", "globalThis.Mentions = class Mentions");
const fbSource = parts + [
  "fb/list.js",
  "fb/tipped.js",
  "fb/fb-model.js",
  "fb/fb-actions.js",
  "fb/fb-view.js",
].map(strip).join("\n") + "\nglobalThis.__fb = { FileBrowser, DEFAULT_ACTIONS, resolveNodeBin, startPlannotatorSession, stopPlannotatorSession, remoteFeedbackLabel, isRemoteTerminal };";
const plain = (x) => JSON.parse(JSON.stringify(x));
// model.js's pure helpers, as main.js imports them.
const model = (() => {
  const c = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "model.js"), "utf8").replace(/^export (function|const) /gm, "$1 ")
    + "\nglobalThis.m = { parseJson, safeRange, safeSlice, removeDomain, GONE, SLIM_SKIP_PERL, AGENTS, THUMB_W, THUMB_H, audioProgress, formatAudioTime, nextAudioRate, coverPlan, coverRect, pdfPageCount, textFace, DEFAULT_EXTERNAL_DOMAINS, externalDomains, linkCard, markdownExcerpt, opensExternally, canAnnotateInPlannotator, describeProblem, describePreviewProblem, shortPath, remoteCachePath, splitAddress, pickRow, previewKind, previewSequence, artifactCategory, fileTypeLabel, buildFileBrowserRoots, buildView, buildRows, selectIn, stepKey, baseName, editorLanguage, ageOf, clock };", c);
  return c.m;
})();
// artifact-index.js as main.js imports it, in a scope of its own over the same model.
const saved = new Function("model", `const { ageOf, artifactCategory, baseName, fileTypeLabel, linkCard, parseJson, previewKind, safeRange } = model;
${strip("artifact-search.js")}
${strip("artifact-index.js")}; return { INSIDE_FILE_MAX, INSIDE_TOTAL_MAX, READ_INSIDE, insideDoc, insideOf, insideSnippet, nextInside, splitInside, KIND_FILTERS, AUDIENCES, PROJECT_LAYOUTS, addArgs, buildProjectRows, canSaveRow, detectProject, freshProjectUI, mergeIndexes, nexusError, nextLayout, parseCatalog, pinArgs, pressSubtitle, removeArgs, savedKeys, splitFiles, targetKey };`)(model);
const calendar = new Function("model", `const { baseName, clock, safeSlice } = model;
${strip("artifact-calendar.js")}; return { WEEKDAYS, buildCalendar, dayOf, dayTitle, freshCalendar, monthOf, monthTitle, rowSubtitle, shiftMonth, togglePick };`)(model);
// How a page opens: Zen Browser first, then plain open.
const zen = (...args) => ({ command: "/usr/bin/open", args: ["-b", "app.zen-browser.zen", ...args] });
const opened = (...args) => ({ command: "/usr/bin/open", args });
const FILE = "/Users/u/work tree/relatório's draft.txt";
const row = { path: FILE, line: 42, isUrl: false, isImg: false, kind: "R", name: "relatório's draft.txt" };

function element() {
  const target = { kids: [], ops: {}, child(x) { this.kids.push(x); return el; }, children(xs) { this.kids.push(...xs); return el; }, when(on, fn) { return on ? fn(el) : el; } };
  const el = new Proxy(target, { get(t, key) { return key in t ? t[key] : (...a) => { t.ops[key] = a[0]; return el; }; } });
  return el;
}
const texts = (node) => typeof node === "string" ? [node] : (node?.kids ?? []).flatMap(texts);

function fakeInput() {
  let val = "";
  const listeners = {};
  return {
    value: () => val,
    set_value(v) { val = String(v ?? ""); },
    focus() {},
    release() {},
    on(ev, fn) { (listeners[ev] ||= []).push(fn); },
    emit(ev, e, cx) { for (const fn of listeners[ev] ?? []) fn(e, cx); },
  };
}

function make({ result = { code: 0, stdout: "", stderr: "" }, error = null, overlay = false, readText = async () => "", appDir = "/app", homeDir = "/Users/u", focus = () => null, terms = () => [], exists = async () => false } = {}) {
  const calls = [], launched = [], notices = [], kept = {}, written = [];
  const forbidden = () => { throw new Error("Actions must not read or mutate panel state"); };
  // Only the keyboard request is shared: the panel's own record (t3.panels) stays the layout's.
  const only = (f) => (key, ...rest) => key === "t3.panelFocus" ? f(key, ...rest) : forbidden();
  const host = {
    View: class {}, div: element, svg: element, image: element, h_flex: element, v_flex: element,
    props: () => overlay ? { overlay: "o" } : {}, layout: () => ({}), settings: () => ({}),
    home: () => homeDir, appHome: () => appDir, checking: () => false,
    focused: focus, agents: () => [], terminals: terms, nextCommand: () => new Promise(() => {}), closeOverlay: () => {},
    theme: () => ({ background: "#141416", chrome: "#141416", raised: "#1e1e22", border: "#303036", input: "#303036", foreground: "#f0f0f2", muted: "#b0b0b8", dim: "#888890", solid: "#ffffff", solid_foreground: "#141416", accent: "#4c8dff", ansi3: "#d4a656", ansi4: "#4c8dff", ansi5: "#b37feb", working: "#4c8dff" }),
    Input: { new: element }, InputState: { new: fakeInput }, ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) },
    Popup: { new: (_id, child) => element().child(child) }, keys: () => [], window: () => ({ platform: "macos" }),
    Editor: { new: element }, EditorState: { new: () => ({ release() {} }) }, TextView: { markdown: element },
    exists, readTextFile: readText, writeTextFile: async (p, content) => { written.push({ path: p, content }); },
    Date, Set, Map, Math, Array, Object, String, Number, Boolean, Promise, RegExp, JSON,
    spaces: forbidden, shared: only((k) => kept[k]), setShared: only((k, v) => { kept[k] = plain(v); }),
    run: (...args) => calls.push(plain(args)),
    exec: (command, args) => {
      launched.push({ command, args: plain(args) });
      if (error) return Promise.reject(error);
      return Promise.resolve(typeof result === "function" ? result(command, args) : result);
    },
    notify: (n) => notices.push(plain(n)),
  };
  const fbCtx = vm.createContext({ ...host });
  vm.runInContext(fbSource, fbCtx);
  const ctx = vm.createContext({
    ...host,
    ...fbCtx.__fb,
    ...model,
    ...saved,
    ...calendar,
    extractHtmlTitle: () => "T",
    ARTIFACT_CATEGORIES: [
      { id: "all", label: "All" }, { id: "images", label: "Images" }, { id: "videos", label: "Videos" },
      { id: "pages", label: "Pages" }, { id: "documents", label: "Documents" }, { id: "other", label: "Other" },
    ],
  });
  vm.runInContext(source, ctx);
  const mod = new ctx.Mentions();
  mod.cached = new Map();
  return { mod, calls, launched, notices, kept, written };
}

function makeCx() {
  const tasks = [], clipboard = [];
  const cx = {
    notify() {},
    stop_propagation() {},
    focus_handle() {
      let focused = false;
      return { focus() { focused = true; }, is_focused() { return focused; }, release() {} };
    },
    write_to_clipboard(s) { clipboard.push(s); },
    spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); },
    timer: { after() {}, every() {} },
    bind_keys() {},
  };
  return { cx, tasks, clipboard };
}

let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log("ok  " + name); }

(async () => {
  await check("Herdr Files (openInFiles) is completely removed and Enter defaults to Preview", () => {
    const { mod, calls, launched } = make();
    const { cx } = makeCx();
    assert.equal(mod.openInFiles, undefined, "openInFiles method is gone");
    const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
    assert.ok(!/Herdr Files|openInFiles|t3-files\.open|folder-tree/i.test(mainSrc), "main.js has no Herdr Files references");
    let previewed = null;
    mod.openPreview = (r) => { previewed = r; };
    mod.ui = { view: "turn", q: "", opened: {} };
    assert.equal(mod.act("enter", row, cx), true);
    assert.equal(previewed, row, "Enter opens Preview by default");
    assert.deepEqual(calls, [], "never sends t3-files.open");
    assert.deepEqual(launched, []);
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

  await check("URLs preview on Enter, open in browser on o, and reject Neovim", () => {
    const { mod, calls, launched } = make();
    const { cx } = makeCx();
    const url = { ...row, path: null, isUrl: true, url: "https://example.com/report?lang=pt#summary" };
    let previewed = null;
    mod.openPreview = (r) => { previewed = r; };
    assert.equal(mod.act("enter", url, cx), true);
    assert.equal(previewed, url);
    assert.equal(mod.act("o", url, cx), true);
    assert.deepEqual(launched, [zen(url.url)]);
    assert.deepEqual(calls, []);
    assert.equal(mod.act("e", url, cx), false);
    assert.equal(mod.act("e", { ...row, isImg: true }, cx), false);
  });

  // Every way a page leaves the panel, with what `open` gets for it.
  const PAGE = "/Users/u/out/Report.HTML", LINK = "https://example.com/a", MOVED = "https://example.com/b", NOTE = "http://localhost:61726/s/1";
  const t0 = new Proxy({}, { get: () => "#808080" });
  const byId = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? byId(c, id), null);
  const link = { ...row, path: null, isUrl: true, url: LINK, name: "a" }, page = { ...row, path: PAGE, name: "Report.HTML" };
  const previewing = (mod, r, st, nav = "") => {
    mod.state = {};
    Object.assign(mod, { previewItem: r, previewOn: null, previewState: { mode: "preview", ...st }, bNav: { url: nav, title: "" }, externalDomains: [], splitView: () => false, previewNav: () => null, browserViewport: () => element() });
  };
  const button = async (mod) => { const b = byId(mod.previewView(t0), "m-p-ext"); assert.ok(b, "the preview has an open button"); await b.ops.on_click({}, {}); };
  const files = (node) => async (mod) => { const { cx, tasks } = makeCx(); mod.init({}, cx); tasks.length = 0; mod.state = {}; mod.browser.runAction("open", node, cx); await Promise.all(tasks); };
  const pages = {
    "openExternally, web link": [[LINK], (mod) => mod.openExternally(LINK)],
    "openExternally, file URL": [["file:///a/b%20c.html#x"], (mod) => mod.openExternally("file:///a/b%20c.html#x")],
    "o on a link": [[LINK], (mod) => mod.act("o", link, {})],
    "o on an HTML file": [["--", PAGE], (mod) => { mod.state = {}; mod.act("o", page, {}); }],
    "o in a link preview": [[LINK], (mod) => { previewing(mod, link, { kind: "url" }); mod.key("o", {}); }],
    "o in an HTML preview": [["--", PAGE], (mod) => { previewing(mod, page, { kind: "html" }); mod.key("o", {}); }],
    "button on a link preview, at the page it moved to": [[MOVED], (mod) => { previewing(mod, link, { kind: "url" }, MOVED); return button(mod); }],
    "button on a link preview showing no web page": [[LINK], (mod) => { previewing(mod, link, { kind: "url" }, "about:blank"); return button(mod); }],
    "button on a listed site's preview": [[LINK], (mod) => { previewing(mod, link, { kind: "url", external: true }); return button(mod); }],
    "button on an HTML preview": [["--", PAGE], (mod) => { previewing(mod, page, { kind: "html" }); return button(mod); }],
    "button on a Plannotator preview": [[NOTE], (mod) => { previewing(mod, page, { kind: "plannotator", plannotator: { url: NOTE } }); return button(mod); }],
    "Files tab, link": [[LINK], files({ id: "l", kind: "url", url: LINK, name: "a" })],
    "Files tab, HTML file": [["--", "/a/b.htm"], files({ id: "h", kind: "file", path: "/a/b.htm", name: "b.htm" })],
  };
  const opensOf = (launched) => launched.filter((l) => l.command.endsWith("open"));
  const settleOpens = () => new Promise((done) => setImmediate(done));

  await check("every page opens in Zen Browser first, and only there when Zen takes it", async () => {
    for (const [name, [args, go]] of Object.entries(pages)) {
      const { mod, launched, notices } = make();
      await go(mod);
      await settleOpens();
      assert.deepEqual(opensOf(launched), [zen(...args)], name);
      assert.deepEqual(notices, [], name);
    }
  });

  await check("without Zen, or when it fails, every page falls back to plain open; one notice if that fails too", async () => {
    for (const [name, [args, go]] of Object.entries(pages)) {
      for (const how of ["exits non-zero", "rejects", "both fail"]) {
        const { mod, launched, notices } = make({ result: (command, a) => {
          if (command !== "/usr/bin/open" || (a[0] !== "-b" && how !== "both fail")) return { code: 0, stdout: "", stderr: "" };
          if (how === "rejects") return Promise.reject(new Error("spawn failed"));
          return { code: 1, stdout: "", stderr: "Unable to find application" };
        } });
        await go(mod);
        await settleOpens();
        assert.deepEqual(opensOf(launched), [zen(...args), opened(...args)], `${name}: Zen ${how}`);
        assert.equal(notices.length, how === "both fail" ? 1 : 0, `${name}: Zen ${how}`);
      }
    }
  });

  await check("files that aren't HTML keep their default app, and unsafe URLs never reach open", async () => {
    for (const path of ["/a/x.pdf", "/a/x.png", "/a/x.md", "/a/x.html.txt", "/a/html", "/a/page.html/notes.md"]) {
      const { mod, launched } = make();
      await mod.openDefault(path, null);
      await files({ id: "f", kind: "file", path, name: "f" })(mod);
      assert.deepEqual(opensOf(launched), [opened("--", path), opened("--", path)], path);
    }
    const { mod, launched } = make();
    for (const url of ["javascript:alert(1)", "javascript:alert(1)//https://x.com/a.html", "file:///Applications/Calculator.app", "file:///a/run.command", "file:///a/run.command?x.html", "-a", "", null]) assert.equal(mod.openExternally(url), null, String(url));
    assert.deepEqual(launched, []);
  });

  await check("inspector offers Preview, Annotate, Neovim, Default app, and Copy path — with Herdr Files and Diff removed", () => {
    const { mod } = make();
    mod.externalDomains = model.DEFAULT_EXTERNAL_DOMAINS.slice();
    const detail = { isHeader: false, isUrl: false, isImg: false, isM: true, kind: "M", name: "draft.txt", path: FILE };
    const labels = texts(mod.inspector({ detail, cur: row }, {}));
    assert.deepEqual(
      labels.filter((s) => ["Herdr Files", "Preview", "Annotate", "Neovim", "Default app", "Open", "Reveal"].includes(s)),
      ["Preview", "Annotate", "Neovim", "Default app"],
    );
    assert.ok(labels.includes("Copy path"));
    assert.equal(labels.includes("Herdr Files"), false);
    assert.equal(labels.includes("Diff"), false);
    assert.equal(mod.act("d", { ...row, kind: "M" }, {}), false);
    const extUrl = { ...row, path: null, isUrl: true, url: "https://github.com/o/r" };
    const urlLabels = texts(mod.inspector({ detail: { ...detail, isUrl: true, isM: false }, cur: extUrl }, {}));
    assert.deepEqual(
      urlLabels.filter((s) => ["Herdr Files", "Preview", "Annotate", "Neovim", "Default app", "Open", "Reveal"].includes(s)),
      ["Open", "Default app"],
    );
  });

  await check("Files view adopts shared FileBrowser: renders badges/timestamps, Preview Enter default, Annotate a, no Herdr Files, and no view-switch collision", async () => {
    const { mod, launched } = make({
      readText: async () => "# Spec\n\nBody text",
      result: (_cmd, args) => args.includes("start")
        ? { code: 0, stdout: JSON.stringify({ ok: true, id: "fb1", pid: 777, url: "http://localhost:55999", stateFile: "/tmp/fb1.json" }), stderr: "" }
        : { code: 0, stdout: "/usr/local/bin/node", stderr: "" },
    });
    const { cx, tasks } = makeCx();
    mod.init({}, cx);
    tasks.length = 0; // ignore init's background nextCommand() loop
    mod.browserOpen = () => {};
    mod.browserPause = () => {};
    const now = Date.UTC(2026, 11, 14, 15, 0, 0);
    const cwd = "/Users/u/dev/app";
    const data = {
      cwd,
      home: "/Users/u",
      now,
      roots: { wt: { label: "app", tag: "workspace" } },
      turns: [{ id: "t1", ts: now - 3600000, time: "14:00", label: "edit", full: "edit" }],
      entries: [
        { fk: `${cwd}/src/index.js`, path: `${cwd}/src/index.js`, name: "index.js", dir: "src", root: "wt", kind: "M", isUrl: false, img: false, ts: now - 5 * 60000, turn: "t1", line: 10 },
        { fk: `${cwd}/src/index.js`, path: `${cwd}/src/index.js`, name: "index.js", dir: "src", root: "wt", kind: "R", isUrl: false, img: false, ts: now - 10 * 60000, turn: "t1" },
        { fk: `${cwd}/docs/plan.md`, path: `${cwd}/docs/plan.md`, name: "plan.md", dir: "docs", root: "wt", kind: "R", isUrl: false, img: false, ts: now - 60 * 60000, turn: "t1" },
        { fk: `${cwd}/shot.png`, path: `${cwd}/shot.png`, name: "shot.png", dir: "", root: "wt", kind: "S", isUrl: false, img: true, ts: now - 2 * 60000, turn: "t1" },
      ],
    };
    mod.show("t9", { session: { key: "s1", agent: "pi", title: "Pi", cwd }, data, time: "14:00" }, cx);
    mod.setView("files", cx);

    // Expand the workspace root folder via Vim `l` and move to first file via `j`.
    assert.equal(mod.browser.key("l", cx), true, "l unfolds workspace root");
    assert.equal(mod.browser.key("j", cx), true, "j moves to first file");
    assert.equal(mod.browser.selectedNode()?.name, "index.js");

    const rendered = mod.render(cx);
    const words = texts(rendered);
    // Badges, repeat counts, and relative timestamps render in Files rows.
    assert.ok(words.includes("M"), `expected M badge in ${JSON.stringify(words)}`);
    assert.ok(words.includes("R"), `expected R badge in ${JSON.stringify(words)}`);
    assert.ok(words.includes("$"), `expected $ badge in ${JSON.stringify(words)}`);
    assert.ok(words.includes("×2 · 5m"), `expected repeat count + age in ${JSON.stringify(words)}`);
    assert.ok(words.includes("1h"), `expected relative timestamp in ${JSON.stringify(words)}`);
    // Action bar has Preview (default), Annotate, Neovim, Default app, Copy path — NO Herdr Files.
    assert.ok(words.includes("Preview"), "Preview action visible");
    assert.ok(words.includes("Annotate"), "Annotate action visible");
    assert.ok(words.includes("Neovim"), "Neovim action visible");
    assert.ok(words.includes("Default app"), "Default app action visible");
    assert.ok(words.includes("Copy path"), "Copy path action visible");
    assert.equal(words.includes("Herdr Files"), false, "Herdr Files must never render");

    // Enter opens split preview, f expands it, esc closes it.
    assert.equal(mod.browser.key("enter", cx), true);
    assert.equal(mod.browser.isPreviewOpen(), true);
    assert.equal(mod.browser.isExpanded(), false);
    assert.equal(mod.browser.key("f", cx), true);
    assert.equal(mod.browser.isExpanded(), true);
    assert.equal(mod.browser.key("escape", cx), true);
    assert.equal(mod.browser.isPreviewOpen(), false);

    // Move to shot.png (non-annotatable): pressing `a` MUST NOT switch to Artifacts!
    mod.browser.key("j", cx); // plan.md
    mod.browser.key("j", cx); // shot.png
    assert.equal(mod.browser.selectedNode()?.name, "shot.png");
    assert.equal(mod.browser.key("a", cx), false, "a on image does nothing");
    assert.equal(mod.ui.view, "files", "a never switches to Artifacts");

    // Move back to plan.md and press `a`: runs detached fb/plannotator-session.mjs and stays in Files view!
    mod.browser.key("k", cx);
    assert.equal(mod.browser.selectedNode()?.name, "plan.md");
    assert.equal(mod.browser.key("a", cx), true, "a starts Plannotator on markdown");
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.equal(mod.ui.view, "files", "Annotate stays in Files view");
    assert.equal(mod.previewState?.kind, "plannotator");
    const fbStart = launched.find((c) => c.args.includes("start"));
    assert.ok(fbStart && fbStart.args[0].endsWith("/fb/plannotator-session.mjs"), "uses shared fb/plannotator-session.mjs");
    mod.closePreview(cx);
    assert.equal(mod.browser.isPreviewOpen(), false);

    // Header view switcher puts Artifacts first (1), Turns second (2), Files third (3).
    const collectIds = (node, out = []) => {
      if (!node || typeof node !== "object") return out;
      if (node.ops?.id && /^m-btn-(artifacts|turn|files)$/.test(node.ops.id)) {
        out.push({ id: node.ops.id, label: node.ops.accessibility_label, text: texts(node).join("") });
      }
      for (const c of node.kids ?? []) collectIds(c, out);
      return out;
    };
    assert.deepEqual(collectIds(rendered), [
      { id: "m-btn-artifacts", label: "Cards (1)", text: "Cards" },
      { id: "m-btn-turn", label: "Turns (2)", text: "Turns" },
      { id: "m-btn-files", label: "Files (3)", text: "Files" },
    ], "the Session switcher is Cards (1), Turns (2), Files (3)");

    // 1/2/3 (plus t/f/r) switch views cleanly from Files, Turns, and Artifacts without colliding with `a` (Annotate).
    assert.equal(mod.browser.key("1", cx), true, "1 switches to Artifacts from Files");
    assert.equal(mod.ui.view, "artifacts");
    assert.equal(mod.key("2", cx), true, "2 switches to Turns");
    assert.equal(mod.ui.view, "turn");
    // In Turns view, pressing `a` on an image row does NOT switch to Artifacts.
    mod.ui = { ...mod.ui, opened: { t1: true }, sel: `t1|${cwd}/shot.png` };
    assert.equal(mod.key("a", cx), false, "a on image in Turns does not switch views");
    assert.equal(mod.ui.view, "turn");
    assert.equal(mod.key("3", cx), true, "3 switches back to Files");
    assert.equal(mod.ui.view, "files");
    assert.equal(mod.browser.key("t", cx), true, "t switches to Turns from Files");
    assert.equal(mod.ui.view, "turn");
    assert.equal(mod.key("r", cx), true, "r switches to Files");
    assert.equal(mod.ui.view, "files");
    assert.equal(mod.browser.key("r", cx), true, "r works in Files browser handler too");
    assert.equal(mod.ui.view, "files");
    assert.equal(mod.browser.key("f", cx), true, "f stays Files in browser handler");
    assert.equal(mod.ui.view, "files");
    assert.equal(mod.browser.key("2", cx), true, "2 switches to Turns from Files");
    assert.equal(mod.ui.view, "turn");
    assert.equal(mod.key("f", cx), true, "f switches to Files from Turns");
    assert.equal(mod.ui.view, "files");
  });

  await check("in the Session scope a fresh terminal opens on Cards, refreshes keep the chosen tab, and switching sessions resets to Artifacts", async () => {
    const { mod, launched } = make();
    const { cx, tasks } = makeCx();
    mod.init({}, cx);
    tasks.length = 0; // ignore init's background nextCommand() loop
    assert.equal(mod.scope, "project", "the panel opens on the Project scope");
    mod.setScope("session", cx);
    assert.equal(mod.ui.view, "artifacts", "freshUI defaults to Cards");
    assert.equal(model.buildView({ turns: [], entries: [] }).view, "artifacts", "buildView defaults to Artifacts");
    const now = Date.UTC(2026, 11, 14, 15, 0, 0);
    const cwd = "/Users/u/dev/app";
    const data = {
      cwd, home: "/Users/u", now,
      roots: { wt: { label: "app", tag: "workspace" } },
      turns: [{ id: "t1", ts: now - 60000, time: "14:59", label: "work", full: "work" }],
      entries: [{ fk: `${cwd}/notes.md`, path: `${cwd}/notes.md`, name: "notes.md", dir: "", root: "wt", kind: "M", isUrl: false, img: false, ts: now - 1000, turn: "t1", line: 1 }],
    };
    let cachedViews = 0;
    const cache = mod.cacheArtifacts.bind(mod);
    mod.cacheArtifacts = (v, c) => { cachedViews++; assert.equal(v.view, "artifacts"); return cache(v, c); };
    mod.show("t1", { session: { key: "s1", agent: "pi", title: "Pi", cwd }, data, time: "14:59" }, cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.equal(mod.view().view, "artifacts");
    assert.ok(cachedViews >= 1, "cacheArtifacts runs on the first show");
    assert.ok(launched.some((l) => l.command === "sh" && l.args.includes(`${cwd}/notes.md`)), "first show reads the card excerpt");
    // Refreshing the same session keeps the tab the user picked.
    mod.setView("turn", cx);
    mod.setFilter("notes", cx);
    mod.show("t1", { session: { key: "s1", agent: "pi", title: "Pi", cwd }, data, time: "14:59" }, cx);
    assert.equal(mod.ui.view, "turn", "same-session refresh keeps the chosen tab");
    assert.equal(mod.ui.q, "notes", "same-session refresh keeps the filter");
    // Switching to a different terminal/session resets to freshUI() (Artifacts) instead of carrying over Turns/Files.
    mod.show("t2", { session: { key: "s2", agent: "pi", title: "Pi", cwd }, data, time: "14:59" }, cx);
    assert.equal(mod.ui.view, "artifacts", "different terminal/session starts on Artifacts");
    assert.equal(mod.ui.q, "", "different terminal/session clears the filter");
    mod.setView("files", cx);
    mod.show("t3", { session: { key: "s3", agent: "pi", title: "Pi", cwd }, data, time: "14:59" }, cx);
    assert.equal(mod.ui.view, "artifacts", "switching from Files to another terminal resets to Artifacts");
  });

  await check("Files view FileBrowser runs Neovim (e), Default app (o), Copy path (y), external URL open, filter clear + Esc to terminal", async () => {
    const { mod, calls, launched } = make();
    const { cx, tasks, clipboard } = makeCx();
    mod.init({}, cx);
    tasks.length = 0;
    mod.lastPane = "p-agent";
    mod.browserOpen = () => {};
    mod.browserPause = () => {};
    const now = Date.UTC(2026, 11, 14, 15, 0, 0);
    const cwd = "/Users/u/dev/app";
    const data = {
      cwd,
      home: "/Users/u",
      now,
      roots: { wt: { label: "app", tag: "workspace" } },
      turns: [{ id: "t1", ts: now - 60000, time: "14:59", label: "work", full: "work" }],
      entries: [
        { fk: `${cwd}/app.js`, path: `${cwd}/app.js`, name: "app.js", dir: "", root: "wt", kind: "M", isUrl: false, img: false, ts: now - 1000, turn: "t1", line: 7 },
        { fk: "url:https://github.com/o/r", url: "https://github.com/o/r", name: "github.com", dir: "/o/r", root: "urls", kind: "T", isUrl: true, img: false, ts: now - 2000, turn: "t1" },
      ],
    };
    mod.show("t9", { session: { key: "s2", agent: "pi", title: "Pi", cwd }, data, time: "14:59" }, cx);
    mod.setView("files", cx);
    mod.browser.key("l", cx); // open workspace
    mod.browser.key("j", cx); // app.js

    assert.equal(mod.browser.key("e", cx), true);
    assert.equal(mod.browser.key("o", cx), true);
    assert.equal(mod.browser.key("y", cx), true);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.deepEqual(calls[0], ["pane.split", { direction: "right", pane: "p-agent", argv: ["nvim", "+7", "--", `${cwd}/app.js`] }]);
    // A fresh terminal opens on Artifacts, so its excerpt reads (sh -c head) come before the Default app launch.
    assert.deepEqual(launched.find((l) => l.command === "/usr/bin/open"), { command: "/usr/bin/open", args: ["--", `${cwd}/app.js`] });
    assert.deepEqual(clipboard, [`${cwd}/app.js`]);

    // External sign-in URL in Links opens externally and never stays stuck in preview.
    mod.browser.key("j", cx); // Links folder
    mod.browser.key("l", cx); // unfold Links
    mod.browser.key("j", cx); // github.com
    assert.equal(mod.browser.selectedNode()?.url, "https://github.com/o/r");
    assert.equal(mod.browser.key("enter", cx), true);
    assert.equal(mod.browser.isPreviewOpen(), false, "external URL does not stay in preview");
    assert.deepEqual(launched.at(-1), zen("https://github.com/o/r"));

    // Esc clears filter first, then returns to tracked terminal pane.
    mod.browser.state = { ...mod.browser.state, query: "app" };
    mod.browser.rebuildRows();
    assert.equal(mod.browser.key("escape", cx), true);
    assert.equal(mod.browser.state.query, "");
    assert.equal(mod.browser.key("escape", cx), true);
    assert.deepEqual(calls.at(-1), ["pane.focus", { pane: "p-agent" }]);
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

  await check("a long Artifacts grid builds a window of cards, grows when scrolled, and holds the selected card", () => {
    const { mod } = make();
    const t = new Proxy({}, { get: () => "#808080" });
    Object.assign(mod, { panelWidth: 420, artRows: 12, ui: { view: "artifacts", q: "", opened: {} }, state: { data: null }, externalDomains: [], excerpts: new Map(), htmlTitles: new Map(), qlThumbs: new Map(), pdfPages: new Map() });
    const items = Array.from({ length: 300 }, (_, i) => ({ id: `a${i}`, name: `n${i}.md`, path: `/r/n${i}.md`, previewKind: "markdown", age: "1m" }));
    const v = (selId) => ({ view: "artifacts", empty: false, rows: items, category: "all", counts: {}, selId, sections: [{ id: "today", label: "Today", items }] });
    const ids = (node) => !node || typeof node !== "object" ? [] : [...(node.ops?.id ? [node.ops.id] : []), ...(node.kids || []).flatMap(ids)];
    const cards = (tree) => ids(tree).filter((id) => /^m-art-a\d+$/.test(id));
    assert.equal(cards(mod.artifactsGrid(v(null), t)).length, 24, "12 rows of 2 cards");
    assert.ok(texts(mod.artifactsGrid(v(null), t)).includes("276 more\u2026"));
    assert.ok(cards(mod.artifactsGrid(v("a201"), t)).includes("m-art-a201"), "the selected card is drawn");
    assert.equal(mod.artWindow(v(null)).length, 24, "thumbnails are made for the window");
    let notified = 0;
    mod.artScroll = { offset: () => ({ y: 900 }), viewport_size: () => ({ height: 600 }), content_size: () => ({ height: 2000 }) };
    mod.growArtWindow({ notify() { notified++; } });
    assert.equal(mod.artRows, 24);
    assert.equal(notified, 1);
  });

  await check("card text is read in one shell per batch, and pictures already in the shared cache are reused", async () => {
    const lookups = [];
    const { mod, launched } = make({ result: (cmd, args) => {
      const sc = args?.[1] ?? "";
      if (/# EXCERPTS/.test(sc)) return { code: 0, stdout: "\x1e0\x1f# One\n\x1e2\x1f# Three\n", stderr: "" };
      if (/# THUMB_LOOKUP/.test(sc)) { lookups.push(plain(args.slice(3))); return { code: 0, stdout: "hit\tabc.png\nmiss\tdef.png\n", stderr: "" }; }
      return { code: 0, stdout: "ok", stderr: "" };
    } });
    Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), closed: false, cacheId: "c", cacheSerial: 0, state: {} });
    const md = ["one", "two", "three"].map((n) => ({ path: `/r/${n}.md`, name: `${n}.md`, previewKind: "markdown" }));
    const pics = [{ path: "/r/a.png", previewKind: "image" }, { path: "/r/b.png", previewKind: "image" }];
    mod.view = () => ({ view: "artifacts", rows: [...md, ...pics] });
    const made = [];
    mod.generateImageCover = async (p) => { made.push(p); return `cache/mentions/c-cover-1.png`; };
    const tasks = [];
    const cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); } };
    mod.cacheArtifacts(mod.view(), cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.equal(launched.filter((c) => /# EXCERPTS/.test(c.args?.[1] ?? "")).length, 1, "one read for three cards");
    assert.ok(mod.excerpts.get("/r/one.md") && mod.excerpts.get("/r/three.md"));
    assert.equal(mod.excerpts.get("/r/two.md"), null, "an unreadable file keeps its tried-once mark");
    assert.deepEqual(lookups, [["/app/cache/mentions/thumbs", "image", "/r/a.png", "image", "/r/b.png"]]);
    assert.equal(mod.qlThumbs.get("/r/a.png"), "cache/mentions/thumbs/abc.png", "a hit is drawn without making it");
    assert.deepEqual(made, ["/r/b.png"], "only the miss is made");
    assert.equal(mod.qlThumbs.get("/r/b.png"), "cache/mentions/thumbs/def.png", "and stored under its shared name");
  });

  await check("a kept link picture is drawn without shooting the link again, and a new one is stored under its shared name", async () => {
    const urls = ["https://a.test/", "https://b.test/"], names = ["0", "1"].map((c) => `link-${c.repeat(32)}.png`);
    const { mod } = make({ result: (cmd, args) => /# LINK_LOOKUP/.test(args?.[1] ?? "")
      ? { code: 0, stdout: `hit\t${names[0]}\nmiss\t${names[1]}\n`, stderr: "" } : { code: 0, stdout: "ok", stderr: "" } });
    Object.assign(mod, { externalDomains: [], qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), closed: false, cacheId: "c", cacheSerial: 0, state: {} });
    mod.view = () => ({ view: "artifacts", rows: urls.map((url) => ({ url, previewKind: "url", isUrl: true })) });
    const shot = [];
    mod.generateLinkShot = async (u) => { shot.push(u); return "cache/one.png"; };
    const { cx, tasks } = makeCx();
    mod.cacheArtifacts(mod.view(), cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    assert.deepEqual(shot, [urls[1]]);
    assert.deepEqual(urls.map((u) => mod.qlThumbs.get(u)), names.map((n) => `cache/mentions/thumbs/${n}`));
  });

  await check("links share one Chrome, a dead link isn't tried twice, one the batch never reached is, and a kept picture isn't shot", async () => {
    const urls = ["https://a.test/", "https://b.test/", "https://c.test/", "https://d.test/"], name = `link-${"0".repeat(32)}.png`;
    const { mod, launched } = make({ result: (cmd, args) => {
      if (/# LINK_LOOKUP/.test(args?.[1] ?? "")) return { code: 0, stdout: `hit\t${name}\nmiss\t\nmiss\t\nmiss\t\n`, stderr: "" };
      if (args?.includes("--shots")) return { code: 0, stdout: "fail 1\nok 0\n", stderr: "" };
      return { code: 0, stdout: "ok", stderr: "" };
    } });
    Object.assign(mod, { externalDomains: [], qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), closed: false, cacheId: "c", cacheSerial: 0, state: {} });
    mod.view = () => ({ view: "artifacts", rows: urls.map((url) => ({ url, previewKind: "url", isUrl: true })) });
    const single = [];
    mod.generateLinkShot = async (u) => { single.push(u); return "cache/one.png"; };
    const { cx, tasks } = makeCx();
    mod.cacheArtifacts(mod.view(), cx);
    for (let i = 0; i < tasks.length; i++) await tasks[i];
    const batches = launched.filter((c) => c.args.includes("--shots"));
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].args.filter((a) => /^https:/.test(a)), urls.slice(1), "the kept one isn't asked for");
    assert.equal(mod.qlThumbs.get(urls[0]), `cache/mentions/thumbs/${name}`);
    assert.match(mod.qlThumbs.get(urls[1]), /^cache\/mentions\/c-web-\d+\.png$/);
    assert.equal(mod.qlThumbs.get(urls[2]), null);
    assert.deepEqual(single, [urls[3]]);
  });

  await check("a batch's picture is drawn when its file appears, before the slowest page is done, and closing stops the asking", async () => {
    let finish, asked = 0;
    const { mod } = make({ exists: async (p) => { asked++; return p.endsWith("/c-web-1.png"); }, result: (cmd, args) => args?.includes("--shots")
      ? new Promise((r) => { finish = () => r({ code: 0, stdout: "ok 0\nfail 1\n", stderr: "" }); }) : { code: 0, stdout: "ok", stderr: "" } });
    Object.assign(mod, { externalDomains: [], qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), closed: false, cacheId: "c", cacheSerial: 0, state: {} });
    const rows = ["https://a.test/", "https://b.test/"].map((url) => ({ url, previewKind: "url", isUrl: true }));
    mod.view = () => ({ view: "artifacts", rows });
    const tasks = [], timers = [];
    const cx = { notify() {}, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); }, timer: { after(_ms, fn) { timers.push(fn); } } };
    const turn = () => new Promise((r) => setImmediate(r));
    mod.cacheArtifacts(mod.view(), cx);
    while (!finish) await turn();
    timers.shift()(cx); await turn();
    assert.equal(mod.qlThumbs.get(rows[0].url), "cache/mentions/c-web-1.png", "drawn while the batch still runs");
    assert.equal(mod.qlThumbs.has(rows[1].url), false);
    mod.closed = true;
    const before = asked;
    timers.shift()(cx); await turn();
    assert.equal(asked, before);
    assert.equal(timers.length, 0);
    finish();
    for (let i = 0; i < tasks.length; i++) await tasks[i];
  });

  await check("cards fill their box: pictures are cropped to the card shape and laid over it like object-fit cover", async () => {
    const { mod, launched } = make({ result: { code: 0, stdout: "  pixelWidth: 960\n  pixelHeight: 960\n", stderr: "" } });
    assert.equal(await mod.coverCrop("/cache/p.png", "top"), true);
    const sipsCall = launched.find((c) => c.command === "sips");
    assert.deepEqual(sipsCall.args, ["--resampleWidth", String(model.THUMB_W), "-c", String(model.THUMB_H), String(model.THUMB_W), "--cropOffset", "1", "0", "/cache/p.png", "--out", "/cache/p.png"]);
    // The drawn picture covers the box (at least as wide and tall), from its top left, in every grid width.
    for (const w of [300, 420, 619, 700, 1000]) {
      mod.panelWidth = w;
      const cols = w >= 880 ? 4 : w >= 620 ? 3 : 2;
      const real = (w - 20 - (cols - 1) * 8) / cols - 14;
      for (const bw of [real - 12, real, real + 12]) {
        const { left, top, w: iw, h: ih } = mod.coverImage("cache/p.png", "top").ops;
        assert.ok(left === 0 && iw >= bw && top === 0 && ih >= 112, `panel ${w}, box ${bw}: ${JSON.stringify({ left, iw, ih })}`);
        assert.ok(Math.abs(iw / ih - model.THUMB_W / model.THUMB_H) < 0.02, "no distortion");
      }
    }
    const c = mod.coverImage("cache/p.png", "center").ops;
    assert.ok(c.top <= 0 && c.left < 0);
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

  await check("an emoji across index 119-120 of a code line draws: every string on the card converts to UTF-8", () => {
    const { mod } = make();
    Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), panelWidth: 420 });
    const t = new Proxy({}, { get: () => "#808080" });
    const line = "x".repeat(119) + "\u{1F451} end";
    for (const name of ["crown.js", "crown.md", "crown.csv", "crown.txt"]) {
      const r = { path: `/r/${name}`, name, previewKind: "text", typeLabel: "File" };
      mod.excerpts.set(r.path, model.textFace(name, line));
      const drawn = texts(mod.artifactThumb(r, t));
      assert.ok(drawn.some((s) => s.startsWith("xxx")), `${name} draws its text`);
      for (const s of drawn) assert.doesNotThrow(() => encodeURIComponent(s), name); // throws on a lone surrogate, as Herdr does
    }
  });

  await check("half an emoji escaped in a browser message never reaches the view", async () => {
    const { mod } = make();
    const got = [];
    mod.onBrowserMsg = (m) => got.push(m);
    const chunks = [new TextEncoder().encode('{"t":"nav","title":"page \\ud83d"}\n')];
    const sock = { read: async () => chunks.shift() ?? null, close() {} };
    mod.bSock = sock;
    await mod.browserReadLoop(sock, { notify() {} });
    assert.equal(got[0]?.title, "page \uFFFD");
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
    const lookups = launched.filter((c) => /# LINK_LOOKUP/.test(c.args[1] ?? "")), opens = () => launched.filter((c) => !lookups.includes(c));
    assert.deepEqual(lookups.map((c) => c.args.slice(4)), [[open.url]], "a listed site isn't even looked up in the picture cache");
    assert.deepEqual(opens(), [zen(pr.url), zen(jira.url)]);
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
    assert.equal(opens().length, 2, "only http(s) goes to open");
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

  await check("remote files: previews pull a bounded copy through hc on the linked machine, and Open in app opens that copy", async () => {
    const { mod, launched } = make({ result: { code: 0, stdout: "ok", stderr: "" } });
    mod.cacheId = "v1";
    mod.remoteCopies = new Map();
    mod.state = { machine: "jetson-nano", home: "/home/remote" };
    const src = "/home/remote/dev/shot one.png";
    const copy = await mod.localCopy(src);
    assert.ok(copy.endsWith("-shot_one.png") && copy.includes("/v1-remote/jetson-nano/"), copy);
    const pull = launched[0];
    assert.equal(pull.command, "sh");
    assert.match(pull.args[1], /exec --on "\$1" head -c "\$3" -- "\$2"/);
    assert.deepEqual(pull.args.slice(3), ["jetson-nano", src, String(8 * 1024 * 1024), copy], "literal argv, 8 MB cap");
    await mod.localCopy(src);
    assert.equal(launched.length, 1, "copied once");
    await mod.openDefault(src);
    assert.deepEqual(launched[1], { command: "/usr/bin/open", args: ["--", copy] });
    // A linked machine's HTML page is copied here, then goes to Zen.
    const web = make({ result: { code: 0, stdout: "ok", stderr: "" } });
    Object.assign(web.mod, { cacheId: "v1", remoteCopies: new Map(), state: { machine: "jetson-nano", home: "/home/remote" } });
    await web.mod.openDefault("/home/remote/report.html");
    assert.deepEqual(web.launched[1], zen("--", await web.mod.localCopy("/home/remote/report.html")));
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
    assert.ok(texts(mod.remoteBadge(t)).includes("remote: jetson-nano"));
    mod.state = {};
    assert.equal(mod.remoteBadge(t), null);
    assert.equal(await mod.localCopy("/x"), "/x", "a local session uses the file itself");
  });

  await check("a failed remote pull is not cached, so the next look tries again", async () => {
    const { mod, launched } = make({ result: { code: 1, stdout: "", stderr: "" } });
    Object.assign(mod, { cacheId: "v1", remoteCopies: new Map(), state: { machine: "jetson-nano" } });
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


  await check("preview Prev/Next: Left/Right and [/] step same-kind items in Artifacts and Files; controls show position; Up/Down stay free", async () => {
    const { mod } = make({ readText: async () => "# doc" });
    const { cx, tasks } = makeCx();
    mod.init({}, cx);
    tasks.length = 0;
    Object.assign(mod, { browserOpen() {}, browserPause() {}, ensureCachedImage: async (p) => { mod.cached.set(p, `/cache${p}`); return `/cache${p}`; }, generateQuickLook: async () => null });
    const now = Date.UTC(2026, 11, 14, 15, 0, 0), cwd = "/Users/u/dev/app";
    const e = (name, min) => ({ fk: `${cwd}/${name}`, path: `${cwd}/${name}`, name, dir: "", root: "wt", kind: "R", isUrl: false, img: name.endsWith(".png"), ts: now - min * 60000, turn: "t1" });
    const data = {
      cwd, home: "/Users/u", now, roots: { wt: { label: "app", tag: "workspace" } },
      turns: [{ id: "t1", ts: now - 3600000, time: "14:00", label: "work", full: "work" }],
      entries: [e("a.png", 1), e("notes.md", 2), e("b.png", 3), e("page.html", 4), e("c.png", 5)],
    };
    mod.show("t9", { session: { key: "s3", agent: "pi", title: "Pi", cwd }, data, time: "14:00" }, cx);
    const t = new Proxy({}, { get: () => "#808080" });
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);

    // Artifacts, All: an image steps only through images.
    mod.setView("artifacts", cx);
    mod.openPreview(mod.view().rows.find((r) => r.name === "a.png"), cx);
    await Promise.all(tasks.splice(0));
    assert.deepEqual(plain(mod.previewNav().items.map((x) => x.name)), ["a.png", "b.png", "c.png"]);
    let tree = mod.previewView(t);
    assert.deepEqual(texts(find(tree, "m-p-pos")), ["1 / 3"], "top bar shows position");
    assert.ok(find(tree, "m-p-pill"), "image preview shows the bottom Prev/Next pill");
    assert.equal(find(tree, "m-p-prev").ops.on_click, undefined, "Prev is disabled at the first item");
    assert.equal(mod.key("left", cx), true);
    assert.equal(mod.previewItem.name, "a.png", "left at the first item stays put");
    assert.equal(mod.key("right", cx), true);
    assert.equal(mod.previewItem.name, "b.png", "right skips notes.md");
    assert.equal(mod.key("]", cx), true);
    assert.equal(mod.previewItem.name, "c.png", "] skips page.html");
    assert.equal(mod.ui.selFile, `${cwd}/c.png`, "Back lands on the item you stepped to");
    assert.equal(mod.key("[", cx), true);
    assert.equal(mod.previewItem.name, "b.png");
    assert.equal(mod.key("up", cx), false, "up is left to scrolling");
    assert.equal(mod.key("down", cx), false, "down is left to scrolling");

    // A lone document: no controls at all.
    mod.openPreview(mod.view().rows.find((r) => r.name === "notes.md"), cx);
    await Promise.all(tasks.splice(0));
    assert.equal(mod.previewNav().total, 1);
    tree = mod.previewView(t);
    assert.ok(!find(tree, "m-p-pos") && !find(tree, "m-p-next") && !find(tree, "m-p-pill"), "hidden with one item");
    mod.closePreview(cx);

    // Files with a `png` filter: Left/Right step the visible same-kind files in tree order.
    mod.setView("files", cx);
    mod.browser.state = { ...mod.browser.state, query: "png" };
    mod.browser.rebuildRows();
    const first = mod.browser.rows.find((r) => !r.isFolder);
    mod.browser.openPreview(first.node, cx);
    await Promise.all(tasks.splice(0));
    assert.equal(mod.previewItem?.name, first.node.name, "Mentions draws the Files preview");
    const order = mod.previewNav().items.map((x) => x.name);
    assert.equal(order.length, 3);
    assert.equal(mod.browser.key("right", cx), true);
    assert.equal(mod.browser.state.preview.id, mod.previewItem.id, "browser preview follows");
    assert.equal(mod.previewItem.name, order[1]);
    assert.equal(mod.browser.state.sel, mod.previewItem.id, "tree selection follows");
    assert.equal(mod.browser.key("left", cx), true);
    assert.equal(mod.previewItem.name, order[0]);
    assert.ok(find(mod.render(cx), "m-p-pos"), "Files preview shows the position too");
    assert.equal(mod.browser.key("escape", cx), true);
    assert.equal(mod.browser.isPreviewOpen(), false);
    assert.equal(mod.previewItem, null);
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
      assert.ok(src.includes(`id("${id}")`) || src.includes(`field(t, "${id}"`), `${id} drawn`);
    }
    assert.match(src, /on_mouse_down\("left", \(_e, cx\) => \{ this\.filterInput\.focus\(\); cx\.stop_propagation\(\); \}\)/);
    assert.match(src, /on_mouse_down\("left", \(e, cx\) => \{ if \(this\.bDialog\) return; this\.browserFocus\.focus\(\);[^\n]*cx\.stop_propagation\(\); \}\)/);
    assert.match(src, /id\("m-settings-backdrop"\)[^\n]*\n\s*\.on_mouse_down\("left", \(_e, cx\) => cx\.stop_propagation\(\)\)/);
  });

  await check("the shared controls keep Mentions' clicks: view tabs, settings, filter, preview bar, settings dialog", () => {
    const { mod } = make({ overlay: true });
    const t = new Proxy({}, { get: () => "#808080" }), cx = { notify() {}, stop_propagation() {} };
    const find = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? find(c, id), null);
    const did = [], log = (name) => (...a) => { did.push(typeof a[0] === "string" ? `${name}:${a[0]}` : name); };
    Object.assign(mod, { ui: { view: "artifacts", q: "x" }, state: {}, listFocus: { focus() {} }, filterInput: fakeInput(), domainInput: fakeInput(),
      setView: log("view"), openSettings: log("settings"), back: log("back"), setFilter: log("filter"), closePreview: log("close"), togglePreviewSource: log("source"),
      closeSettings: log("cancel"), saveSettings: log("save"), addSettingsDomain: log("add") });
    const press = (tree, id) => { const el = find(tree, id); assert.ok(el, `${id} drawn`); el.ops.on_click({}, cx); };
    const head = mod.header({ view: "artifacts", count: 1 }, t);
    for (const id of ["m-btn-turn", "m-btn-files", "m-settings-btn", "m-close", "m-filter-clear"]) press(head, id);
    assert.deepEqual(did.splice(0), ["view:turn", "view:files", "settings", "back", "filter:"]);
    Object.assign(mod, { previewItem: { name: "a.md", path: "/a.md" }, previewState: { kind: "markdown", mode: "preview", text: "# A" }, bNav: {} });
    const bar = mod.previewView(t);
    press(bar, "m-preview-back"); press(bar, "m-p-mode");
    assert.deepEqual(did.splice(0), ["close", "source"]);
    mod.settingsDlg = { list: ["a.com", "b.com"], hint: "" };
    const box = mod.settingsBox(t);
    for (const id of ["m-settings-close", "m-settings-add", "m-settings-cancel", "m-settings-save", "m-set-rm-0"]) press(box, id);
    assert.deepEqual(did, ["cancel", "add", "cancel", "save"]);
    assert.deepEqual(plain(mod.settingsDlg.list), ["b.com"]);
    mod.settingsDlg = { ...mod.settingsDlg, saving: true };
    assert.equal(find(mod.settingsBox(t), "m-settings-save").ops.on_click, undefined, "Save is off while saving");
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

  // Mentions' own code, the vendored starter and the real runner, with a fake `plannotator` and a fake `hc` that records
  // what the agent would get. A temp HOME puts both first on the runner's PATH, so nothing real is ever sent.
  async function annotateRun({ machine = null, file, press, decision = "annotated", copyFails = false, duringCopy = () => {} }) {
    const { spawn } = require("node:child_process");
    const root = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mentions-ann-")));
    try {
      const homeDir = path.join(root, "Users", "macuser"), bin = path.join(homeDir, ".local", "bin"), appDir = path.join(homeDir, ".config", "herdr-app");
      const sentFile = path.join(root, "sent.json"), ranFile = path.join(root, "ran.json");
      fs.mkdirSync(bin, { recursive: true });
      fs.mkdirSync(path.join(appDir, "mods"), { recursive: true });
      fs.symlinkSync(__dirname, path.join(appDir, "mods", "mentions"));
      const script = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs = require("fs"), a = process.argv.slice(2);\n${body}`, { mode: 0o755 });
      script("hc", `fs.writeFileSync(${JSON.stringify(sentFile)}, JSON.stringify(a));`);
      // Plannotator names the file it opened in its record and in the text, as the real one does for edits and images.
      script("plannotator", `const target = a[a.indexOf("annotate") + 1];
fs.writeFileSync(${JSON.stringify(ranFile)}, JSON.stringify(a));
process.stderr.write("ready: http://localhost:55999\\n");
const message = ${JSON.stringify(decision)} === "annotated" ? "# File Feedback\\n\\nSee " + target + " and file://" + target + "\\n[image] ${homeDir}/.plannotator/shot.png\\n\\nFix line 4" : "";
setTimeout(() => process.stdout.write(JSON.stringify({ decision: ${JSON.stringify(decision)}, message, target })), 400);`);
      const localFile = machine ? file : path.join(homeDir, "dev", file);
      if (!machine) { fs.mkdirSync(path.dirname(localFile), { recursive: true }); fs.writeFileSync(localFile, "# doc"); }

      const env = { ...process.env, HOME: homeDir };
      const { mod, launched, notices } = make({ appDir, result: (cmd, args) => {
        if (args?.some?.((x) => String(x).endsWith("plannotator-session.mjs"))) {
          return new Promise((done) => {
            const p = spawn(process.execPath, args, { env });
            let stdout = "", stderr = "";
            p.stdout.on("data", (c) => { stdout += c; });
            p.stderr.on("data", (c) => { stderr += c; });
            p.on("close", (code) => done({ code, stdout, stderr }));
          });
        }
        if (/exec --on "\$1" head -c/.test(args?.[1] ?? "")) {
          duringCopy(mod);
          if (copyFails) return { code: 1, stdout: "", stderr: "" };
          fs.mkdirSync(path.dirname(args[6]), { recursive: true });
          fs.writeFileSync(args[6], "# doc");
          return { code: 0, stdout: "ok", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      } });
      const { cx, tasks } = makeCx();
      mod.init({}, cx);
      tasks.length = 0;
      Object.assign(mod, { browserOpen() {}, browserPause() {}, cacheArtifacts() {} });
      const now = Date.UTC(2026, 11, 14, 15, 0, 0), cwd = path.dirname(localFile);
      const data = {
        cwd, home: machine ? "/home/remote" : homeDir, now, roots: { wt: { label: "app", tag: "workspace" } },
        turns: [{ id: "t1", ts: now - 60000, time: "14:59", label: "work", full: "work" }],
        entries: [{ fk: localFile, path: localFile, name: path.basename(localFile), dir: "", root: "wt", kind: "M", isUrl: false, img: false, ts: now - 1000, turn: "t1", line: 1 }],
      };
      const terminal = machine ? `${machine}/t9` : "t9";
      mod.show(terminal, { session: { key: "s1", agent: "pi", title: "Pi", cwd, on: machine, home: data.home }, data, time: "14:59" }, cx);
      press(mod, cx);
      for (let i = 0; i < tasks.length; i++) await tasks[i];
      const stateDir = path.join(appDir, "data", "fb-plannotator");
      const start = launched.find((c) => c.args?.includes?.("start"));
      let state = null;
      for (let i = 0; start && i < 200 && state?.status !== "done"; i++) {
        await new Promise((done) => setTimeout(done, 25));
        const f = (fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : []).find((x) => x.endsWith(".json"));
        if (f) state = JSON.parse(fs.readFileSync(path.join(stateDir, f), "utf8"));
      }
      const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
      return { sent: read(sentFile), ran: read(ranFile), start, state, notices, terminal, localFile, homeDir, appDir, preview: mod.previewState };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  // The two ways into an annotation: Mentions' own `a` (cards, turns, preview) and the Files tree through its adapter.
  const entryPoints = {
    "Artifacts": (mod, cx) => { mod.setView("artifacts", cx); assert.equal(mod.act("a", mod.view().rows.find((r) => r.path), cx), true); },
    "Files": (mod, cx) => { mod.setView("files", cx); mod.browser.key("l", cx); mod.browser.key("j", cx); assert.equal(mod.browser.key("a", cx), true); },
  };
  const labelArgs = (start) => start.args.filter((x) => String(x).startsWith("--feedback-label"));

  for (const [name, press] of Object.entries(entryPoints)) {
    await check(`${name}: a remote agent gets the file's own name and nothing about this Mac`, async () => {
      const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/my plan.md", press });
      assert.equal(r.state?.sent, true);
      assert.deepEqual(r.sent.slice(0, 2), ["send", "jetson-nano/t9"]);
      assert.equal(r.sent.length, 3);
      assert.match(r.sent[2], /^# File Feedback\n\nFile: my plan\.md\n/);
      assert.match(r.sent[2], /Fix line 4/);
      const payload = JSON.stringify(r.sent);
      for (const leak of [r.homeDir, r.appDir, "macuser", "/Users/", "herdr-app", "cache/mentions", "-remote", "my_plan.md", require("node:os").homedir(), require("node:os").userInfo().username]) {
        assert.ok(!payload.includes(leak), `payload has ${leak}: ${payload}`);
      }
      const opened = r.ran[r.ran.indexOf("annotate") + 1];
      assert.ok(opened.startsWith(`${r.appDir}/cache/mentions/`), "Plannotator still opens the copy, never the label");
    });

    await check(`${name}: an unsafe remote name is left out, never replaced by the copy's path`, async () => {
      const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/bad\u0007name.md", press });
      assert.deepEqual(labelArgs(r.start), ["--feedback-label="]);
      assert.equal(r.state?.sent, true);
      assert.ok(!/^(File|Folder|Files|URL): /m.test(r.sent[2]), r.sent[2]);
      assert.ok(!/macuser|cache\/mentions|bad.name/.test(JSON.stringify(r.sent)), JSON.stringify(r.sent));
    });

    await check(`${name}: with no copy, nothing is annotated and the remote path is never opened here`, async () => {
      const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press, copyFails: true });
      assert.equal(r.start, undefined);
      assert.equal(r.sent, null);
      assert.match(r.preview.error, /no longer on disk/);
    });

    await check(`${name}: a local file has no label and the agent still gets its full path`, async () => {
      const r = await annotateRun({ file: "plan.md", press });
      assert.deepEqual(labelArgs(r.start), []);
      assert.equal(r.start.args[r.start.args.indexOf("--cwd") + 1], path.dirname(r.localFile));
      assert.deepEqual(r.sent, ["send", "t9", `# File Feedback\n\nFile: ${r.localFile}\n\nSee ${r.localFile} and file://${r.localFile}\n[image] ${r.homeDir}/.plannotator/shot.png\n\nFix line 4`]);
    });
  }

  await check("a session that drops while the copy is made stays remote", async () => {
    const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press: entryPoints.Artifacts,
      duringCopy: (mod) => { mod.state = { terminal: "jetson-nano/t9", error: "gone" }; } });
    assert.deepEqual(labelArgs(r.start), ["--feedback-label=plan.md"]);
    assert.ok(!r.start.args.includes("--cwd"));
    assert.ok(!/macuser/.test(JSON.stringify(r.sent)));
  });

  // An open preview stays when a refresh fails, so the file and the agent can end up on different machines.
  const previewThenFail = (terminal) => (mod, cx) => {
    mod.openPreview(mod.view().rows.find((x) => x.path), cx);
    mod.refreshFailed(terminal, new Error("unreachable"), cx);
    assert.equal(mod.machine(), null);
    assert.equal(mod.key("a", cx), true);
  };
  await check("a remote preview is still remote after a failed refresh, whichever terminal failed", async () => {
    for (const terminal of ["jetson-nano/t9", "t3"]) {
      const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press: previewThenFail(terminal) });
      assert.deepEqual(labelArgs(r.start), ["--feedback-label=plan.md"]);
      assert.ok(r.ran[r.ran.indexOf("annotate") + 1].startsWith(`${r.appDir}/cache/mentions/`), "opens the copy, not the remote path here");
      assert.equal(r.sent[1], terminal);
      assert.ok(!/macuser|cache\/mentions/.test(JSON.stringify(r.sent)), JSON.stringify(r.sent));
    }
  });

  await check("a local file sent to a remote agent opens here and is named without its path", async () => {
    const r = await annotateRun({ file: "plan.md", press: previewThenFail("jetson-nano/t9") });
    assert.equal(r.ran[r.ran.indexOf("annotate") + 1], r.localFile, "the file itself, not pulled from the other machine");
    assert.deepEqual(labelArgs(r.start), ["--feedback-label=plan.md"]);
    assert.ok(!r.start.args.includes("--cwd"));
    assert.equal(r.sent[1], "jetson-nano/t9");
    assert.match(r.sent[2], /^# File Feedback\n\nFile: plan\.md\n/);
    assert.ok(!/macuser|\/Users\//.test(JSON.stringify(r.sent)), JSON.stringify(r.sent));
  });

  await check("closing or approving a remote annotation sends the agent nothing", async () => {
    for (const decision of ["dismissed", "approved"]) {
      const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press: entryPoints.Artifacts, decision });
      assert.equal(r.state?.decision, decision);
      assert.equal(r.state.shouldSend, false);
      assert.equal(r.sent, null);
    }
  });

  await check("a URL keeps its address for every agent; a remote one gets no path attached to the notes", async () => {
    const url = "https://example.com/docs", press = (mod, cx) => mod.openPlannotator({ id: "u", isUrl: true, url, name: "docs", previewKind: "url" }, cx);
    const far = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press });
    assert.deepEqual(labelArgs(far.start), ["--feedback-label="]);
    assert.equal(far.ran[far.ran.indexOf("annotate") + 1], url);
    assert.match(far.sent[2], /^# File Feedback\n\nURL: https:\/\/example\.com\/docs\n/);
    assert.ok(!/macuser|\.plannotator/.test(JSON.stringify(far.sent)), JSON.stringify(far.sent));
    const near = await annotateRun({ file: "plan.md", press });
    assert.deepEqual(labelArgs(near.start), []);
    assert.ok(near.sent[2].includes(`${near.homeDir}/.plannotator/shot.png`), "a local agent can still open the image");
  });

  // ---- Project scope ----
  const T = new Proxy({}, { get: () => "#808080" });
  const findId = (node, id) => !node || typeof node !== "object" ? null : node.ops?.id === id ? node : (node.kids || []).reduce((f, c) => f ?? findId(c, id), null);
  const rec = (n, o = {}) => ({ id: `art_0000000${n}`, project: "app", title: `Doc ${n}`, kind: "report", source: "file", path: `/none/doc${n}.md`, relPath: null, url: null,
    previewMode: "markdown", exists: true, bytes: 1, tags: [], summary: null, pinned: false, cardId: null, taskId: null, author: null, sessionId: null,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: `2026-12-0${n}T00:00:00Z`, ...o });
  const indexText = (...artifacts) => JSON.stringify({ schemaVersion: 1, project: "app", updatedAt: "2026-12-01T00:00:00Z", artifacts });
  const settle = async (tasks) => { for (let i = 0; i < tasks.length; i++) await tasks[i]; tasks.length = 0; };

  // A real ~/.projects in a temp home, read by the mod's real shell scripts; `nexus` is recorded and answered by `nexus`.
  let failStamps = false; // the disk check can't run
  async function projectView(files, fn, { nexus = () => ({ code: 0, stdout: "{}", stderr: "" }), terminal = "t1", labels = { project: "app" } } = {}) {
    const homeDir = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "artifacts-")));
    const at = { terminal, labels };
    const write = (slug, body) => {
      const dir = path.join(homeDir, ".projects", slug, "artifacts");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "..", "project.json"), JSON.stringify({ slug, name: slug.toUpperCase(), folders: [{ path: `${homeDir}/dev/${slug}` }] }));
      if (body != null) fs.writeFileSync(path.join(dir, "index.json"), body);
    };
    try {
      for (const [slug, body] of Object.entries(files)) write(slug, body);
      const ran = [], reads = [];
      const h = make({ homeDir, focus: () => ({ terminal: at.terminal, pane: "p1" }), terms: () => [{ address: at.terminal, labels: at.labels, cwd: "/elsewhere" }],
        result: (cmd, args) => {
          if (cmd === "nexus") { ran.push(plain(args)); return nexus(args, { write, homeDir }); }
          if (cmd === "sh" && /# (READ_PROJECTS|DISK_STAMPS|EXCERPTS)/.test(args[1])) {
            if (failStamps && args[1].includes("# DISK_STAMPS")) return { code: 1, stdout: "", stderr: "" };
            const r = require("node:child_process").spawnSync("sh", args, { encoding: "utf8" });
            return { code: r.status, stdout: r.stdout, stderr: r.stderr };
          }
          if (cmd === "perl") {
            reads.push(plain(args.slice(4)));
            const r = require("node:child_process").spawnSync("perl", args, { encoding: "utf8" });
            return { code: r.status, stdout: r.stdout, stderr: r.stderr };
          }
          return { code: 0, stdout: "", stderr: "" };
        } });
      const { cx, tasks } = makeCx();
      h.mod.refresh = () => {};
      h.mod.init({}, cx);
      tasks.shift(); // refreshProject's read; the command loop below it never ends
      const reload = async () => { tasks.length = 0; h.mod.readingProject = false; h.mod.refreshProject(cx); await settle(tasks); };
      await reload();
      await fn({ ...h, cx, tasks, ran, reads, write, at, homeDir, reload, names: () => plain(h.mod.projectView().rows.map((r) => r.name)) });
    } finally { fs.rmSync(homeDir, { recursive: true, force: true }); }
  }

  await check("Project is the default scope and lists the focused project's index, with missing files marked from the disk", async () => {
    await projectView({ app: indexText(rec(1), rec(2, { pinned: true, tags: ["perf"], cardId: "crd_01ABCDEFGHIJ" })), other: indexText(rec(3)) }, async ({ mod, cx, names }) => {
      assert.equal(mod.scope, "project");
      assert.deepEqual(names(), ["Doc 2", "Doc 1"]);
      const words = texts(mod.render(cx));
      for (const w of ["Artifacts", "Project", "Session", "APP", "Report", "#perf", "Missing file", "crd…EFGHIJ"]) assert.ok(words.includes(w), `${w} in ${JSON.stringify(words)}`);
      assert.ok(!words.some((w) => /Mentions/.test(w)), "no visible Mentions");
      assert.ok(!words.includes("Open"), "a missing file offers no Open");
      assert.ok(words.includes("Remove") && words.includes("Unpin"));
      assert.equal(mod.act("enter", mod.projectView().cur, cx), true);
      assert.equal(mod.previewItem, null, "and Enter opens nothing");
    });
  });

  const allIds = (node) => !node || typeof node !== "object" ? [] : [...(node.ops?.id ? [node.ops.id] : []), ...(node.kids || []).flatMap(allIds)];

  await check("Project opens on Cards; v and the switch change to List and back, keeping the filters and the selection", async () => {
    await projectView({ app: indexText(rec(1), rec(2, { kind: "spec", tags: ["perf"] }), rec(3, { kind: "spec", summary: "Sync queue" })) }, async ({ mod, cx, names }) => {
      const cards = () => allIds(mod.render(cx)).filter((id) => /^m-card-app\|art_\d+$/.test(id)), rows = () => allIds(mod.render(cx)).filter((id) => /^m-saved-app/.test(id));
      assert.deepEqual([mod.projectLayout, cards().length, rows().length], ["cards", 3, 0]);
      mod.setProjectUI({ kind: "spec" }, cx);
      mod.key("j", cx);
      const sel = mod.projectView().selId, before = names();
      assert.equal(mod.key("v", cx), true);
      assert.deepEqual([mod.projectLayout, cards().length, rows().length], ["list", 0, 2]);
      assert.deepEqual([mod.projectView().selId, names()], [sel, before]);
      findId(mod.render(cx), "m-layout-cards").ops.on_click({}, cx);
      assert.deepEqual([mod.projectLayout, cards().length], ["cards", 2]);
      for (const layout of ["cards", "list"]) {
        mod.setProjectLayout(layout, cx);
        const seen = [{ kind: "all" }, { kind: "spec" }, { kind: "all", tag: "perf" }, { tag: null, q: "sync" }, { q: "", pinned: true }].map((ui) => { mod.setProjectUI(ui, cx); return [names(), layout === "cards" ? cards().length : rows().length]; });
        assert.deepEqual(seen, [[["Doc 3", "Doc 2", "Doc 1"], 3], [["Doc 3", "Doc 2"], 2], [["Doc 2"], 1], [["Doc 3"], 1], [[], 0]], layout);
        mod.setProjectUI({ pinned: false }, cx);
      }
      mod.setScope("session", cx);
      assert.equal(mod.key("v", cx), false, "v is the Project scope's own");
    });
  });

  await check("Search reads files only once there is a query, then shows the matching line in Cards, List and Calendar", async () => {
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "inside-")), page = path.join(dir, "page.html"), notes = path.join(dir, "notes.md");
    fs.writeFileSync(page, "<h1>Hello</h1><script>function computeRetryDelay(n) { return n; }</script>");
    fs.writeFileSync(notes, "Plain notes");
    try {
      await projectView({ app: indexText(rec(1, { path: page, previewMode: "browser" }), rec(2, { path: notes, title: "computeRetryDelay notes" }), rec(3, { path: null, url: "https://example.com/a", source: "url" })) }, async ({ mod, cx, tasks, names, reads, reload }) => {
        mod.cacheArtifacts = () => {};
        cx.sleep = async () => {};
        const lines = () => allIds(mod.render(cx)).filter((id) => /^m-match-/.test(id));
        mod.render(cx); await settle(tasks); await reload(); mod.render(cx); await settle(tasks);
        assert.deepEqual([reads, lines()], [[], []], "no search, no reading");
        mod.setProjectUI({ q: "computeRetry" }, cx);
        assert.deepEqual(names(), ["computeRetryDelay notes"], "the record answers at once");
        await settle(tasks); // with no render: a covered window draws none
        assert.deepEqual(names(), ["computeRetryDelay notes", "Doc 1"]);
        assert.equal(reads.flat().length, 2);
        for (const layout of ["cards", "list", "calendar"]) {
          mod.setProjectLayout(layout, cx);
          if (layout === "calendar") mod.setCalendar({ month: "2026-12", pick: null }, cx);
          assert.ok(lines().length && lines().every((id) => id === "m-match-app|art_00000001"), layout);
          assert.ok(texts(mod.render(cx)).includes("computeRetry"), layout);
        }
        for (const q of ["computeRetryD", "hello", "computeRetryDelay"]) { mod.setProjectUI({ q }, cx); mod.render(cx); await settle(tasks); }
        assert.equal(reads.flat().length, 2, "typing on reads nothing again");
        mod.setProjectUI({ q: "" }, cx);
        assert.deepEqual(lines(), []);
        fs.writeFileSync(page, "<p>rewritten entirely</p>");
        mod.setProjectUI({ q: "rewritten" }, cx);
        await settle(tasks); mod.render(cx); await settle(tasks);
        assert.deepEqual([names(), reads.flat().length], [["Doc 1"], 3], "a new search sees a changed file");
      });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await check("v goes Cards, List, Calendar and round again; c opens the Calendar; the filters and the selection stay", async () => {
    await projectView({ app: indexText(rec(1), rec(2, { kind: "spec" }), rec(3, { kind: "spec" })) }, async ({ mod, cx }) => {
      mod.cacheArtifacts = () => {};
      const seen = [mod.projectLayout], drawn = () => allIds(mod.render(cx));
      mod.setProjectUI({ kind: "spec" }, cx);
      mod.key("j", cx);
      const sel = mod.projectView().selId;
      for (let i = 0; i < 3; i++) { mod.key("v", cx); seen.push(mod.projectLayout); mod.render(cx); }
      assert.deepEqual(seen, ["cards", "list", "calendar", "cards"]);
      assert.deepEqual([mod.projectView().selId, mod.pui.kind], [sel, "spec"]);
      assert.ok(!drawn().includes("m-cal-month"));
      mod.key("c", cx);
      assert.equal(mod.projectLayout, "calendar");
      assert.ok(drawn().includes("m-cal-month") && drawn().includes("m-cal-prev"));
      assert.ok(!drawn().some((id) => /^m-(card|saved)-app/.test(id)));
      findId(mod.render(cx), "m-layout-list").ops.on_click({}, cx);
      assert.ok(!drawn().includes("m-cal-month") && drawn().includes("m-project-list"));
      mod.setScope("session", cx);
      assert.equal(mod.key("c", cx), false, "c is the Project scope's own");
    });
  });

  await check("Calendar: a day and a week filter and let go, months turn, folds open, and the artifact keys still act", async () => {
    const day = (n, o = {}) => ({ createdAt: `2026-12-${n}T12:00:00Z`, updatedAt: `2026-12-${n}T12:00:00Z`, ...o });
    await projectView({ app: indexText(rec(1, day("08")), rec(2, day("09", { title: "Scout 01 a", cardId: "crd_01ABCDEFGHIJ" })), rec(3, day("09", { title: "Scout 02 b", cardId: "crd_01ABCDEFGHIJ", createdAt: "2026-12-09T13:00:00Z", updatedAt: "2026-12-09T13:00:00Z" })), rec(4, day("22")), rec(5, { createdAt: "", updatedAt: "soon" })) }, async ({ mod, cx }) => {
      mod.setProjectLayout("calendar", cx);
      mod.setCalendar({ month: "2026-12" }, cx);
      const press = (id) => { const el = findId(mod.render(cx), id); assert.ok(el, `${id} drawn`); el.ops.on_click({}, cx); };
      const count = () => mod.calendarView().cal.count, words = () => texts(mod.render(cx));
      assert.equal(count(), 4);
      assert.ok(words().includes("1 undated") && words().includes("December 2026"));
      press("m-cal-2026-12-09");
      assert.equal(count(), 2);
      press("m-cal-2026-W50");
      assert.equal(count(), 3);
      press("m-cal-2026-W50");
      assert.deepEqual([count(), mod.cal.pick], [4, null]);
      press("m-cal-2026-12-09");
      press("m-cal-2026-12-09");
      assert.equal(count(), 4);
      press("m-cal-next");
      assert.equal(mod.calendarView().cal.month, "2027-01");
      assert.ok(words().includes("Nothing in January 2027"), JSON.stringify(words()));
      press("m-cal-latest");
      assert.deepEqual([mod.cal.month, mod.cal.pick, count()], ["2026-12", "2026-12-22", 1]);
      mod.key("<", cx);
      assert.equal(mod.calendarView().cal.month, "2026-11");
      press("m-cal-today");
      assert.equal(mod.cal.pick, calendar.dayOf(Date.now()));
      mod.setCalendar({ month: "2026-12", pick: "2026-12-09" }, cx);
      const v = mod.calendarView();
      assert.deepEqual([v.entry.type, v.cur], ["bundle", null], "the keyboard starts on the bundle, which has no actions");
      assert.ok(!words().includes("Annotate") && !words().includes("Remove"));
      mod.key("enter", cx);
      mod.key("j", cx);
      const did = [];
      Object.assign(mod, { openPreview: (r) => did.push(r.name), openPlannotator: (r) => did.push(`a ${r.name}`), togglePin: (r) => did.push(`p ${r.name}`), removeArtifact: (r) => did.push(`x ${r.name}`) });
      const on = mod.calendarView().cur;
      on.gone = false;
      for (const k of ["enter", "a", "p", "x"]) assert.equal(mod.key(k, cx), true, k);
      assert.deepEqual(did, ["Scout 02 b", "a Scout 02 b", "p Scout 02 b", "x Scout 02 b"]);
      assert.deepEqual(plain(mod.shownRows().map((r) => r.name)), ["Scout 02 b", "Scout 01 a"], "Prev and Next walk what the Calendar shows");
      mod.command("calendar:2026-12-08", cx);
      assert.deepEqual([mod.cal.pick, count()], ["2026-12-08", 1], "a script names a day as a click picks it");
      mod.command("calendar:2026-W50", cx);
      assert.equal(count(), 3);
      press("m-cal-section:created");
      assert.equal(mod.calendarView().cal.entries.length, 1);
    });
  });

  await check("Calendar split: resize, fold, select, filter, empty, missing and Back", async () => {
    const day = { createdAt: "2026-12-09", updatedAt: "2026-12-09" };
    await projectView({ app: indexText(rec(1, { ...day, title: "Solo", path: __filename }), rec(2, { ...day, title: "Lost", kind: "spec" }),
      rec(3, { ...day, title: "Scout 01 a" }), rec(4, { ...day, title: "Scout 02 b" })) }, async ({ mod, cx, tasks }) => {
      const timers = [];
      cx.timer.after = (ms, fn) => timers.push({ ms, fn });
      const draw = () => {
        mod.render(cx);
        timers.splice(0).forEach(({ fn }) => fn(cx));
        return mod.render(cx);
      };
      const resize = (width) => mod.render(cx).ops.on_size_change({ width }, cx);
      const press = (id) => findId(mod.render(cx), id).ops.on_click({}, cx);
      mod.setProjectLayout("calendar", cx); mod.setCalendar({ month: "2026-12", pick: "2026-12-09" }, cx);
      resize(899);
      assert.equal(mod.previewItem, null);
      resize(900);
      const tree = draw();
      assert.equal(findId(tree, "m-split-rail").ops.w, 392);
      assert.ok(findId(tree, "m-split-detail"));
      assert.ok(!findId(tree, "m-preview-back"));
      const first = mod.calendarView().cal.entries.find((e) => e.row);
      assert.equal(mod.previewItem.id, first.row.id);
      assert.equal(findId(tree, `m-cal-${first.id}`).ops.aria_selected, true);
      const bundle = mod.calendarView().cal.entries.find((e) => e.type === "bundle");
      const initial = mod.previewSeq;
      press(`m-cal-${bundle.id}`);
      draw();
      assert.equal(mod.previewSeq, initial);
      const child = mod.calendarView().cal.entries.find((e) => e.parentId === bundle.id);
      press(`m-cal-${child.id}`);
      assert.equal(mod.previewItem.id, child.row.id);
      press(`m-cal-${bundle.id}`);
      draw();
      assert.equal(mod.previewItem.id, child.row.id, "closing its own bundle leaves the preview up");
      mod.setProjectUI({ kind: "spec" }, cx);
      const missing = draw();
      assert.equal(mod.previewItem.name, "Lost");
      assert.ok(mod.previewState.error.includes("no longer on disk"));
      assert.ok(!findId(missing, "m-p-ext"));
      press("m-p-remove");
      assert.equal(mod.armed, mod.previewItem.id);
      mod.setProjectUI({ q: "nothing" }, cx);
      assert.ok(texts(draw()).includes("No artifact to preview"));
      assert.equal(mod.previewItem, null);
      mod.setProjectUI({ kind: "all", q: "Solo" }, cx);
      draw();
      await settle(tasks);
      assert.ok(findId(draw(), "m-preview-md"));
      resize(899);
      assert.equal(mod.previewItem, null);
      assert.equal(mod.cal.pick, "2026-12-09");
      press(`m-cal-${mod.calendarView().entry.id}`);
      assert.ok(findId(mod.render(cx), "m-preview-back"));
      resize(900);
      assert.ok(!findId(draw(), "m-preview-back"));
      mod.key("v", cx);
      assert.equal(mod.previewItem, null);
      assert.equal(mod.projectLayout, "cards");
    });
  });

  await check("Calendar split: a bundle-only day opens its first group, an empty day clears it", async () => {
    const day = { createdAt: "2026-12-09", updatedAt: "2026-12-09", cardId: "crd_together" };
    await projectView({ app: indexText(rec(1, day), rec(2, day)) }, async ({ mod, cx }) => {
      const timers = [];
      cx.timer.after = (_ms, fn) => timers.push(fn);
      mod.panelWidth = 900;
      mod.setProjectLayout("calendar", cx);
      const pick = (pick) => {
        mod.setCalendar({ month: "2026-12", pick }, cx);
        mod.render(cx);
        timers.splice(0).forEach((fn) => fn(cx));
      };
      pick("2026-12-09");
      assert.equal(mod.previewItem.id, mod.calendarView().cal.entries.find((e) => e.row).row.id);
      const seq = mod.previewSeq;
      pick("2026-W50");
      assert.equal(mod.previewSeq, seq);
      pick("2026-12-10");
      assert.equal(mod.previewItem, null);
    });
  });

  await check("Calendar split: the last web selection opens at measured size, external-only links wait for an explicit open", async () => {
    const link = (n, title, site) => rec(n, { title, kind: "link", path: null, url: `https://${site}/docs`, createdAt: "2026-12-09", updatedAt: "2026-12-09" });
    await projectView({ app: indexText(link(1, "One", "one.example"), link(2, "Two", "two.example"), link(3, "Sign in", "github.com")) }, async ({ mod, cx, tasks, launched }) => {
      const timers = [], sent = [];
      cx.timer.after = (ms, fn) => timers.push({ ms, fn });
      const flush = async () => { timers.splice(0).forEach(({ fn }) => fn(cx)); await settle(tasks); };
      mod.ensureBrowser = async () => true;
      mod.browserSend = (m) => sent.push(m);
      mod.panelWidth = 1400;
      mod.setProjectLayout("calendar", cx); mod.setCalendar({ month: "2026-12", pick: "2026-12-09" }, cx);
      mod.usingKeys = true;
      mod.render(cx);
      await flush();
      assert.equal(mod.previewItem.name, "One");
      mod.key("j", cx);
      mod.key("k", cx);
      mod.key("j", cx);
      const page = mod.render(cx);
      findId(page, "m-browser-view").ops.on_size_change({ width: 1008, height: 841 }, cx);
      await flush();
      assert.deepEqual(plain(sent.filter((m) => m.t === "open").map(({ url, size }) => [url, size])),
        [["https://two.example/docs", { w: 1008, h: 841, physW: 1008, physH: 841 }]]);
      assert.equal(mod.browserFocus.is_focused(), false);
      mod.key("j", cx);
      assert.ok(texts(mod.render(cx)).includes("This link opens in your browser"));
      assert.equal(launched.some(({ command }) => command.endsWith("open")), false);
      assert.equal(sent.at(-1).t, "pause");
      mod.key("1", cx);
      assert.equal(mod.previewItem, null);
    });
  });

  await check("List split: refreshes leave an unchanged page alone, even when the disk check fails; an edited file reloads", async () => {
    await projectView({ app: indexText() }, async ({ mod, cx, tasks, write, homeDir, reload }) => {
      const file = path.join(homeDir, "page.html"), timers = [], opened = [];
      fs.writeFileSync(file, "<p>one</p>");
      const index = (summary) => write("app", indexText(rec(1, { path: file, previewMode: "html", summary })));
      cx.timer.after = (_ms, fn) => timers.push(fn);
      Object.assign(mod, { ensureBrowser: async () => true, browserSend: (m) => { if (m.t === "open") opened.push(m.url); }, panelWidth: 1400 });
      const tick = async () => { mod.index.checkedAt = 0; await reload(); for (let i = 0; i < 3; i++) { mod.render(cx); timers.splice(0).forEach((fn) => fn(cx)); await settle(tasks); } };
      index("first");
      mod.setProjectLayout("list", cx);
      await tick();
      assert.deepEqual(plain(opened), [`file://${file}`]);
      await tick();
      index("only the index changed");
      await tick();
      assert.equal(opened.length, 1, "nothing changed on disk");
      const stamp = mod.index.artifacts[0].stamp;
      assert.ok(stamp);
      failStamps = true;
      try { index("the disk check fails"); await tick(); } finally { failStamps = false; }
      assert.equal(mod.index.artifacts[0].stamp, stamp);
      assert.equal(opened.length, 1, "a failed disk check isn't an edit");
      fs.writeFileSync(file, "<p>two, longer</p>");
      await tick();
      assert.equal(opened.length, 2, "an edit reloads it");
    });
  });

  await check("List and Calendar subtitles: no project in one project's list, its name among all; the board card only in the tooltip", async () => {
    const day = { createdAt: "2026-12-09", updatedAt: "2026-12-09", tags: ["perf"] };
    const files = { app: indexText(rec(1, { ...day, cardId: "crd_01ABCDEFGHIJ" })), other: indexText(rec(2, day)) };
    const tips = (node) => !node || typeof node !== "object" ? [] : [node.ops?.tooltip, ...(node.kids || []).flatMap(tips)].filter(Boolean);
    for (const [labels, want] of [[{ project: "app" }, ["Report \u00b7 #perf"]], [{}, ["Report \u00b7 APP \u00b7 #perf", "Report \u00b7 OTHER \u00b7 #perf"]]]) {
      await projectView(files, async ({ mod, cx }) => {
        mod.setCalendar({ month: "2026-12" }, cx);
        for (const [layout, width] of [["list", 420], ["list", 1400], ["calendar", 420]]) {
          mod.panelWidth = width;
          mod.setProjectLayout(layout, cx);
          const page = mod.projectList(mod.splitRows(), T);
          assert.deepEqual(plain(texts(page).filter((w) => w.startsWith("Report \u00b7"))).sort(), want, `${layout} ${width}`);
          assert.ok(!texts(page).some((w) => /crd/.test(w)), layout);
          assert.ok(tips(page).some((w) => w.endsWith("crd_01ABCDEFGHIJ")), layout);
        }
      }, { labels });
    }
  });

  await check("List split: rail, first artifact, click, hover actions, keys, filter, resize and layout switch", async () => {
    await projectView({ app: indexText(rec(1, { path: __filename }), rec(2, { kind: "spec" }), rec(3, { path: __filename })) }, async ({ mod, cx, tasks }) => {
      const timers = [];
      cx.timer.after = (ms, fn) => timers.push(fn);
      const draw = () => { mod.render(cx); timers.splice(0).forEach((fn) => fn(cx)); return mod.render(cx); };
      const resize = (width) => mod.render(cx).ops.on_size_change({ width }, cx), row = (n) => findId(mod.render(cx), `m-saved-app|art_0000000${n}`);
      const action = (n, key) => findId(mod.render(cx), `m-list-app|art_0000000${n}-${key}`);
      mod.setProjectLayout("list", cx);
      resize(899);
      assert.ok(!findId(draw(), "m-split-rail") && findId(draw(), "m-project-detail"));
      row(3).ops.on_click({ click_count: 1 }, cx);
      assert.equal(mod.previewItem, null, "narrow, one click only selects");
      resize(900);
      const tree = draw();
      assert.equal(findId(tree, "m-split-rail").ops.w, 392);
      assert.ok(findId(tree, "m-split-detail") && !findId(tree, "m-project-detail") && !findId(tree, "m-preview-back"));
      assert.equal(mod.previewItem.name, "Doc 3");
      row(1).ops.on_click({ click_count: 1 }, cx);
      assert.deepEqual([mod.previewItem.name, mod.projectView().selId], ["Doc 1", "app|art_00000001"]);

      assert.ok(!action(3, "p"), "nothing at rest");
      row(3).ops.on_hover(true, cx);
      assert.ok(action(3, "a") && action(3, "p") && action(3, "x"));
      action(3, "x").ops.on_click({}, cx);
      assert.deepEqual([mod.armed, mod.previewItem.name], ["app|art_00000003", "Doc 3"]);
      assert.ok(texts(row(3)).includes("Remove?"));
      mod.armed = null;

      mod.usingKeys = true;
      mod.key("j", cx);
      assert.deepEqual([mod.previewItem.name, mod.hoverCard], ["Doc 2", null]);
      mod.key("]", cx);
      mod.key("k", cx);
      mod.key("k", cx);
      assert.equal(mod.previewItem.name, "Doc 3");
      mod.key("]", cx);
      assert.equal(mod.previewItem.name, "Doc 1", "Next skips other kinds and stays in the list");
      mod.setProjectUI({ kind: "spec" }, cx);
      draw();
      assert.equal(mod.previewItem.name, "Doc 2", "a filter shows its first artifact");
      mod.setProjectUI({ q: "nothing" }, cx);
      assert.ok(texts(draw()).includes("No artifact to preview"));
      mod.setProjectUI({ kind: "all", q: "" }, cx);
      draw();
      await settle(tasks);

      const seq = mod.previewSeq;
      mod.setCalendar({ month: "2026-12" }, cx);
      mod.setProjectLayout("calendar", cx);
      draw();
      mod.setProjectLayout("list", cx);
      draw();
      assert.equal(mod.previewSeq, seq, "the same page stays up between List and Calendar");
      resize(899);
      assert.equal(mod.previewItem, null);
      row(1).ops.on_click({ click_count: 2 }, cx);
      assert.ok(findId(mod.render(cx), "m-preview-back"));
      mod.closePreview(cx);
      resize(900);
      draw();
      mod.setProjectLayout("cards", cx);
      assert.equal(mod.previewItem, null);
    });
  });

  await check("List split: held keys open only the last page, Enter goes into it and Escape comes back", async () => {
    const link = (n) => rec(n, { kind: "link", path: null, url: `https://site${n}.example/docs` });
    await projectView({ app: indexText(link(1), link(2), link(3)) }, async ({ mod, cx, tasks }) => {
      const timers = [], sent = [];
      cx.timer.after = (ms, fn) => timers.push({ ms, fn });
      const flush = async () => { const due = timers.splice(0); due.forEach(({ fn }) => fn(cx)); await settle(tasks); return due; };
      mod.ensureBrowser = async () => true;
      mod.browserSend = (x) => sent.push(x);
      mod.panelWidth = 1400;
      mod.setProjectLayout("list", cx);
      mod.usingKeys = true;
      mod.render(cx);
      await flush();
      mod.key("j", cx);
      mod.key("j", cx);
      findId(mod.render(cx), "m-browser-view").ops.on_size_change({ width: 1008, height: 841 }, cx);
      assert.ok(timers.some(({ ms }) => ms === 100));
      await flush();
      assert.deepEqual(plain(sent.filter((x) => x.t === "open").map((x) => [x.url, x.size.w])), [["https://site1.example/docs", 1008]]);
      assert.equal(mod.browserFocus.is_focused(), false, "the list keeps the keyboard");
      mod.key("enter", cx);
      assert.equal(mod.browserFocus.is_focused(), true);
      mod.browserKey({ key: "escape" }, cx);
      assert.deepEqual([mod.listFocus.is_focused(), mod.previewItem.name], [true, "Doc 1"]);
    });
  });

  await check("Calendar: at every width the month is above the list and capped, with no details bar", async () => {
    await projectView({ app: indexText(rec(1, { createdAt: "2026-12-08T12:00:00Z" })) }, async ({ mod, cx }) => {
      mod.setProjectLayout("calendar", cx);
      mod.setCalendar({ month: "2026-12" }, cx);
      const v = mod.calendarView();
      for (const w of [360, 420, 900]) {
        mod.panelWidth = w;
        const page = mod.calendarPage(v, T), at = (id) => page.kids.findIndex((k) => findId(k, id));
        assert.deepEqual([at("m-cal-month"), at("m-cal-period"), at("m-cal-list")], [0, 1, 2], `${w}`);
        assert.equal(findId(page, "m-cal-month").ops.max_w, 440);
        assert.ok(!findId(mod.render(cx), "m-project-detail"), "the lines carry their own actions");
      }
      mod.panelWidth = 420;
      mod.setProjectLayout("list", cx);
      assert.ok(findId(mod.render(cx), "m-project-detail"), "a narrow List keeps its bar");
    });
  });

  await check("Calendar: one click opens an artifact or folds a bundle; pointing at a line or keying to it shows its actions over the date", async () => {
    const day = { createdAt: "2026-12-09T12:00:00Z", updatedAt: "2026-12-09T12:00:00Z" };
    await projectView({ app: indexText(rec(1, { ...day, title: "Solo" }), rec(2, { ...day, title: "Scout 01 a" }), rec(3, { ...day, title: "Scout 02 b" })) }, async ({ mod, cx }) => {
      const did = [], later = [];
      cx.timer.after = (ms, fn) => later.push({ ms, fn });
      const tick = () => later.splice(0).forEach((x) => x.fn(cx));
      Object.assign(mod, { openPreview: (r) => did.push(r.name), openPlannotator: (r) => did.push(`a ${r.name}`), togglePin: (r) => did.push(`p ${r.name}`) });
      mod.setProjectLayout("calendar", cx);
      mod.setCalendar({ month: "2026-12", pick: "2026-12-09" }, cx);
      tick();
      const line = (title) => mod.calendarView().cal.entries.find((e) => e.title === title), draw = (e) => findId(mod.render(cx), `m-cal-${e.id}`);
      const inEntry = (e, key) => findId(mod.render(cx), `m-cal-${e.id}-${key}`);
      const bundle = mod.calendarView().cal.entries.find((e) => e.type === "bundle"), solo = line("Solo");
      draw(solo).ops.on_click({}, cx);
      assert.deepEqual(did, [], "a missing file opens nothing");
      for (const e of mod.index.artifacts) e.exists = true;
      mod.projectMemo = null;
      draw(solo).ops.on_click({ click_count: 1 }, cx);
      assert.deepEqual([did, mod.calendarView().selId], [["Solo"], solo.id], "a single click opens it");

      draw(bundle).ops.on_click({}, cx);
      const child = line("Scout 01 a"), growing = () => findId(mod.render(cx), `m-cal-in-${child.id}`);
      assert.ok(child, "the bundle opened");
      assert.deepEqual([growing().ops.h, growing().ops.opacity], [0, 0], "its lines start closed");
      later.splice(later.findIndex((x) => x.ms === 16), 1)[0].fn(cx);
      assert.deepEqual([growing().ops.h, growing().ops.opacity], [draw(child).ops.h, 1], "and grow to a line's own height");
      tick();
      assert.ok(!growing() && draw(child), "then stand on their own");
      draw(bundle).ops.on_click({}, cx);
      assert.ok(!line("Scout 01 a"), "a second click folds it");
      mod.usingKeys = true;
      mod.key("j", cx); mod.key("k", cx);
      mod.pickEntry(bundle, cx);
      mod.key("enter", cx);
      assert.ok(line("Scout 01 a") && !growing(), "keys never wait for motion");
      const gen = mod.calFade.gen;
      mod.key(">", cx); mod.key("<", cx);
      assert.equal(mod.calFade.gen, gen);
      mod.setCalendar({ month: "2026-12", pick: "2026-12-09" }, cx);

      mod.usingKeys = false;
      assert.ok(!inEntry(solo, "p"), "nothing at rest");
      draw(solo).ops.on_hover(true, cx);
      assert.ok(inEntry(solo, "a") && inEntry(solo, "p") && inEntry(solo, "x"));
      did.length = 0;
      inEntry(solo, "p").ops.on_click({}, cx);
      inEntry(solo, "a").ops.on_click({}, cx);
      assert.deepEqual(did, ["p Solo", "a Solo"], "an action never opens the line too");
      inEntry(solo, "x").ops.on_click({}, cx);
      draw(solo).ops.on_hover(false, cx);
      assert.ok(texts(draw(solo)).includes("Remove?") && !inEntry(solo, "p"), "an armed Remove stays until it is answered");
      mod.armed = null;
      assert.ok(!inEntry(solo, "p"));
      mod.usingKeys = true;
      mod.listFocus.focus();
      mod.pickEntry(solo, cx);
      assert.ok(inEntry(solo, "p"), "the line the keys are on shows them");
    });
  });

  await check("Audience: For me hides what agents hand each other in every layout, All marks it, and records without one are for me", async () => {
    const at = (n) => ({ title: ["", "Alpha", "Beta", "Gamma"][n], createdAt: "2026-12-09T12:00:00Z", updatedAt: `2026-12-09T12:00:0${n}Z` });
    await projectView({ app: indexText(rec(1, at(1)), rec(2, { ...at(2), audience: "user" }), rec(3, { ...at(3), audience: "internal", kind: "spec" })), quiet: indexText(rec(4, { audience: "internal" })) }, async ({ mod, cx, names, at: focus, reload }) => {
      mod.cacheArtifacts = () => {};
      const words = () => texts(mod.render(cx)), chips = () => words().filter((w) => w === "Internal").length, press = (id) => findId(mod.render(cx), id).ops.on_click({}, cx);
      assert.deepEqual(plain(mod.index.artifacts.map((a) => [a.title, a.audience])), [["Gamma", "internal"], ["Beta", "user"], ["Alpha", "user"]]);
      mod.setCalendar({ month: "2026-12" }, cx);
      for (const layout of ["cards", "list", "calendar"]) {
        mod.setProjectLayout(layout, cx);
        assert.deepEqual([names(), chips(), mod.projectView().counts.spec], [["Beta", "Alpha"], 0, 0], layout);
        press("m-audience-all");
        assert.deepEqual([names(), chips(), mod.projectView().counts.spec], [["Gamma", "Beta", "Alpha"], 1, 1], layout);
        mod.key("i", cx);
        assert.equal(mod.pui.audience, "user");
      }
      assert.ok(findId(mod.render(cx), "m-cal-month"));
      mod.setProjectUI({ kind: "spec" }, cx);
      assert.ok(words().includes("Nothing for you here") && words().includes("1 internal artifact is hidden."), JSON.stringify(words()));
      press("m-project-everyone");
      assert.deepEqual(names(), ["Gamma"]);
      mod.setProjectUI({ q: "zzz" }, cx);
      press("m-project-reset");
      assert.deepEqual([mod.pui.audience, names().length], ["all", 3], "clearing the filters keeps the audience");
      mod.setProjectUI({ audience: "user" }, cx);
      focus.labels = { project: "quiet" };
      await reload();
      assert.ok(words().includes("Nothing for you here"));
    });
  });

  await check("Press: this project's reports with everyone's editions in every layout, on the day they cover; a click previews one", async () => {
    const press = (n, name, o) => rec(n, { path: `/none/${name}.html`, previewMode: "browser", tags: ["press"], createdAt: "2026-12-24T06:45:00Z", updatedAt: "2026-12-24T06:45:00Z", ...o });
    const files = { app: indexText(rec(1), press(2, "2026-12-23", { title: "Daily" })), _journal: indexText(press(3, "front-page/2026-12-23", { title: "Everyone", tags: ["press", "front-page"], summary: "Headline" })),
      other: indexText(press(4, "other/2026-12-23", { title: "Theirs" }), rec(5, { title: "Private" })) };
    await projectView(files, async ({ mod, cx, names, at: focus, reload }) => {
      Object.assign(mod, { cacheArtifacts() {}, browserOpen() {}, browserPause() {} });
      const words = () => texts(mod.render(cx)), press = (id) => findId(mod.render(cx), id).ops.on_click({ click_count: 1 }, cx);
      assert.deepEqual(names().sort(), ["Daily", "Doc 1"], "All stays this project's own");
      press("m-kind-press");
      mod.setCalendar({ month: "2026-12", pick: "2026-12-23" }, cx);
      for (const layout of ["cards", "list", "calendar"]) {
        mod.setProjectLayout(layout, cx);
        assert.deepEqual(names(), ["Everyone", "Daily"], layout);
        const w = words();
        assert.ok(layout === "cards" ? w.includes("Front Page") && w.includes("APP") : w.includes("Front Page \u00b7 Headline") && w.includes("APP"), `${layout} ${JSON.stringify(w)}`);
      }
      assert.deepEqual(plain(mod.calendarView().cal.entries.map((e) => e.title)), ["Press", "Everyone", "Daily"]);
      for (const a of mod.index.artifacts) a.exists = true;
      mod.projectMemo = null;
      mod.panelWidth = 1000;
      press("m-saved-app|art_00000002".replace("m-saved-", "m-cal-press:"));
      assert.equal(mod.previewItem?.name, "Daily");
      mod.setProjectLayout("list", cx);
      press("m-saved-_journal|art_00000003");
      assert.equal(mod.previewItem?.name, "Everyone");
      press("m-kind-press");
      assert.equal(mod.pui.kind, "all", "a second press goes back to All");
      mod.command("kind:press", cx);
      assert.deepEqual(names(), ["Everyone", "Daily"], "a script can open it");
      mod.closePreview(cx);
      focus.labels = {};
      await reload();
      mod.setProjectUI({ kind: "press" }, cx);
      assert.deepEqual(names().sort(), ["Daily", "Everyone", "Theirs"], "with no project, every report");
    });
    await projectView({ app: indexText(rec(1)) }, async ({ mod, cx }) => {
      mod.setProjectUI({ kind: "press" }, cx);
      for (const layout of ["cards", "list", "calendar"]) { mod.setProjectLayout(layout, cx); assert.ok(texts(mod.render(cx)).includes("No Press editions yet"), layout); }
    });
  });

  await check("cards take the same keys as the list, and the scroll follows the card's row", async () => {
    const many = Array.from({ length: 60 }, (_, i) => rec(0, { id: `art_${String(i).padStart(8, "0")}`, title: `Doc ${i}`, path: null, url: `https://example.com/${i}`, source: "url", previewMode: "link", updatedAt: "2026-12-01T00:00:00Z" }));
    await projectView({ app: indexText(...many) }, async ({ mod, cx }) => {
      mod.cacheArtifacts = () => {};
      const scrolled = [], cards = () => allIds(mod.render(cx)).filter((id) => /^m-card-app\|art_\d+$/.test(id));
      mod.projectScroll = { scroll_to_item: (i) => scrolled.push(i) };
      assert.equal(cards().length, 24, "a window of cards, not all of them");
      for (const k of ["j", "l", "down", "k"]) assert.equal(mod.key(k, cx), true);
      assert.equal(mod.projectView().cur.name, "Doc 2");
      assert.equal(scrolled.at(-1), 1, "two across: the third card is on the second row");
      mod.key("G", cx);
      assert.equal(scrolled.at(-1), 29);
      assert.ok(cards().includes(`m-card-${mod.projectView().selId}`), "the last card is drawn");
      mod.key("v", cx);
      assert.equal(scrolled.at(-1), 59, "in the list its row is its item");
      const did = [];
      Object.assign(mod, { openPreview: () => did.push("open"), openPlannotator: () => did.push("annotate"), togglePin: () => did.push("pin"), removeArtifact: () => did.push("remove") });
      for (const layout of ["cards", "list"]) {
        mod.setProjectLayout(layout, cx);
        for (const k of ["enter", "a", "p", "x"]) assert.equal(mod.key(k, cx), true, `${k} in ${layout}`);
      }
      assert.deepEqual(did, ["open", "annotate", "pin", "remove", "open", "annotate", "pin", "remove"]);
    });
  });

  await check("each kind of artifact gets its own card picture, from this Mac, and a rewritten file is read again", async () => {
    await projectView({ app: null }, async ({ mod, cx, tasks, launched, write, homeDir, reload }) => {
      const at = (f) => path.join(homeDir, f);
      const put = (f, body) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), body); return at(f); };
      write("app", indexText(
        rec(1, { path: put("plan.md", "# Plan\n\n**Bold** step") }),
        rec(2, { path: path.dirname(put("studio/index.html", "<title>S</title>")), kind: "studio", source: "bundle", previewMode: "browser" }),
        rec(3, { path: put("shot.png", "png"), kind: "media", previewMode: "image" }),
        rec(4, { path: put("logo.svg", "<svg/>"), kind: "media", previewMode: "image" }),
        rec(5, { path: put("ttl.patch", "--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-one\n+two\n"), kind: "diff", previewMode: "text" }),
        rec(6, { path: null, url: "https://example.com/guide", source: "url", kind: "link", previewMode: "link" }),
        rec(7, { path: put("manual.pdf", "%PDF"), kind: "other", previewMode: "binary" }),
        rec(8, { path: at("gone.html"), previewMode: "browser" })));
      mod.state = { terminal: "jetson-nano/t9", machine: "jetson-nano" };
      const made = [];
      mod.generatePageShot = async (p) => { made.push(["page", p]); return "cache/page.png"; };
      mod.generateLinkShot = async (u) => { made.push(["link", u]); return "cache/link.png"; };
      mod.generateImageCover = async (p, on) => { made.push(["image", p, on]); return "cache/image.png"; };
      mod.stageSvg = async (p) => { made.push(["svg", p]); return "cache/logo.svg"; };
      mod.generateQuickLook = async (p, _size, _fill, on) => { made.push(["quicklook", p, on]); return "cache/pdf.png"; };
      await reload();
      mod.render(cx);
      await settle(tasks);
      assert.deepEqual(made.sort(), [["image", at("shot.png"), null], ["link", "https://example.com/guide"], ["page", at("studio/index.html")], ["quicklook", at("manual.pdf"), null], ["svg", at("logo.svg")]]);
      assert.ok(!launched.some((c) => c.args.includes("--on")), "nothing is asked of the linked machine");
      const words = texts(mod.render(cx));
      for (const w of ["+two", "Diff", "Missing file", "gone.html"]) assert.ok(words.includes(w), `${w} in ${JSON.stringify(words)}`);
      const face = (n) => mod.excerpts.get(mod.thumbKey(mod.projectView().rows.find((r) => r.name === `Doc ${n}`)));
      assert.deepEqual(plain(face(1)), { kind: "markdown", source: "# Plan\n\n**Bold** step" });
      put("plan.md", "# Second plan");
      mod.index = { ...mod.index, checkedAt: 0 };
      await reload();
      mod.render(cx);
      await settle(tasks);
      assert.equal(face(1).source, "# Second plan");
      assert.equal(made.length, 5, "what didn't change is kept");
    });
  });

  await check("without a Chrome a saved page falls back to QuickLook", async () => {
    const { mod } = make();
    const asked = [];
    mod.generateLinkShot = async (u) => { asked.push(u); return null; };
    mod.generateQuickLook = async (p, ...rest) => { asked.push([p, ...rest]); return "cache/ql.png"; };
    assert.equal(await mod.generatePageShot("/w/a b.html"), "cache/ql.png");
    assert.deepEqual(asked, ["file:///w/a%20b.html", ["/w/a b.html", 960, true, null]]);
  });

  await check("a card shows its pin, summary, tags and board card; its corner acts; a missing file's card opens nothing but can be removed", async () => {
    await projectView({ app: indexText(rec(1, { path: null, url: "https://example.com/a", source: "url", previewMode: "link", pinned: true, summary: "What it says", tags: ["ui", "perf"], cardId: "crd_01ABCDEFGHIJ" }), rec(2)) }, async ({ mod, cx }) => {
      mod.cacheArtifacts = () => {};
      const [one, gone] = mod.projectView().rows, card = (r) => mod.projectCard(r, mod.projectView(), T);
      const words = texts(card(one));
      for (const w of ["Doc 1", "Report", "What it says", "#ui  #perf", "crd…EFGHIJ", one.age]) assert.ok(words.includes(w), `${w} in ${JSON.stringify(words)}`);
      assert.match(card(one).ops.accessibility_label, /pinned/);
      const did = [];
      Object.assign(mod, { openPreview: (r) => did.push(["open", r.id]), openPlannotator: (r) => did.push(["annotate", r.id]), togglePin: (r) => did.push(["pin", r.id]) });
      assert.equal(findId(card(one), `m-card-p-${one.id}`), null, "no corner until it is pointed at");
      card(one).ops.on_hover(true, cx);
      for (const k of ["a", "p"]) findId(card(one), `m-card-${k}-${one.id}`).ops.on_click({}, cx);
      card(one).ops.on_click({}, cx);
      assert.deepEqual(did.splice(0), [["annotate", one.id], ["pin", one.id], ["open", one.id]]);
      card(gone).ops.on_hover(true, cx);
      assert.equal(findId(card(gone), `m-card-a-${gone.id}`), null);
      card(gone).ops.on_click({}, cx);
      assert.deepEqual(did, []);
      assert.equal(mod.projectView().selId, gone.id, "it is only selected");
      findId(card(gone), `m-card-x-${gone.id}`).ops.on_click({}, cx);
      assert.equal(mod.armed, gone.id);
      assert.ok(texts(card(gone)).includes("Remove?"));
    });
  });

  await check("without a project every index is shown together; a corrupt one is left out and said so", async () => {
    await projectView({ app: indexText(rec(1)), bad: "{ nope", other: indexText(rec(3)), none: null }, async ({ mod, cx, names }) => {
      assert.equal(mod.at.slug, null);
      assert.deepEqual(names(), ["Doc 3", "Doc 1"]);
      const words = texts(mod.render(cx));
      assert.ok(words.includes("All projects") && words.includes("OTHER"), "each row names its project");
      assert.ok(words.some((w) => w.startsWith("BAD is left out.")));
    }, { labels: {} });
  });

  await check("no index, an empty one and a corrupt one each draw a quiet state", async () => {
    for (const [body, title] of [[null, "No saved artifacts yet"], [indexText(), "No saved artifacts yet"], ["garbage", "Can't read the artifact index"], ['{"schemaVersion":2,"artifacts":[]}', "Can't read the artifact index"]]) {
      await projectView({ app: body }, async ({ mod, cx }) => {
        const words = texts(mod.render(cx));
        assert.ok(words.includes(title), `${title} in ${JSON.stringify(words)}`);
        if (title.startsWith("No")) assert.ok(words.includes("nexus artifact add app <path|url>"));
      });
    }
  });

  await check("kind, tag, pinned and search filters narrow the list and Clear filters brings it back", async () => {
    await projectView({ app: indexText(rec(1, { tags: ["perf"] }), rec(2, { kind: "spec", pinned: true }), rec(3, { summary: "Sync queue" })) }, async ({ mod, cx, names }) => {
      const press = (id) => { const el = findId(mod.render(cx), id); assert.ok(el, `${id} drawn`); el.ops.on_click({}, cx); };
      press("m-kind-spec");
      assert.deepEqual(names(), ["Doc 2"]);
      press("m-kind-spec");
      assert.equal(names().length, 3, "the lit pill goes back to All");
      press("m-pinned");
      assert.deepEqual(names(), ["Doc 2"]);
      press("m-pinned");
      press("m-tags");
      press("m-tag-perf");
      assert.deepEqual(names(), ["Doc 1"]);
      press("m-tag-perf");
      mod.command("filter:sync", cx);
      assert.deepEqual(names(), ["Doc 3"]);
      mod.command("filter:zzz", cx);
      press("m-project-reset");
      assert.equal(names().length, 3);
    });
  });

  await check("Pin and Remove call nexus with the project and id; Remove needs a second press and leaves the file", async () => {
    let doc;
    await projectView({ app: null }, async ({ mod, cx, tasks, ran, write, homeDir, reload, names }) => {
      doc = path.join(homeDir, "doc.md");
      fs.writeFileSync(doc, "# doc");
      write("app", indexText(rec(1, { path: doc })));
      await reload();
      assert.equal(mod.key("p", cx), true);
      await settle(tasks);
      assert.deepEqual(ran.splice(0), [["artifact", "pin", "app", "art_00000001", "--json"]]);
      assert.equal(mod.projectView().cur.artifact.pinned, true, "the list is read again");
      mod.key("p", cx);
      await settle(tasks);
      assert.deepEqual(ran.splice(0), [["artifact", "unpin", "app", "art_00000001", "--json"]]);
      mod.key("x", cx);
      await settle(tasks);
      assert.deepEqual(ran, [], "the first press only asks");
      assert.ok(texts(mod.render(cx)).includes("Press again to remove"));
      mod.key("x", cx);
      await settle(tasks);
      assert.deepEqual(ran, [["artifact", "rm", "app", "art_00000001", "--json"]]);
      assert.deepEqual(names(), []);
      assert.ok(fs.existsSync(doc), "the file stays");
    }, { nexus: ([, verb], { write }) => { write("app", verb === "rm" ? indexText() : indexText(rec(1, { path: doc, pinned: verb === "pin" }))); return { code: 0, stdout: "{}", stderr: "" }; } });
  });

  await check("a failed nexus call says why and changes nothing", async () => {
    await projectView({ app: indexText(rec(1)) }, async ({ mod, cx, tasks, notices, names }) => {
      mod.key("p", cx);
      await settle(tasks);
      assert.equal(notices.length, 1);
      assert.equal(notices[0].title, "Couldn't pin this artifact");
      assert.match(notices[0].body, /no artifact command yet/);
      assert.equal(mod.busy.size, 0, "the button works again");
      assert.deepEqual(names(), ["Doc 1"]);
    }, { nexus: () => ({ code: 2, stdout: "", stderr: 'Error [USAGE]: unknown subcommand "artifact". Next: Run `nexus --help`' }) });
  });

  const sessionData = (cwd, names) => ({ cwd, home: "/Users/u", now: Date.now(), roots: { wt: { label: "app", tag: "workspace" } }, turns: [{ id: "t1", ts: 1, time: "14:59", label: "w", full: "w" }],
    entries: names.map((name) => ({ fk: `${cwd}/${name}`, path: `${cwd}/${name}`, name, dir: "", root: "wt", kind: "M", isUrl: false, img: false, ts: 1, turn: "t1", line: 1 })) });

  await check("Save adds a session's file to the terminal's project, once, and it shows in the Project scope", async () => {
    const file = "/w/retry-plan.md";
    await projectView({ app: null }, async ({ mod, cx, tasks, ran, names }) => {
      mod.cacheArtifacts = () => {};
      mod.show("t1", { session: { key: "s1", agent: "pi", title: "Pi", cwd: "/w" }, data: sessionData("/w", ["retry-plan.md"]), time: "14:59" }, cx);
      mod.setScope("session", cx);
      const card = mod.view().rows[0];
      mod.hoverCard = card.id;
      findId(mod.render(cx), `m-art-save-${card.id}`).ops.on_click({}, cx);
      await settle(tasks);
      assert.deepEqual(ran, [["artifact", "add", "app", file, "--title", "Retry Plan", "--json"]]);
      assert.equal(mod.isSaved(card), true);
      assert.equal(mod.key("s", cx), true);
      await settle(tasks);
      assert.equal(ran.length, 1, "a saved file isn't sent twice");
      mod.setView("files", cx);
      assert.equal(mod.browser.canAct("save", { kind: "file", data: card }), false, "Files offers no Save for it either");
      mod.setScope("project", cx);
      await settle(tasks);
      assert.deepEqual(names(), ["Retry Plan"]);
    }, { nexus: (args, { write }) => { write("app", indexText(rec(1, { path: args[3], title: args[5] }))); return { code: 0, stdout: "{}", stderr: "" }; } });
  });

  await check("nothing is saved without a project, or from a linked machine", async () => {
    const row = { id: "a", name: "a.md", path: "/w/a.md", isUrl: false };
    await projectView({ app: indexText() }, async ({ mod, cx, tasks, ran, notices }) => {
      mod.state = { terminal: "t1", cwd: "/w" };
      mod.save(row, cx);
      await settle(tasks);
      assert.equal(notices[0]?.title, "No project to save to");
      mod.state = { terminal: "jetson-nano/t9", machine: "jetson-nano" };
      assert.equal(mod.canSave(row), false);
      mod.save(row, cx);
      await settle(tasks);
      assert.deepEqual(ran, []);
    }, { labels: {} });
  });

  await check("scopes switch by key, tab and the old commands; a saved preview survives a session change, a session's does not", async () => {
    await projectView({ app: indexText(rec(1)) }, async ({ mod, cx, tasks }) => {
      Object.assign(mod, { cacheArtifacts() {}, browserOpen() {}, browserPause() {} });
      const show = (key) => mod.show("t1", { session: { key, agent: "pi", title: "Pi", cwd: "/w" }, data: sessionData("/w", ["a.md"]), time: "14:59" }, cx);
      show("s1");
      assert.equal(mod.scope, "project", "a session arriving doesn't take the view");
      assert.equal(mod.key("1", cx), true);
      assert.deepEqual([mod.scope, mod.ui.view], ["session", "artifacts"]);
      assert.equal(mod.key("0", cx), true);
      assert.equal(mod.scope, "project");
      for (const [c, view] of [["view-turn", "turn"], ["view-files", "files"], ["view-root", "files"], ["view-artifacts", "artifacts"]]) {
        mod.command("scope-project", cx);
        mod.command(c, cx);
        assert.deepEqual([mod.scope, mod.ui.view], ["session", view], c);
      }
      findId(mod.render(cx), "m-scope-project").ops.on_click({}, cx);
      assert.equal(mod.scope, "project");
      const saved = { ...mod.projectView().rows[0], gone: false };
      mod.openPreview(saved, cx);
      show("s2");
      assert.equal(mod.previewItem, saved);
      mod.setScope("session", cx);
      assert.equal(mod.previewItem, null, "changing scope closes it");
      mod.openPreview(mod.view().rows[0], cx);
      show("s3");
      assert.equal(mod.previewItem, null);
      await settle(tasks);
    });
  });

  await check("another project's terminal swaps the list and drops the tag; its rows never show under the wrong name", async () => {
    await projectView({ app: indexText(rec(1, { tags: ["x"] })), other: indexText(rec(3)) }, async ({ mod, cx, tasks, at, names }) => {
      mod.setProjectUI({ tag: "x" }, cx);
      at.labels = { project: "other" };
      mod.render(cx);
      assert.deepEqual(names(), [], "not the last project's rows while the new ones are read");
      await settle(tasks);
      assert.deepEqual(names(), ["Doc 3"]);
      assert.equal(mod.pui.tag, null);
    });
  });

  await check("a saved artifact opens from this Mac even when the focused agent is remote, and its notes carry no local path", async () => {
    const file = "/Users/macuser/.projects/app/artifacts/secret-plan.md";
    const saving = saved.buildProjectRows(saved.mergeIndexes([{ slug: "app", raw: indexText(rec(1, { path: file, title: "Plan" })) }]).artifacts).rows[0];
    const r = await annotateRun({ machine: "jetson-nano", file: "/home/remote/dev/plan.md", press: (mod, cx) => assert.equal(mod.act("a", saving, cx), true) });
    assert.equal(r.ran[r.ran.indexOf("annotate") + 1], file, "the file itself, not one pulled from the other machine");
    assert.deepEqual(labelArgs(r.start), ["--feedback-label=secret-plan.md"]);
    assert.ok(!r.start.args.includes("--cwd"));
    assert.equal(r.sent[1], "jetson-nano/t9");
    assert.match(r.sent[2], /^# File Feedback\n\nFile: secret-plan\.md\n/);
    assert.ok(!/macuser|\/Users\/|\.projects/.test(JSON.stringify(r.sent)), JSON.stringify(r.sent));
  });

  console.log(`\n${passed} action checks passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
