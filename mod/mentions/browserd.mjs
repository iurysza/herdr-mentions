#!/usr/bin/env node
// mentions-browserd: lightweight, high-performance local Chromium CDP daemon for Mentions inline page previews.
//
// Performance design:
// - Prefers Playwright's `chrome-headless-shell` (fast boot, low RAM) and falls back to system Chrome/Chromium.
// - One picture quality: every frame is a full 2x JPEG from the same screencast, moving or still. There is no cheaper motion
//   tier and no sharper settle picture, because any switch between two encodings shows as flicker.
// - Input is followed at full frame rate; a page that animates by itself is drawn ~4 times a second, and Chrome is made to
//   wait for its acknowledgements then, so it doesn't encode frames nobody sees.
// - Frames are acknowledged before they are written, so Chrome never waits for the disk; one write at a time, newest wins.
// - Zero-blocking input dispatch (no synchronous DOM evaluate before left-click), coalesced mouseMove & wheel.
// - Immediate `pause` stops screencast when exiting preview (0% CPU) while keeping Chromium warm (<60ms reopen).
// - Idle auto-shutdown after 10 min with zero connected views so nothing leaks in the background.
//
// Usage:
//   node browserd.mjs --detach --app-home <dir>   start if needed, print JSON { ok, port, token, cdpPort }
//   node browserd.mjs --app-home <dir>            run daemon in foreground
//   node browserd.mjs --stop --app-home <dir>     stop running daemon and its Chromium

import net from "node:net";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ENGINE_VERSION = 9;
const IDLE_EXIT_MS = 2 * 60 * 1000; // shut Chromium + daemon down after 2 min with no active preview
const REDRAW_MS = 500; // ask Chrome for the page again if it may have changed and no frame came for this long
const PASSIVE_MIN_MS = 250; // a page that animates by itself (e.g. a spinner) is drawn at ~4 fps instead of 60 fps
const ACTIVE_WINDOW_MS = 240; // full frame rate while user is scrolling/dragging/typing
const LOADING_SHOW_MS = 120; // a page that only changes its own address (#hash, history.replaceState) "loads" for ~1 ms: no bar
const JPEG_QUALITY = 90;
const FRAME_RING = 6;
// Only for profiles that are thrown away: never ask macOS for a keychain (where HOME has none, Chrome shows a system dialog).
// The live preview's own profile must not get these: its cookies are encrypted with the real keychain's key.
const NO_KEYCHAIN = ["--use-mock-keychain", "--password-store=basic"];
// A page stops dead at its ends. On macOS -NSScrollViewRubberbanding in the launch arguments is what does it, for every
// scroller. This only backs it up for the page itself: alone it isn't enough, as headless-shell often ignores it.
const NO_OVERSCROLL = `(() => {
  const s = new CSSStyleSheet();
  s.replaceSync("html, body { overscroll-behavior: none !important; }");
  document.adoptedStyleSheets.push(s);
})()`;
const MAX_OUT_W = 2400;
const MAX_OUT_H = 1900;

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const APP_HOME = opt("app-home") || path.join(os.homedir(), ".config", "herdr-app");
const DATA_DIR = path.join(APP_HOME, "data", "mentions-browser");
const FRAMES_REL = "cache/mentions-browser";
const FRAMES_DIR = path.join(APP_HOME, FRAMES_REL);
const PROFILE_DIR = path.join(DATA_DIR, "profile");
// A test's daemon: its HOME isn't the user's, or its app home is in the system's temp folder.
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// Asked once the app home exists, so its links resolve.
const throwaway = () => real(os.homedir()) !== real(os.userInfo().homedir)
  || [os.tmpdir(), "/tmp"].some((t) => real(APP_HOME).startsWith(real(t) + path.sep));
const STATE_PATH = path.join(DATA_DIR, "state.json");
const TOKEN_PATH = path.join(DATA_DIR, "token");
const LOG_PATH = path.join(DATA_DIR, "daemon.log");

const num = (v, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};

function alive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, "utf8")); } catch { return null; }
}

function readToken() {
  try { return fs.readFileSync(TOKEN_PATH, "utf8").trim(); } catch { return ""; }
}

function pingDaemon(port, token, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1");
    let buf = "", done = false;
    const finish = (v) => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve(v); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on("error", () => { clearTimeout(timer); finish(null); });
    sock.on("connect", () => sock.write(JSON.stringify({ t: "ping", token }) + "\n"));
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      try { finish(JSON.parse(buf.slice(0, i))); } catch { finish(null); }
    });
  });
}

