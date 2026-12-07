#!/usr/bin/env node
// mentions-audiod: lightweight local macOS AVAudioPlayer daemon for Mentions inline audio previews.
//
// Why a daemon instead of headless Chromium <audio>:
// - Headless Chromium (chrome-headless-shell / --headless=new) uses a null audio sink and outputs no sound.
// - macOS AVFoundation (via built-in JXA `osascript -l JavaScript`) plays MP3, WAV, M4A, AAC, FLAC natively
//   through CoreAudio with ~90ms startup, real seek/pause/resume/rate/volume, and 0% idle CPU.
//
// Usage:
//   node audiod.mjs --detach --app-home <dir>   start if needed, print JSON { ok, port, token }
//   node audiod.mjs --app-home <dir>            run daemon in foreground
//   node audiod.mjs --stop --app-home <dir>     stop running daemon and audio player

import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ENGINE_VERSION = 1;
const IDLE_EXIT_MS = 2 * 60 * 1000;

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const APP_HOME = opt("app-home") || path.join(os.homedir(), ".config", "herdr-app");
const DATA_DIR = path.join(APP_HOME, "data", "mentions-audio");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const TOKEN_PATH = path.join(DATA_DIR, "token");
const LOG_PATH = path.join(DATA_DIR, "daemon.log");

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

if (flag("stop")) {
  await stopExisting();
  process.stdout.write(JSON.stringify({ ok: true }) + "\n");
  process.exit(0);
}

if (flag("detach")) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const existing = readState(), existingToken = readToken();
  if (existing?.port && existingToken && existing.version === ENGINE_VERSION && alive(existing.pid)) {
    const pong = await pingDaemon(existing.port, existingToken);
    if (pong?.ok && pong.version === ENGINE_VERSION) {
      process.stdout.write(JSON.stringify({ ok: true, port: existing.port, token: existingToken }) + "\n");
      process.exit(0);
    }
  }
  if (existing?.pid && alive(existing.pid)) await stopExisting();
  const self = fileURLToPath(import.meta.url);
  const logFd = fs.openSync(LOG_PATH, "a");
  const child = spawn(process.execPath, [self, "--app-home", APP_HOME], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const st = readState(), tk = readToken();
    if (st?.port && tk && st.version === ENGINE_VERSION && alive(st.pid)) {
      const pong = await pingDaemon(st.port, tk, 300);
      if (pong?.ok) {
        process.stdout.write(JSON.stringify({ ok: true, port: st.port, token: tk }) + "\n");
        process.exit(0);
      }
    }
  }
  process.stdout.write(JSON.stringify({ ok: false, error: "Audio daemon did not start in time." }) + "\n");
  process.exit(1);
}

// ---------- Foreground daemon ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const log = (...xs) => {
  const ts = new Date().toISOString().slice(11, 23);
  try { fs.appendFileSync(LOG_PATH, `${ts} ${xs.join(" ")}\n`); } catch { /* ignore */ }
};

