// Mentions' real action methods with host calls captured: `node mod/mentions/check-actions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^import [^;]*;\r?\n/gm, "").replace(/^export function /gm, "function ");
const source = strip("panel-focus.js") + strip("main.js").replace("export default class Mentions", "globalThis.Mentions = class Mentions");
const plain = (x) => JSON.parse(JSON.stringify(x));
const FILE = "/Users/u/work tree/relatório's draft.txt";
const row = { path: FILE, line: 42, isUrl: false, isImg: false, kind: "R" };

function element() {
  const target = { kids: [], child(x) { this.kids.push(x); return el; }, children(xs) { this.kids.push(...xs); return el; }, when(on, fn) { return on ? fn(el) : el; } };
  const el = new Proxy(target, { get(t, key) { return key in t ? t[key] : () => el; } });
  return el;
}
const texts = (node) => typeof node === "string" ? [node] : (node?.kids ?? []).flatMap(texts);

function make({ result = { code: 0, stdout: "", stderr: "" }, error = null, overlay = false } = {}) {
  const calls = [], launched = [], notices = [], kept = {};
  const forbidden = () => { throw new Error("Actions must not read or mutate panel state"); };
  // Only the keyboard request is shared: the panel's own record (t3.panels) stays the layout's.
  const only = (f) => (key, ...rest) => key === "t3.panelFocus" ? f(key, ...rest) : forbidden();
  const ctx = vm.createContext({
    View: class {}, div: element, svg: element, image: element, h_flex: element, v_flex: element, props: () => overlay ? { overlay: "o" } : {}, layout: () => ({}), settings: () => ({}), Date,
    Editor: { new: element }, EditorState: { new: () => ({ release() {} }) }, TextView: { markdown: element }, readTextFile: async () => "", extractHtmlTitle: () => "T", extractDocExcerpt: () => null,
    ARTIFACT_CATEGORIES: [
      { id: "all", label: "All" }, { id: "images", label: "Images" }, { id: "videos", label: "Videos" },
      { id: "pages", label: "Pages" }, { id: "documents", label: "Documents" }, { id: "other", label: "Other" },
    ],
    spaces: forbidden, shared: only((k) => kept[k]), setShared: only((k, v) => { kept[k] = plain(v); }),
    run: (...args) => calls.push(plain(args)),
    exec: (command, args) => {
      launched.push({ command, args: plain(args) });
      return error ? Promise.reject(error) : Promise.resolve(result);
    },
    notify: (n) => notices.push(plain(n)),
  });
  vm.runInContext(source, ctx);
  const mod = new ctx.Mentions();
  mod.cached = new Map();
  return { mod, calls, launched, notices, kept };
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

  console.log(`\n${passed} action checks passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