function findChrome() {
  const home = os.homedir();
  const pwRoot = path.join(home, "Library", "Caches", "ms-playwright");
  // 1. Prefer Playwright's chrome-headless-shell (fastest boot, smallest footprint).
  try {
    const dirs = fs.readdirSync(pwRoot).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse();
    for (const d of dirs) {
      for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-linux"]) {
        const exe = path.join(pwRoot, d, sub, "chrome-headless-shell");
        if (fs.existsSync(exe)) return { exe, isShell: true };
      }
    }
    // 2. Playwright Google Chrome for Testing.
    const cdirs = fs.readdirSync(pwRoot).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const d of cdirs) {
      for (const sub of ["chrome-mac-arm64", "chrome-mac-x64"]) {
        const exe = path.join(pwRoot, d, sub, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
        if (fs.existsSync(exe)) return { exe, isShell: false };
      }
    }
  } catch { /* ignore */ }
  // 3. System browsers.
  const system = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ];
  for (const exe of system) {
    if (fs.existsSync(exe)) return { exe, isShell: false };
  }
  return null;
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function stopExisting() {
  const st = readState(), token = readToken();
  if (st?.port && token) {
    try {
      await new Promise((resolve) => {
        const sock = net.connect(st.port, "127.0.0.1");
        const t = setTimeout(() => { sock.destroy(); resolve(); }, 500);
        sock.on("error", () => { clearTimeout(t); resolve(); });
        sock.on("connect", () => { sock.end(JSON.stringify({ t: "shutdown", token }) + "\n", () => { clearTimeout(t); resolve(); }); });
      });
    } catch { /* ignore */ }
  }
  if (st?.pid && alive(st.pid)) {
    for (let i = 0; i < 20 && alive(st.pid); i++) await new Promise((r) => setTimeout(r, 50));
    if (alive(st.pid)) try { process.kill(st.pid, "SIGTERM"); } catch { /* ignore */ }
  }
}

// ---------- CLI modes: --shot, --stop and --detach ----------
// One web link's card picture: a throwaway headless Chrome (fresh profile, so no cookies or logins) shoots the top of
// the page in a window of the card's shape (--width x --height, doubled), then sips shrinks it to exactly that size,
// cropping from the top if Chrome's shot comes out taller. Prints "ok" on success. Separate from the daemon, so it
// never touches its tabs. Without --width/--height, a --size square as before.
if (flag("shot")) {
  const url = opt("url") || "", out = opt("out") || "", size = num(opt("size"), 480);
  const W = Math.round(num(opt("width"), size)), H = Math.round(num(opt("height"), size));
  const local = /^file:\/\//i.test(url);
  const found = (local || /^https?:\/\//i.test(url)) && out ? findChrome() : null;
  if (!found) process.exit(1);
  // A link that doesn't answer, or a page that is gone, would shoot Chrome's error page: it keeps its plain card instead.
  // Any HTTP answer counts.
  try {
    if (local) fs.accessSync(fileURLToPath(url), fs.constants.R_OK);
    else {
      const res = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(6000) });
      res.body?.cancel().catch(() => {});
    }
  } catch {
    process.exit(1);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-shot-"));
  const run = (cmd, argv, ms) => new Promise((resolve) => {
    const p = spawn(cmd, argv, { stdio: "ignore" });
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} }, ms);
    p.on("exit", (code) => { clearTimeout(timer); resolve(code); });
    p.on("error", () => { clearTimeout(timer); resolve(-1); });
  });
  let ok = false;
  try {
    const png = path.join(tmp, "shot.png");
    await run(found.exe, [found.isShell ? "--headless" : "--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio",
      "--no-first-run", "--no-default-browser-check", ...NO_KEYCHAIN, `--user-data-dir=${path.join(tmp, "profile")}`,
      `--window-size=${W * 2},${H * 2}`, "--timeout=8000", `--screenshot=${png}`, url], 20000);
    // --cropOffset 1 0: sips reads 0 0 as "centre"; row 1 keeps the page's top.
    if (fs.existsSync(png) && await run("sips", ["--resampleWidth", String(W), "-c", String(H), String(W), "--cropOffset", "1", "0", png, "--out", out], 10000) === 0) ok = fs.existsSync(out);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (ok) console.log("ok");
  process.exit(ok ? 0 : 1);
}