const JXA_PLAYER = `
ObjC.import("Foundation");
ObjC.import("AVFoundation");
ObjC.import("stdlib");

const out = $.NSFileHandle.fileHandleWithStandardOutput;
const writeLine = (obj) => {
  const str = JSON.stringify(obj) + "\\n";
  out.writeData($(str).dataUsingEncoding($.NSUTF8StringEncoding));
};

let player = null;
let curPath = "";
let wasPlaying = false;
let rate = 1.0;
let volume = 1.0;
let buf = "";

function emitState(ended = false) {
  if (!player) {
    writeLine({ t: "state", path: "", playing: false, time: 0, duration: 0, rate, volume, ended: false });
    return;
  }
  const playing = Boolean(player.playing);
  const duration = Number(player.duration) || 0;
  const time = ended ? duration : Math.max(0, Math.min(duration, Number(player.currentTime) || 0));
  writeLine({ t: "state", path: curPath, playing, time, duration, rate, volume, ended });
}

function handle(cmd) {
  if (cmd.t === "quit") {
    if (player) { player.stop; player = null; }
    $.exit(0);
  }
  if (cmd.t === "stop") {
    if (player) { player.stop; player = null; }
    curPath = "";
    wasPlaying = false;
    emitState(false);
    return;
  }
  if (cmd.t === "volume") {
    const v = Number(cmd.volume);
    if (Number.isFinite(v)) volume = Math.max(0, Math.min(1.0, v));
    if (player) player.volume = volume;
    emitState(false);
    return;
  }
  if (cmd.t === "rate") {
    const r = Number(cmd.rate);
    if (Number.isFinite(r)) rate = Math.max(0.5, Math.min(2.0, r));
    if (player) player.rate = rate;
    emitState(false);
    return;
  }
  if (cmd.t === "load") {
    if (player) { player.stop; player = null; }
    wasPlaying = false;
    curPath = String(cmd.path || "");
    const url = $.NSURL.fileURLWithPath(curPath);
    const err = Ref();
    const p = $.AVAudioPlayer.alloc.initWithContentsOfURLError(url, err);
    if (!p || p.isNil()) {
      const msg = err[0] && !err[0].isNil() ? err[0].localizedDescription.js : "Could not load this audio file.";
      writeLine({ t: "error", path: curPath, message: msg });
      return;
    }
    p.enableRate = true;
    p.rate = rate;
    p.volume = volume;
    p.prepareToPlay;
    player = p;
    if (cmd.autoplay) {
      player.play;
      wasPlaying = Boolean(player.playing);
    }
    emitState(false);
    return;
  }
  if (!player) return;
  if (cmd.t === "play") {
    const dur = Number(player.duration) || 0;
    if (dur > 0 && Number(player.currentTime) >= dur - 0.05) player.currentTime = 0;
    player.rate = rate;
    player.volume = volume;
    player.play;
    wasPlaying = Boolean(player.playing);
    emitState(false);
  } else if (cmd.t === "pause") {
    player.pause;
    wasPlaying = false;
    emitState(false);
  } else if (cmd.t === "toggle") {
    if (player.playing) {
      player.pause;
      wasPlaying = false;
    } else {
      const dur = Number(player.duration) || 0;
      if (dur > 0 && Number(player.currentTime) >= dur - 0.05) player.currentTime = 0;
      player.rate = rate;
      player.volume = volume;
      player.play;
      wasPlaying = Boolean(player.playing);
    }
    emitState(false);
  } else if (cmd.t === "seek") {
    const dur = Number(player.duration) || 0;
    const t = Math.max(0, Math.min(dur, Number(cmd.time) || 0));
    player.currentTime = t;
    emitState(false);
  }
}

ObjC.registerSubclass({
  name: "MentionsAudioBridge",
  methods: {
    "onData:": {
      types: ["void", ["id"]],
      implementation: function(note) {
        const data = note.userInfo.objectForKey($.NSFileHandleNotificationDataItem);
        if (!data || data.isNil() || Number(data.length) === 0) {
          if (player) { player.stop; player = null; }
          $.exit(0);
        }
        const nsStr = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
        if (nsStr && !nsStr.isNil()) buf += nsStr.js;
        let nl;
        while ((nl = buf.indexOf("\\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try { handle(JSON.parse(line)); } catch (e) { writeLine({ t: "error", message: String(e) }); }
        }
        stdinFh.readInBackgroundAndNotify;
      }
    },
    "onTick:": {
      types: ["void", ["id"]],
      implementation: function() {
        if (player && wasPlaying) {
          const playing = Boolean(player.playing);
          if (!playing) {
            wasPlaying = false;
            emitState(true);
          } else {
            emitState(false);
          }
        }
      }
    }
  }
});

const bridge = $.MentionsAudioBridge.alloc.init;
const stdinFh = $.NSFileHandle.fileHandleWithStandardInput;
$.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(
  bridge, "onData:", $.NSFileHandleReadCompletionNotification, stdinFh
);
stdinFh.readInBackgroundAndNotify;
$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.15, bridge, "onTick:", $(), true);
writeLine({ t: "ready" });
$.NSRunLoop.currentRunLoop.run;
`;

const TOKEN = crypto.randomBytes(24).toString("hex");
let quitting = false;
let idleTimer = null;
let worker = null;
let workerReady = false;
let workerQueue = [];
let workerBuf = "";
let activeClient = null;
let lastPlaying = false;
const clients = new Set();

function emitTo(sock, obj) {
  if (!sock || sock.destroyed) return;
  try { sock.write(JSON.stringify(obj) + "\n"); } catch { /* ignore */ }
}

function resetIdleTimer() {
  clearTimeout(idleTimer);
  if (!lastPlaying && !quitting) {
    idleTimer = setTimeout(() => {
      if (!lastPlaying && clients.size === 0) {
        log("idle timeout; shutting down");
        shutdown();
      } else if (!lastPlaying && worker) {
        stopWorker();
      }
    }, IDLE_EXIT_MS);
    idleTimer.unref();
  }
}

