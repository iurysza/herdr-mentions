#!/usr/bin/env node
// Time the embedded browser daemon the way the panel uses it: over its socket, up to the frame file on disk.
//
//   node bench/browser-live.mjs --daemon <browserd.mjs> [--rounds N] [--url <file:// or http://>] [--json]
//
// Runs in its own temporary app home, so it never touches the live daemon.
//   coldOpen    no daemon: --detach, connect, open, first frame of the page (not about:blank) on disk
//   warmOpen    daemon up: connect, open, first frame of the page
//   reopen      same socket after a pause: open, first frame of the page
//   input       one wheel notch to the next different frame on disk (page is at rest between notches)
//   scroll      2 s of a wheel event every 16 ms: frames per second, gap between frames
// Also: frame size, RSS and CPU of the daemon and every process below it.
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, fb) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : fb; };
const daemon = path.resolve(opt("daemon", "mod/mentions/browserd.mjs"));
const rounds = Number(opt("rounds", 7));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-live-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (a) => {
  const s = [...a].sort((x, y) => x - y), q = (p) => +s[Math.min(s.length - 1, Math.floor(s.length * p))]?.toFixed(1);
  return { n: s.length, median: q(0.5), min: q(0), p95: q(0.95), max: q(1) };
};
const size = { w: 720, h: 800, physW: 720, physH: 800 };

// A tall page that paints a solid, unique colour first, so "the page's frame" cannot be confused with about:blank.
let url = opt("url");
if (!url) {
  const f = path.join(home, "page.html");
  const rows = Array.from({ length: 1500 }, (_, i) => `<p style="background:hsl(${(i * 37) % 360} 60% 40%)">Row ${i} <b>lorem ipsum</b> dolor sit amet, consectetur adipiscing elit</p>`).join("");
  fs.writeFileSync(f, `<!doctype html><title>t</title><style>body{font:15px system-ui;color:#fff;background:#123}p{padding:9px;border-radius:8px}</style>${rows}`);
  url = pathToFileURL(f).href;
}

const detach = () => {
  const r = spawnSync(process.execPath, [daemon, "--detach", "--app-home", home], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
};
const stop = () => spawnSync(process.execPath, [daemon, "--stop", "--app-home", home]);

function client(info) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(info.port, "127.0.0.1");
    sock.setNoDelay(true);
    let buf = "";
    const c = { frames: [], waiters: [], loaded: false, send: (m) => sock.write(JSON.stringify(m) + "\n"), close: () => sock.destroy() };
    sock.on("error", reject);
    sock.on("connect", () => { c.send({ t: "hello", token: info.token }); resolve(c); });
    sock.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (m.t === "nav" && m.url && m.url !== "about:blank") c.navigated = true;
        if (m.t === "error") c.error = m.message;
        if (m.t !== "frame") continue;
        const full = path.join(home, m.file);
        let bytes = 0;
        try { bytes = fs.statSync(full).size; } catch { continue; } // already rotated out
        const f = { at: performance.now(), bytes, full, w: m.w, h: m.h };
        c.frames.push(f);
        c.waiters = c.waiters.filter((w) => !w(f));
      }
    });
    c.next = (ok = () => true, ms = 15000) => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("no frame: " + (c.error ?? "timeout"))), ms);
      c.waiters.push((f) => ok(f) && (clearTimeout(t), res(f), true));
    });
  });
}
// A blank page compresses to almost nothing; the fixture never does.
const isPage = (c) => (f) => c.navigated && f.bytes > 20000;

function tree(pid) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,rss=,cputime=,command="], { encoding: "utf8" }).trim().split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map((m) => ({ pid: +m[1], ppid: +m[2], rss: +m[4], cpu: m[5].split(":").reduce((a, x) => a * 60 + +x, 0), cmd: m[6] }));
  const ids = new Set([pid]);
  for (const r of rows) if (r.cmd.includes(home)) ids.add(r.pid);
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!ids.has(r.pid) && ids.has(r.ppid)) { ids.add(r.pid); grew = true; } }
  const mine = rows.filter((r) => ids.has(r.pid) && r.pid !== process.pid);
  return { rssMB: Math.round(mine.reduce((a, r) => a + r.rss, 0) / 1024), cpu: mine.reduce((a, r) => a + r.cpu, 0), procs: mine.length };
}
const daemonPid = () => JSON.parse(fs.readFileSync(path.join(home, "data/mentions-browser/state.json"), "utf8")).pid;

const out = { daemon, url: url.slice(0, 120), rounds };
try {
  const cold = [], warm = [], again = [], input = [], bytes = [];
  for (let i = 0; i < Math.min(rounds, 5) + 1; i++) {
    stop();
    const t0 = performance.now();
    const c = await client(detach());
    c.send({ t: "open", url, size, zoom: 1, scheme: "dark" });
    const f = await c.next(isPage(c));
    if (i) cold.push(f.at - t0);
    c.close();
  }
  await sleep(300);
  for (let i = 0; i <= rounds; i++) {
    const t0 = performance.now();
    const c = await client(detach.info ??= detach());
    c.send({ t: "open", url, size, zoom: 1, scheme: "dark" });
    const f = await c.next(isPage(c));
    if (i) warm.push(f.at - t0);
    c.close();
    await sleep(150);
  }
  const c = await client(detach.info);
  for (let i = 0; i <= rounds; i++) {
    c.navigated = false;
    const t0 = performance.now();
    c.send({ t: "open", url, size, zoom: 1, scheme: "dark" });
    const f = await c.next(isPage(c));
    if (i) again.push(f.at - t0);
    if (i < rounds) { c.send({ t: "pause" }); await sleep(200); }
  }
  await sleep(1200);
  for (let i = 0; i < rounds * 4; i++) {
    const t0 = performance.now();
    c.send({ t: "wheel", x: 300, y: 300, dx: 0, dy: 120 });
    const f = await c.next();
    input.push(f.at - t0); bytes.push(f.bytes);
    await sleep(450);
  }
  const pid = daemonPid(), before = tree(pid), n0 = c.frames.length, t0 = performance.now();
  for (let i = 0; performance.now() - t0 < 2000; i++) {
    c.send({ t: "wheel", x: 300, y: 300, dx: 0, dy: i % 120 < 60 ? 60 : -60 });
    await sleep(16);
  }
  const secs = (performance.now() - t0) / 1000, fr = c.frames.slice(n0), after = tree(pid);
  out.coldOpenMs = stats(cold); out.warmOpenMs = stats(warm); out.reopenMs = stats(again); out.inputMs = stats(input);
  out.scroll = { fps: +(fr.length / secs).toFixed(1), gapMs: stats(fr.slice(1).map((f, i) => f.at - fr[i].at)), cpuPct: Math.round((after.cpu - before.cpu) / secs * 100) };
  out.frameKB = Math.round(stats(bytes).median / 1024);
  out.active = { rssMB: after.rssMB, procs: after.procs };
  await sleep(1500);
  const i0 = tree(pid), t1 = performance.now();
  await sleep(3000);
  const i1 = tree(pid);
  out.restCpuPct = +((i1.cpu - i0.cpu) / ((performance.now() - t1) / 1000) * 100).toFixed(1);
  c.send({ t: "pause" });
  await sleep(800);
  out.paused = { rssMB: tree(pid).rssMB, procs: tree(pid).procs };
  c.close();
} finally {
  stop();
  await sleep(300);
  fs.rmSync(home, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, args.includes("--json") ? 0 : 2));