// Many card pictures from one throwaway headless Chrome, several pages at a time:
//   browserd.mjs --shots --width W --height H <url> <out.png> [<url> <out.png>...]
// Each page has its own browser context, so no cookies or saved state pass between pages. Prints "ok <n>" or "fail <n>"
// per page as it finishes; a page with no line was never tried (no Chrome, or it died), so the caller may use --shot.
if (flag("shots")) {
  const LANES = 6, LOAD_MS = 8000, CALL_MS = 10000;
  const W = Math.round(num(opt("width"), 640)), H = Math.round(num(opt("height"), 400));
  const rest = args.slice(args.indexOf("--height") + 2), jobs = [];
  for (let i = 0; i + 1 < rest.length; i += 2) jobs.push({ n: i / 2, url: rest[i], out: rest[i + 1] });
  const found = jobs.length ? findChrome() : null;
  if (!found) process.exit(1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-shots-"));
  // The mock keychain: this profile is deleted, and where HOME has no keychain Chrome waits 10 s for one as it quits.
  const chrome = spawn(found.exe, [found.isShell ? "--headless" : "--headless=new", "--remote-debugging-pipe", "--disable-gpu",
    "--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check", ...NO_KEYCHAIN,
    `--user-data-dir=${path.join(tmp, "profile")}`, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map(), sessions = new Map();
  let seq = 0, parts = [], dead = false;
  const gone = () => { dead = true; for (const r of pending.values()) r({}); pending.clear(); for (const f of sessions.values()) f({ method: "gone" }); };
  chrome.on("exit", gone);
  chrome.on("error", gone);
  chrome.stdio[3].on("error", () => {});
  chrome.stdio[4].on("error", () => {});
  chrome.stdio[4].on("data", (chunk) => {
    for (let i; (i = chunk.indexOf(0)) >= 0; chunk = chunk.subarray(i + 1)) {
      const m = JSON.parse(Buffer.concat([...parts, chunk.subarray(0, i)]).toString("utf8"));
      parts = [];
      if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } else sessions.get(m.sessionId)?.(m);
    }
    if (chunk.length) parts.push(chunk);
  });
  const call = (method, params = {}, sessionId = undefined, ms = CALL_MS) => new Promise((resolve) => {
    if (dead) return resolve({});
    const id = ++seq, timer = setTimeout(() => { if (pending.delete(id)) resolve({}); }, ms);
    pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
  const shoot = async ({ url, out }) => {
    if (/^file:\/\//i.test(url)) fs.accessSync(fileURLToPath(url), fs.constants.R_OK);
    else if (!/^https?:\/\//i.test(url)) return false;
    const browserContextId = (await call("Target.createBrowserContext", { disposeOnDetach: true })).result?.browserContextId;
    if (!browserContextId) return false;
    let sessionId, timer, late = false;
    try {
      const targetId = (await call("Target.createTarget", { url: "about:blank", browserContextId, width: W * 2, height: H * 2 })).result?.targetId;
      sessionId = targetId && (await call("Target.attachToTarget", { targetId, flatten: true })).result?.sessionId;
      if (!sessionId) return false;
      const loaded = new Promise((resolve) => {
        timer = setTimeout(() => { late = true; resolve(); }, LOAD_MS); // a page still loading is drawn as it is
        sessions.set(sessionId, (m) => {
          if (m.method === "Page.loadEventFired" || m.method === "Inspector.targetCrashed" || m.method === "gone") resolve();
          else if (m.method === "Page.javascriptDialogOpening") call("Page.handleJavaScriptDialog", { accept: false }, sessionId);
        });
      });
      await call("Page.enable", {}, sessionId);
      await call("Emulation.setDeviceMetricsOverride", { width: W * 2, height: H * 2, deviceScaleFactor: 1, mobile: false }, sessionId);
      // No answer, or a download: Chrome says so here. Any HTTP answer counts. A server that hangs keeps its plain card.
      const nav = await Promise.race([call("Page.navigate", { url }, sessionId, LOAD_MS), loaded]);
      if (!nav?.result || nav.result.errorText) return false;
      await loaded;
      const shot = await call("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: W * 2, height: H * 2, scale: 0.5 } }, sessionId, late ? 2000 : CALL_MS); // a page stuck in a script never draws
      if (!shot.result?.data) return false;
      // Whole or not there: the panel draws a picture as soon as its file exists.
      const part = `${out}.${process.pid}.part`;
      await fsp.writeFile(part, Buffer.from(shot.result.data, "base64"));
      await fsp.rename(part, out);
      return true;
    } finally {
      clearTimeout(timer);
      sessions.delete(sessionId);
      call("Target.disposeBrowserContext", { browserContextId });
    }
  };
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let job; !dead && (job = jobs.shift());) {
      const ok = await shoot(job).catch(() => false);
      if (ok || !dead) console.log(`${ok ? "ok" : "fail"} ${job.n}`);
    }
  }));
  chrome.kill("SIGKILL");
  if (chrome.exitCode === null && chrome.signalCode === null) await new Promise((r) => { chrome.once("exit", r); setTimeout(r, 1000); });
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* the system clears its temp folder */ }
  process.exit(0);
}

if (flag("stop")) {
  await stopExisting();
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
}

if (flag("detach")) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const existing = readState();
  const token = readToken();
  if (existing?.port && existing?.version === ENGINE_VERSION && token && alive(existing.pid)) {
    const pong = await pingDaemon(existing.port, token, 350);
    if (pong?.t === "pong" && pong.ready) {
      console.log(JSON.stringify({ ok: true, port: existing.port, token, cdpPort: existing.cdpPort, started: false }));
      process.exit(0);
    }
  }
  if (existing?.pid && alive(existing.pid)) await stopExisting();
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [self, "--app-home", APP_HOME], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env },
  });
  child.unref();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 35));
    const st = readState(), tok = readToken();
    if (st?.pid === child.pid && st.port && tok) {
      const pong = await pingDaemon(st.port, tok, 350);
      if (pong?.t === "pong" && pong.ready) {
        console.log(JSON.stringify({ ok: true, port: st.port, token: tok, cdpPort: st.cdpPort, started: true }));
        process.exit(0);
      }
    }
    if (!alive(child.pid)) break;
  }
  let tail = "";
  try { tail = fs.readFileSync(LOG_PATH, "utf8").split("\n").filter(Boolean).slice(-3).join(" | "); } catch { /* ignore */ }
  console.error(tail || "mentions-browserd failed to start");
  process.exit(1);
}

// ---------- Daemon mode ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(FRAMES_DIR, { recursive: true });
fs.mkdirSync(PROFILE_DIR, { recursive: true });