function stopWorker() {
  if (!worker) return;
  const w = worker;
  worker = null;
  workerReady = false;
  workerQueue = [];
  workerBuf = "";
  lastPlaying = false;
  try { w.stdin.write(JSON.stringify({ t: "quit" }) + "\n"); } catch { /* ignore */ }
  try { w.stdin.end(); } catch { /* ignore */ }
  setTimeout(() => { try { w.kill("SIGTERM"); } catch { /* ignore */ } }, 300).unref();
}

function ensureWorker() {
  if (worker) return;
  workerReady = false;
  workerBuf = "";
  const child = spawn("osascript", ["-l", "JavaScript", "-e", JXA_PLAYER], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  worker = child;
  child.stdout.on("data", (d) => {
    workerBuf += d.toString("utf8");
    let nl;
    while ((nl = workerBuf.indexOf("\n")) >= 0) {
      const line = workerBuf.slice(0, nl).trim();
      workerBuf = workerBuf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.t === "ready") {
        workerReady = true;
        const queued = workerQueue;
        workerQueue = [];
        for (const cmd of queued) sendToWorker(cmd);
        continue;
      }
      if (msg.t === "state") {
        lastPlaying = Boolean(msg.playing);
        resetIdleTimer();
      }
      if (activeClient) emitTo(activeClient, msg);
    }
  });
  child.stderr.on("data", (d) => {
    const s = d.toString("utf8").trim();
    if (s) log("jxa stderr:", s);
  });
  child.on("exit", (code) => {
    if (worker === child) {
      worker = null;
      workerReady = false;
      workerQueue = [];
      lastPlaying = false;
      if (code && activeClient) emitTo(activeClient, { t: "error", message: "Audio player exited unexpectedly." });
    }
  });
  child.on("error", (err) => {
    log("jxa error:", err?.message || String(err));
    if (worker === child) {
      worker = null;
      workerReady = false;
      workerQueue = [];
      lastPlaying = false;
    }
    if (activeClient) emitTo(activeClient, { t: "error", message: `Audio player unavailable: ${err?.message || err}` });
  });
}

function sendToWorker(cmd) {
  if (!worker) ensureWorker();
  if (!workerReady) {
    workerQueue.push(cmd);
    return;
  }
  try { worker.stdin.write(JSON.stringify(cmd) + "\n"); } catch { /* ignore */ }
}

const server = net.createServer((sock) => {
  sock.setNoDelay(true);
  let authed = false;
  let buf = "";

  const cleanup = () => {
    clients.delete(sock);
    if (activeClient === sock) {
      activeClient = null;
      if (worker) sendToWorker({ t: "stop" });
      lastPlaying = false;
    }
    resetIdleTimer();
  };

  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!authed) {
        if (msg.token !== TOKEN) { sock.destroy(); return; }
        if (msg.t === "ping") {
          sock.end(JSON.stringify({ ok: true, version: ENGINE_VERSION, pid: process.pid }) + "\n");
          return;
        }
        if (msg.t === "shutdown") {
          sock.end(JSON.stringify({ ok: true }) + "\n", () => shutdown());
          return;
        }
        if (msg.t === "auth") {
          authed = true;
          clients.add(sock);
          emitTo(sock, { t: "authed" });
          continue;
        }
        sock.destroy();
        return;
      }
      if (msg.t === "load") {
        activeClient = sock;
        clearTimeout(idleTimer);
        sendToWorker({ t: "load", path: String(msg.path || ""), autoplay: Boolean(msg.autoplay) });
      } else if (msg.t === "stop") {
        if (activeClient === sock) {
          activeClient = null;
          if (worker) sendToWorker({ t: "stop" });
          lastPlaying = false;
          resetIdleTimer();
        }
      } else if (["play", "pause", "toggle", "seek", "rate", "volume"].includes(msg.t)) {
        if (activeClient === sock && worker) sendToWorker(msg);
      }
    }
  });

  sock.on("close", cleanup);
  sock.on("error", cleanup);
});

function shutdown() {
  if (quitting) return;
  quitting = true;
  clearTimeout(idleTimer);
  stopWorker();
  for (const s of clients) try { s.destroy(); } catch {}
  clients.clear();
  try { server.close(); } catch {}
  try { fs.unlinkSync(STATE_PATH); } catch {}
  setTimeout(() => process.exit(0), 150).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  fs.writeFileSync(TOKEN_PATH, TOKEN, { mode: 0o600 });
  fs.writeFileSync(STATE_PATH, JSON.stringify({ version: ENGINE_VERSION, pid: process.pid, port }), { mode: 0o600 });
  log(`ready port=${port} pid=${process.pid}`);
  resetIdleTimer();
});
