// The live page's loading bar, from Chrome's own events: `node mod/mentions/check-browserd.cjs`. No Chrome is started.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "browserd.mjs"), "utf8");
const from = src.indexOf("class BrowserView {"), to = src.indexOf("\nconst server = net.createServer");
assert.ok(from > 0 && to > from, "BrowserView is where this check looks for it");

// Timers run by hand, so nothing here waits.
let timers = new Map(), seq = 0;
const BrowserView = new Function("views", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "idleTimer", "LOADING_SHOW_MS",
  `let viewSeq = 0; const REDRAW_MS = 500; ${src.slice(from, to)}; return BrowserView;`)(
  new Set(), (fn) => { timers.set(++seq, fn); return seq; }, (id) => timers.delete(id), () => ({ unref() {} }), () => {}, null, 120);

function view() {
  timers = new Map();
  const out = [];
  const v = new BrowserView({ writableLength: 0, write: (line) => { const m = JSON.parse(line); if (m.t === "loading") out.push(m.on); } });
  v.mainFrame = "top";
  v.sendNavState = async () => {};
  v.markActive = () => {};
  const page = (name, params = {}) => v.onCdp({ method: `Page.${name}`, params });
  const wait = () => { const due = [...timers.values()]; timers.clear(); due.forEach((fn) => fn()); };
  return { v, out, page, wait };
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

check("a page that changes its own address (replaceState, #hash) never shows the bar", () => {
  const { out, page, wait } = view();
  for (let i = 0; i < 3; i++) {
    page("frameStartedLoading", { frameId: "top" });
    page("navigatedWithinDocument", { frameId: "top" });
    page("frameStoppedLoading", { frameId: "top" });
    wait();
  }
  assert.deepEqual(out, []);
});

check("frames inside the page neither show the bar nor end the page's own load", () => {
  const { out, page, wait } = view();
  page("frameStartedLoading", { frameId: "ad" });
  wait();
  assert.deepEqual(out, []);
  page("frameStartedLoading", { frameId: "top" });
  wait();
  page("frameStoppedLoading", { frameId: "ad" });
  assert.deepEqual(out, [true]);
  page("loadEventFired");
  page("frameStoppedLoading", { frameId: "top" });
  assert.deepEqual(out, [true, false], "told once");
});

check("a load that stops without a load event still ends the bar, and an open shows it at once", () => {
  const { v, out, page, wait } = view();
  v.setLoading(true, true);
  assert.deepEqual(out, [true]);
  page("frameStartedLoading", { frameId: "top" });
  wait();
  page("frameStoppedLoading", { frameId: "top" });
  assert.deepEqual(out, [true, false]);
});

check("the page's top frame is followed when a navigation replaces it", () => {
  const { out, page, wait } = view();
  page("frameNavigated", { frame: { id: "new", url: "https://a.example" } });
  page("frameNavigated", { frame: { id: "child", parentId: "new", url: "https://b.example" } });
  page("frameStartedLoading", { frameId: "new" });
  wait();
  page("frameStoppedLoading", { frameId: "new" });
  assert.deepEqual(out, [true, false]);
});

console.log(`\n${passed} browser daemon checks passed`);