try { if (fs.statSync(LOG_PATH).size > 1e6) fs.renameSync(LOG_PATH, LOG_PATH + ".old"); } catch { /* ignore */ }
const log = (...a) => {
  const line = [new Date().toISOString().slice(11, 23), ...a].join(" ");
  try { fs.appendFileSync(LOG_PATH, line + "\n"); } catch { /* ignore */ }
};
process.on("uncaughtException", (e) => { log("fatal:", e?.stack || e); process.exit(1); });
process.on("unhandledRejection", (e) => log("unhandled:", e?.stack || e));

// Clean stale frames from earlier runs.
try {
  for (const f of fs.readdirSync(FRAMES_DIR)) if (/\.(jpg|png)$/.test(f)) fs.unlink(path.join(FRAMES_DIR, f), () => {});
} catch { /* ignore */ }

const TOKEN = crypto.randomBytes(24).toString("hex");
const CDP_PORT = await findFreePort();
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
let chromeProc = null, chromePid = null, browserWs = null, bid = 0;
let ready = false, quitting = false;
const views = new Set();
let idleTimer = null;

function resetIdleTimer() {
  clearTimeout(idleTimer);
  const anyActive = [...views].some((v) => !v.paused && !v.closed);
  if (!anyActive && !quitting) {
    idleTimer = setTimeout(() => { log("idle timeout; shutting down"); shutdown(); }, IDLE_EXIT_MS);
    idleTimer.unref();
  }
}

async function cdpUp() {
  try { return (await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(500) })).ok; }
  catch { return false; }
}

let launching = null;
function ensureChrome() {
  return launching ||= (async () => {
    if (await cdpUp()) return;
    const found = findChrome();
    if (!found) throw new Error("No Chrome or Chromium binary found.");
    const chromeArgs = [
      ...(found.isShell ? [] : ["--headless=new"]),
      `--remote-debugging-port=${CDP_PORT}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${PROFILE_DIR}`,
      ...(throwaway() ? NO_KEYCHAIN : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-extensions",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-features=Translate,MediaRouter,CalculateNativeWinOcclusion",
      "--force-device-scale-factor=2",
      "--hide-scrollbars",
      "--overscroll-history-navigation=0",
      // macOS's own rubber-band switch, for this process only: Chrome has no flag for it. AppKit reads "-name value" pairs,
      // and Chrome opens any bare word as a page, so the value has to be the page: "about:blank" isn't a yes, so it's off.
      // Keep these two last and together.
      ...(process.platform === "darwin" ? ["-NSScrollViewRubberbanding"] : []),
      "about:blank",
    ];
    log("launching", found.exe, found.isShell ? "(headless-shell)" : "(chrome)");
    chromeProc = spawn(found.exe, chromeArgs, { detached: true, stdio: "ignore" });
    chromePid = chromeProc.pid;
    let exited = false;
    chromeProc.on("exit", () => { exited = true; });
    chromeProc.on("error", () => { exited = true; });
    chromeProc.unref();
    for (let i = 0; i < 320 && !exited; i++) {
      if (await cdpUp()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("Chromium did not open CDP port " + CDP_PORT);
  })().finally(() => { launching = null; });
}

const browserPending = new Map();
function browserSend(method, params = {}) {
  if (!browserWs || browserWs.readyState !== 1) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = ++bid;
    browserPending.set(id, resolve);
    browserWs.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (browserPending.delete(id)) resolve(null); }, 5000);
  });
}

async function connectBrowserWs() {
  const ver = await (await fetch(`${CDP_URL}/json/version`)).json();
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("browser ws failed")); });
  browserWs = ws;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && browserPending.has(m.id)) {
      browserPending.get(m.id)(m.result ?? null);
      browserPending.delete(m.id);
    }
  };
  ws.onclose = () => {
    if (browserWs !== ws || quitting) return;
    browserWs = null;
    log("browser ws closed; relaunching on next view");
  };
}

const frameSig = (buf) => crypto.createHash("sha1").update(buf).digest("base64");

const CURSOR_AT = (x, y) => `(() => {
  const e = document.elementFromPoint(${num(x)}, ${num(y)}); if (!e) return "default";
  const s = getComputedStyle(e).cursor; if (s && s !== "auto") return s;
  if (e.closest("a[href],button,[role=button],summary,label,select")) return "pointer";
  return e.closest("input,textarea,[contenteditable]") ? "text" : "default";
})()`;

let viewSeq = 0;

class BrowserView {
  constructor(sock) {
    this.sock = sock;
    this.vid = ++viewSeq;
    this.id = 0;
    this.pending = new Map();
    this.ws = null;
    this.targetId = null;
    this.size = { w: 460, h: 640, physW: 920, physH: 1280 };
    this.zoom = 1;
    this.scheme = "dark";
    this.files = [];
    this.fileIdx = 0;
    this.epoch = 0; // a new stream or a pause: pictures still on their way from before are dropped
    this.lastSig = ""; // the last screencast frame seen
    this.lastShownAt = 0;
    this.lastInteractionAt = Date.now();
    this.held = null; // the newest frame, when it came too soon after the last one shown
    this.acks = []; // frames Chrome is kept waiting on while nobody moves the page
    this.ackTimer = null;
    this.writing = false;
    this.nextFrame = null;
    this.pq = [];
    this.pBusy = false;
    this.paused = true;
    this.closed = false;
    this.heldTimer = null;
    this.redrawTimer = null;
    this.resizeTimer = null;
    this.loadingTimer = null;
    this.loading = false; // what the panel was last told
    this.mainFrame = null;
    this.navSeq = 0;
    this.backFloor = 0;
    this.pendingFloor = false;
    this.url = "";
    views.add(this);
    clearTimeout(idleTimer);
    this.heartbeat = setInterval(() => this.emit({ t: "ping" }), 12000);
    this.heartbeat.unref();
  }

  emit(obj) {
    if (this.closed || this.sock.destroyed) return;
    if (this.sock.writableLength > 4e6) {
      log(`view ${this.vid} stalled; closing`);
      this.sock.destroy();
      return;
    }
    this.sock.write(JSON.stringify(obj) + "\n");
  }

  // The page's own loads show the bar once they last; `now` is for an open, which the panel is already waiting on.
  setLoading(on, now = false) {
    clearTimeout(this.loadingTimer);
    if (on && !now) {
      if (!this.loading) this.loadingTimer = setTimeout(() => this.setLoading(true, true), LOADING_SHOW_MS);
      return;
    }
    if (!on && !this.loading) return;
    this.loading = on;
    this.emit({ t: "loading", on });
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++this.id;
      const timer = setTimeout(() => { if (this.pending.delete(id)) resolve(null); }, 8000);
      this.pending.set(id, (v) => { clearTimeout(timer); resolve(v); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalv(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true });
    return r?.result?.value;
  }

  async ensureTarget() {
    if (this.ws && this.ws.readyState === 1 && this.targetId) return;
    await ensureChrome();
    if (!browserWs || browserWs.readyState !== 1) await connectBrowserWs();
    // Create a dedicated target in its own window so multiple views never cover each other.
    const r = await browserSend("Target.createTarget", { url: "about:blank", newWindow: true });
    let id = r?.targetId;
    if (!id) {
      const created = await (await fetch(`${CDP_URL}/json/new?about:blank`, { method: "PUT" })).json();
      id = created.id;
    }
    this.targetId = id;
    this.mainFrame = id; // a tab's top frame has the tab's id
    const ws = new WebSocket(`ws://127.0.0.1:${CDP_PORT}/devtools/page/${id}`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("page ws failed")); });
    if (this.closed) { ws.close(); return; }
    this.ws = ws;
    ws.onmessage = (e) => { if (this.ws === ws) this.onCdp(JSON.parse(e.data)); };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.targetId = null;
      if (!this.closed) this.emit({ t: "status", status: "Browser tab closed." });
    };
    await this.send("Page.enable");
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source: NO_OVERSCROLL });
    await this.applyMetrics();
  }

  viewDims() {
    const z = Math.max(0.35, Math.min(2, num(this.zoom, 1)));
    const vw = Math.max(240, Math.round(this.size.w / z));
    const vh = Math.max(180, Math.round(this.size.h / z));
    const rawW = Math.max(240, num(this.size.physW, this.size.w));
    const rawH = Math.max(180, num(this.size.physH, this.size.h));
    // Always render up to 2x Retina on macOS (capped at 2400x1900) so moving between Retina and 1x external
    // monitors never gets stuck at a stale 1x backing scale.
    const scale = process.platform === "darwin"
      ? Math.min(2, Math.max(1, MAX_OUT_W / rawW), Math.max(1, MAX_OUT_H / rawH))
      : 1;
    const outW = Math.max(240, Math.round(rawW * scale));
    const dpr = Math.max(1, Math.min(3, Number((outW / vw).toFixed(3))));
    return { vw, vh, dpr, z };
  }

  async applyMetrics() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const { vw, vh, dpr } = this.viewDims();
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: this.scheme === "light" ? "light" : "dark" }],
    });
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: vw,
      height: vh,
      deviceScaleFactor: dpr,
      screenWidth: vw,
      screenHeight: vh,
      mobile: false,
    });
  }

  async startStream() {
    if (this.closed || !this.ws || this.ws.readyState !== 1) return;
    this.paused = false;
    this.resetFrames();
    await this.restartScreencast();
  }

  // Chrome streams at most 2x the page's layout size, so a page zoomed in past 100% is a little soft, but always equally so:
  // a sharper picture at rest would flicker. Zoomed out, the limit keeps frames at the panel's own pixels; it is rounded up,
  // as one pixel short makes Chrome resample the whole picture.
  async restartScreencast() {
    const { vw, vh, dpr } = this.viewDims();
    await this.send("Page.stopScreencast");
    await this.send("Page.startScreencast", {
      format: "jpeg",
      quality: JPEG_QUALITY,
      maxWidth: Math.ceil(vw * dpr),
      maxHeight: Math.ceil(vh * dpr),
      everyNthFrame: 1,
    });
  }

  resetFrames() {
    this.epoch++;
    this.lastSig = "";
    this.nextFrame = null;
    this.held = null;
    clearTimeout(this.heldTimer);
    clearTimeout(this.ackTimer);
    this.ackTimer = null;
    this.acks = [];
  }

  async pauseStream() {
    this.paused = true;
    this.loading = false; // the panel drops its bar when it pauses
    clearTimeout(this.loadingTimer);
    clearTimeout(this.redrawTimer);
    clearTimeout(this.resizeTimer);
    // Close the page target immediately so its renderer (~200MB) and any JS/CSS timers drop to 0% CPU right away.
    const tid = this.targetId;
    this.targetId = null;
    const oldWs = this.ws;
    this.ws = null;
    for (const r of this.pending.values()) r(null);
    this.pending.clear();
    if (oldWs) {
      try { oldWs.send(JSON.stringify({ id: ++this.id, method: "Page.stopScreencast", params: {} })); } catch { /* ignore */ }
      try { oldWs.close(); } catch { /* ignore */ }
    }
    if (tid) fetch(`${CDP_URL}/json/close/${encodeURIComponent(tid)}`).catch(() => {});
    for (const f of this.files) fsp.unlink(path.join(FRAMES_DIR, f)).catch(() => {});
    this.files = [];
    this.resetFrames();
    resetIdleTimer();
  }

  // The user (or a load) is changing the page. `redraw` also asks Chrome for a frame if it sends none by itself: a new
  // screencast always starts with one, and it is dropped if nothing changed.
  markActive(redraw = false) {
    this.lastInteractionAt = Date.now();
    this.flushAcks();
    if (redraw) this.redrawSoon();
  }

  redrawSoon() {
    clearTimeout(this.redrawTimer);
    this.redrawTimer = setTimeout(() => { if (!this.paused && !this.closed) this.restartScreencast(); }, REDRAW_MS);
  }

  async openUrl(url, size, opts = {}) {
    const seq = ++this.navSeq;
    if (size?.w && size?.h) {
      this.size = {
        w: Math.max(240, Math.round(num(size.w, 460))),
        h: Math.max(180, Math.round(num(size.h, 640))),
        physW: Math.max(240, Math.round(num(size.physW, size.w))),
        physH: Math.max(180, Math.round(num(size.physH, size.h))),
      };
    }
    if (opts.zoom !== undefined) this.zoom = Math.max(0.35, Math.min(2, num(opts.zoom, 1)));
    if (opts.scheme === "light" || opts.scheme === "dark") this.scheme = opts.scheme;
    this.lastInteractionAt = Date.now();
    this.paused = false;
    clearTimeout(idleTimer);
    this.setLoading(true, true);
    await this.ensureTarget();
    if (this.closed || seq !== this.navSeq) return;
    await this.applyMetrics();
    await this.startStream();
    if (this.closed || seq !== this.navSeq) return;
    this.pendingFloor = true;
    const nav = await this.send("Page.navigate", { url });
    if (nav?.errorText) {
      this.pendingFloor = false;
      this.emit({ t: "error", message: `Failed to load page (${nav.errorText}).` });
      this.setLoading(false);
      return;
    }
    this.url = url;
    await this.sendNavState();
    this.markActive(true);
  }

  async setZoom(zoom) {
    const z = Math.max(0.35, Math.min(2, num(zoom, 1)));
    if (Math.abs(z - this.zoom) < 0.01) return;
    this.zoom = z;
    if (this.paused || this.closed) return;
    await this.applyMetrics();
    await this.startStream();
    this.markActive(true);
  }

  resize({ w, h, physW, physH }) {
    const nw = Math.max(240, Math.round(num(w, this.size.w)));
    const nh = Math.max(180, Math.round(num(h, this.size.h)));
    const pw = Math.max(240, Math.round(num(physW, nw)));
    const ph = Math.max(180, Math.round(num(physH, nh)));
    if (Math.abs(nw - this.size.w) < 2 && Math.abs(nh - this.size.h) < 2 && Math.abs(pw - this.size.physW) < 2 && Math.abs(ph - this.size.physH) < 2) return;
    this.size = { w: nw, h: nh, physW: pw, physH: ph };
    if (this.paused) return;
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(async () => {
      if (this.closed || this.paused) return;
      await this.applyMetrics();
      await this.startStream();
      this.markActive(true);
    }, 80);
  }

  active() { return Date.now() - this.lastInteractionAt < ACTIVE_WINDOW_MS; }

  flushAcks() {
    clearTimeout(this.ackTimer);
    this.ackTimer = null;
    for (const sessionId of this.acks.splice(0)) {
      if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ id: ++this.id, method: "Page.screencastFrameAck", params: { sessionId } }));
    }
  }

  onFrame(b64) {
    if (this.paused || this.closed) return;
    clearTimeout(this.redrawTimer);
    const buf = Buffer.from(b64, "base64"), sig = frameSig(buf);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    // Chrome drops what it draws while it waits for an acknowledgement, which may be the last frame of a change.
    if (this.acks.length) this.redrawSoon();
    this.held = buf;
    this.showHeld();
  }

  // Shows the newest frame now, or a little later if nobody is moving the page or the panel can't keep up. The last frame
  // of a change is never dropped, as no other picture follows it.
  showHeld() {
    clearTimeout(this.heldTimer);
    if (!this.held || this.paused || this.closed) return;
    const now = Date.now();
    const wait = this.sock.writableLength > 131072 ? PASSIVE_MIN_MS : this.active() ? 0 : this.lastShownAt + PASSIVE_MIN_MS - now;
    if (wait > 0) { this.heldTimer = setTimeout(() => this.showHeld(), wait); return; }
    const buf = this.held;
    this.held = null;
    this.lastShownAt = now;
    this.writeFrame(buf);
  }

  // One write at a time, and only the newest frame waits, so frames reach the panel in order.
  async writeFrame(buf) {
    const { vw: w, vh: h } = this.viewDims();
    this.nextFrame = { buf, w, h, epoch: this.epoch };
    if (this.writing) return;
    this.writing = true;
    try {
      for (let f; (f = this.nextFrame);) {
        this.nextFrame = null;
        const name = `v${this.vid}-${++this.fileIdx}.jpg`, full = path.join(FRAMES_DIR, name);
        const ok = await fsp.writeFile(full, f.buf).then(() => true, () => false);
        if (!ok || this.closed || f.epoch !== this.epoch) {
          fsp.unlink(full).catch(() => {});
          continue;
        }
        this.files.push(name);
        while (this.files.length > FRAME_RING) fsp.unlink(path.join(FRAMES_DIR, this.files.shift())).catch(() => {});
        this.emit({ t: "frame", file: `${FRAMES_REL}/${name}`, w: f.w, h: f.h });
      }
    } finally {
      this.writing = false;
    }
  }

  async sendNavState() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const hist = await this.send("Page.getNavigationHistory");
    if (!hist) return;
    const cur = hist.entries?.[hist.currentIndex];
    if (this.pendingFloor && cur?.url && cur.url !== "about:blank") {
      this.backFloor = hist.currentIndex;
      this.pendingFloor = false;
    }
    this.emit({
      t: "nav",
      url: cur?.url || this.url,
      title: cur?.title || "",
      canBack: hist.currentIndex > this.backFloor,
      canForward: hist.currentIndex < (hist.entries?.length ?? 1) - 1,
    });
  }

  onCdp(m) {
    if (m.id && this.pending.has(m.id)) {
      this.pending.get(m.id)(m.result ?? null);
      this.pending.delete(m.id);
      return;
    }
    const p = m.params;
    if (m.method === "Page.screencastFrame") {
      // First of all, so Chrome draws the next frame while this one is decoded and written.
      this.acks.push(p.sessionId);
      if (this.active()) this.flushAcks();
      else this.ackTimer ??= setTimeout(() => this.flushAcks(), PASSIVE_MIN_MS);
      this.onFrame(p.data);
    } else if (m.method === "Page.frameStartedLoading") {
      if (p.frameId === this.mainFrame) this.setLoading(true);
    } else if (m.method === "Page.frameStoppedLoading") {
      // The only end a change of address within the page has: it fires no load event.
      if (p.frameId === this.mainFrame) this.setLoading(false);
    } else if (m.method === "Page.frameNavigated" && !p.frame.parentId) {
      this.mainFrame = p.frame.id;
      this.url = p.frame.url;
      this.markActive();
      this.sendNavState();
    } else if (m.method === "Page.domContentEventFired") {
      this.sendNavState();
      this.markActive(true);
    } else if (m.method === "Page.loadEventFired") {
      this.setLoading(false);
      this.sendNavState();
      this.markActive(true);
    } else if (m.method === "Page.windowOpen" && p?.url && /^https?:|^file:/i.test(p.url)) {
      this.send("Page.navigate", { url: p.url }).catch(() => {});
    } else if (m.method === "Page.javascriptDialogOpening") {
      this.emit({ t: "dialog", kind: p.type, message: String(p.message || "").slice(0, 1500).replace(/[\uD800-\uDBFF]$/, ""), value: p.defaultPrompt || "" });
    } else if (m.method === "Page.javascriptDialogClosed") {
      this.emit({ t: "dialog_closed" });
      this.markActive(true);
    }
  }

  enqueueInput(ev) {
    this.markActive();
    const last = this.pq[this.pq.length - 1];
    if (ev.kind === "mouse" && ev.data.type === "mouseMoved" && last?.kind === "mouse" && last.data.type === "mouseMoved") {
      this.pq[this.pq.length - 1] = ev;
    } else if (ev.kind === "mouse" && ev.data.type === "mouseWheel" && last?.kind === "mouse" && last.data.type === "mouseWheel") {
      last.data.deltaX += ev.data.deltaX;
      last.data.deltaY += ev.data.deltaY;
      last.data.x = ev.data.x;
      last.data.y = ev.data.y;
    } else {
      this.pq.push(ev);
    }
    this.pumpInput();
  }

  async pumpInput() {
    if (this.pBusy) return;
    this.pBusy = true;
    try {
      while (this.pq.length && !this.closed) {
        const ev = this.pq.shift();
        if (ev.kind === "mouse") await this.send("Input.dispatchMouseEvent", ev.data);
        else if (ev.kind === "key") await this.send("Input.dispatchKeyEvent", ev.data);
        else if (ev.kind === "text") await this.send("Input.insertText", { text: ev.text });
      }
    } finally {
      this.pBusy = false;
    }
  }

  async cmd(c) {
    switch (c.t) {
      case "open":
        if (typeof c.url === "string" && c.url) return this.openUrl(c.url, c.size, { zoom: c.zoom, scheme: c.scheme });
        return;
      case "zoom":
        return this.setZoom(c.zoom);
      case "pause":
        return this.pauseStream();
      case "resize":
        return this.resize(c);
      case "back": {
        const hist = await this.send("Page.getNavigationHistory");
        if (!hist || hist.currentIndex <= this.backFloor) return;
        const entry = hist.entries?.[hist.currentIndex - 1];
        if (entry) return this.send("Page.navigateToHistoryEntry", { entryId: entry.id });
        return;
      }
      case "forward": {
        const hist = await this.send("Page.getNavigationHistory");
        const entry = hist?.entries?.[hist.currentIndex + 1];
        if (entry) return this.send("Page.navigateToHistoryEntry", { entryId: entry.id });
        return;
      }
      case "reload":
        return this.send("Page.reload");
      case "mouse":
        return this.enqueueInput({
          kind: "mouse",
          data: {
            type: ["mousePressed", "mouseReleased", "mouseMoved"].includes(c.type) ? c.type : "mouseMoved",
            x: num(c.x),
            y: num(c.y),
            button: ["left", "right", "middle", "none"].includes(c.button) ? c.button : "none",
            buttons: num(c.buttons),
            clickCount: num(c.clickCount),
            modifiers: num(c.modifiers),
          },
        });
      case "wheel":
        return this.enqueueInput({
          kind: "mouse",
          data: {
            type: "mouseWheel",
            x: num(c.x),
            y: num(c.y),
            deltaX: num(c.dx),
            deltaY: num(c.dy),
            modifiers: num(c.modifiers),
          },
        });
      case "key":
        return this.enqueueInput({ kind: "key", data: c.event || {} });
      case "text":
        return this.enqueueInput({ kind: "text", text: String(c.text || "") });
      case "copy": {
        const text = (await this.evalv("String(getSelection())")) || "";
        return this.emit({ t: "copied", text });
      }
      case "cursor": {
        const cursor = (await this.evalv(CURSOR_AT(c.x, c.y))) || "default";
        return this.emit({ t: "cursor", cursor });
      }
      case "dialog":
        return this.send("Page.handleJavaScriptDialog", {
          accept: Boolean(c.accept),
          ...(typeof c.text === "string" ? { promptText: c.text } : {}),
        });
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.loadingTimer);
    clearTimeout(this.heldTimer);
    clearTimeout(this.ackTimer);
    clearTimeout(this.redrawTimer);
    clearTimeout(this.resizeTimer);
    views.delete(this);
    const tid = this.targetId;
    this.targetId = null;
    try { this.ws?.close(); } catch { /* ignore */ }
    if (tid) fetch(`${CDP_URL}/json/close/${encodeURIComponent(tid)}`).catch(() => {});
    for (const f of this.files) fsp.unlink(path.join(FRAMES_DIR, f)).catch(() => {});
    this.files = [];
    resetIdleTimer();
  }
}

const server = net.createServer((sock) => {
  sock.setNoDelay(true);
  let buf = "", view = null;
  const authTimer = setTimeout(() => { if (!view) sock.destroy(); }, 4000);
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    if (!view && buf.length > 4096) return sock.destroy();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { if (!view) return sock.destroy(); continue; }
      if (!view) {
        if (msg?.token !== TOKEN) return sock.destroy();
        if (msg.t === "ping") {
          clearTimeout(authTimer);
          sock.end(JSON.stringify({ t: "pong", ready, version: ENGINE_VERSION, views: views.size }) + "\n");
          return;
        }
        if (msg.t === "shutdown") {
          clearTimeout(authTimer);
          sock.end(JSON.stringify({ ok: true }) + "\n", () => shutdown());
          return;
        }
        if (msg.t !== "hello") return sock.destroy();
        clearTimeout(authTimer);
        view = new BrowserView(sock);
        view.emit({ t: "hello", version: ENGINE_VERSION });
        continue;
      }
      view.cmd(msg).catch((e) => view.emit({ t: "error", message: String(e?.message ?? e) }));
    }
  });
  sock.on("close", () => { clearTimeout(authTimer); if (view) view.close(); });
  sock.on("error", () => {});
});

async function shutdown() {
  if (quitting) return;
  quitting = true;
  clearTimeout(idleTimer);
  for (const v of [...views]) { try { v.sock.destroy(); v.close(); } catch { /* ignore */ } }
  try { server.close(); } catch { /* ignore */ }
  if (browserWs && browserWs.readyState === 1) {
    try { browserWs.send(JSON.stringify({ id: ++bid, method: "Browser.close" })); } catch { /* ignore */ }
  }
  await new Promise((r) => setTimeout(r, 150));
  if (chromePid && alive(chromePid)) {
    try { process.kill(-chromePid, "SIGTERM"); } catch { try { process.kill(chromePid, "SIGTERM"); } catch { /* ignore */ } }
  }
  try { fs.unlinkSync(STATE_PATH); } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const PORT = server.address().port;
fs.writeFileSync(TOKEN_PATH, TOKEN, { mode: 0o600 });
fs.writeFileSync(STATE_PATH, JSON.stringify({ port: PORT, cdpPort: CDP_PORT, pid: process.pid, version: ENGINE_VERSION }));

try {
  await ensureChrome();
  await connectBrowserWs();
  ready = true;
  log(`ready port=${PORT} cdp=${CDP_PORT} pid=${process.pid}`);
  resetIdleTimer();
} catch (e) {
  log("startup failed:", e?.message || e);
  await shutdown();
}
