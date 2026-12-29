#!/usr/bin/env node
// What the live preview must do, checked against a real Chrome in a temporary app home (never the live daemon):
//   node bench/browser-behavior.mjs [--daemon <browserd.mjs>]
// Every frame, moving or still, is a 2x JPEG of one quality (same size, same quantisation tables), so nothing flickers; the
// last frame shows the page as it ended; hover, click, typing, wheel, zoom, resize, dialogs and pause work; a page that
// animates by itself is drawn at about 4 fps; and a page, a scroller in it and an iframe stop dead at their ends.
// It tests the browser the daemon picks. For the installed Chrome instead of Playwright's, run it with HOME set to an empty folder.
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const i = process.argv.indexOf("--daemon");
const daemon = path.resolve(i > 0 ? process.argv[i + 1] : "mod/mentions/browserd.mjs");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-behavior-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (flag) => spawnSync(process.execPath, [daemon, flag, "--app-home", home], { encoding: "utf8" });
const size = { w: 720, h: 800, physW: 720, physH: 800 };
const page = (name, html) => { const f = path.join(home, name); fs.writeFileSync(f, `<!doctype html><meta charset=utf8>${html}`); return pathToFileURL(f).href; };
const rows = Array.from({ length: 800 }, (_, n) => `<p style="background:hsl(${(n * 37) % 360} 60% 40%)">Row ${n} <b>lorem ipsum</b> dolor sit amet</p>`).join("");
const style = "<style>body{margin:0;font:15px system-ui;color:#fff;background:#123}#h,#c,#a,input{display:block;height:40px;width:300px;margin:0;border:0;padding:0}#h:hover{background:#c33}</style>";
const main = page("main.html", `${style}<title>start</title><div id=h>hover</div><button id=c onclick="document.title='clicked';this.style.background='#3c3'">click</button><input id=i oninput="document.title='typed '+this.value"><button id=a onclick="alert('hi');document.title='after alert'">alert</button>${rows}<script>addEventListener('scroll',()=>document.title='scrolled '+(scrollY>0));addEventListener('resize',()=>document.title='w'+innerWidth)</script>`);
const finite = page("finite.html", `${style}<div id=n style="font-size:200px">0</div><script>window.go=()=>{let n=0;const t=()=>{document.getElementById('n').textContent=++n;if(n<150)requestAnimationFrame(t)};t()}</script>`);
const spinner = page("spin.html", `${style}<style>@keyframes s{to{transform:rotate(1turn)}}#s{width:80px;height:80px;background:linear-gradient(red,blue);animation:s 1s linear infinite}</style><div id=s></div>`);
const nested = page("nested.html", `${style}<div style="height:300px;overflow:auto">${rows}</div>${rows}`);
const framed = page("framed.html", `${style}<iframe src="${main}" style="display:block;width:100%;height:300px;border:0"></iframe>${rows}`);

// The picture's type and size, and its quantisation tables: two JPEGs of different quality have different ones.
function dims(f) {
  const b = f.buf, q = [];
  if (b.readUInt32BE(0) === 0x89504e47) return { type: "png", w: b.readUInt32BE(16), h: b.readUInt32BE(20), q: "" };
  for (let o = 2; o < b.length;) {
    const m = b[o + 1], len = b.readUInt16BE(o + 2);
    if (m === 0xdb) q.push(b.toString("hex", o + 4, o + 2 + len));
    if (m >= 0xc0 && m <= 0xc3) return { type: "jpeg", w: b.readUInt16BE(o + 7), h: b.readUInt16BE(o + 5), q: q.join() };
    o += 2 + len;
  }
  return { type: "?" };
}
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };

try {
  const started = run("--detach");
  if (started.status !== 0) throw new Error(started.stderr);
  const info = JSON.parse(started.stdout), sock = net.connect(info.port, "127.0.0.1"), frames = [], msgs = [];
  const send = (m) => sock.write(JSON.stringify(m) + "\n");
  let buf = "";
  sock.on("data", (d) => {
    buf += d;
    for (let n; (n = buf.indexOf("\n")) >= 0; buf = buf.slice(n + 1)) {
      const m = JSON.parse(buf.slice(0, n));
      if (m.t !== "frame") { msgs.push(m); continue; }
      const f = { at: Date.now(), w: m.w, h: m.h, buf: fs.readFileSync(path.join(home, m.file)), n: Number(/-(\d+)\./.exec(m.file)[1]) };
      frames.push(Object.assign(f, { px: dims(f) }));
    }
  });
  send({ t: "hello", token: info.token });
  const evaluate = async (expression) => {
    const tab = (await (await fetch(`http://127.0.0.1:${info.cdpPort}/json/list`)).json()).find((t) => t.url.startsWith("file:"));
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    const got = new Promise((r) => { ws.onmessage = (e) => r(JSON.parse(e.data).result?.result?.value); });
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const v = await got;
    ws.close();
    return v;
  };
  // Do something, wait until it settles, and report the frames it made.
  const act = async (f, ms = 900) => { const n = frames.length, t = Date.now(); await f(); await sleep(ms); return frames.slice(n).map((x) => ({ ...x, ms: x.at - t })); };
  const settled = (fr, w = 1440, h = 1600) => { const l = fr.at(-1); return Boolean(l && fr.every((f) => f.px.type === "jpeg") && l.px.w === w && l.px.h === h); };
  const say = (fr) => fr.length > 6 ? `${fr.length} frames, last at ${fr.at(-1).ms} ms` : fr.map((f) => `${f.px.type} ${f.px.w}x${f.px.h} ${f.buf.length >> 10}KB@${f.ms}ms`).join(", ");
  const mouse = (type, x, y, button = "none", buttons = 0) => send({ t: "mouse", type, x, y, button, buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const click = (x, y) => { mouse("mousePressed", x, y, "left", 1); mouse("mouseReleased", x, y, "left", 0); };

  let fr = await act(() => send({ t: "open", url: main, size, zoom: 1, scheme: "dark" }), 1500);
  ok("open ends on a 2x JPEG", settled(fr), say(fr));
  fr = await act(() => {}, 1500);
  ok("a still page sends nothing", fr.length === 0, say(fr));
  mouse("mouseMoved", 500, 700); await sleep(600);
  fr = await act(() => mouse("mouseMoved", 50, 20));
  ok("hover: one 2x JPEG and no second picture", settled(fr) && fr.length === 1, say(fr));
  fr = await act(() => click(50, 60));
  ok("click reaches the page and settles", await evaluate("document.title") === "clicked" && settled(fr), say(fr));
  fr = await act(async () => { click(50, 100); await sleep(50); send({ t: "text", text: "héllo" }); });
  ok("typing reaches the page and settles", await evaluate("document.title") === "typed héllo" && settled(fr), say(fr));
  fr = await act(() => click(50, 140), 500);
  ok("alert is reported", msgs.some((m) => m.t === "dialog" && m.message === "hi"));
  fr = await act(() => send({ t: "dialog", accept: true }));
  ok("page goes on after the alert", await evaluate("document.title") === "after alert", say(fr));
  fr = await act(async () => { for (let k = 0; k < 90; k++) { send({ t: "wheel", x: 300, y: 500, dx: 0, dy: 40 }); await sleep(16); } }, 1000);
  const kb = fr.map((f) => f.buf.length >> 10).sort((a, b) => a - b), looks = new Set(frames.slice(-fr.length - 6).map((f) => `${f.px.type} ${f.px.w}x${f.px.h} ${f.px.q}`));
  ok("hover, click, typing, scroll and rest share one size and quality", fr.length > 40 && looks.size === 1 && settled(fr), `${fr.length} scroll frames, median ${kb[kb.length >> 1]} KB, ${looks.size} encoding`);
  ok("no late picture after the scroll", fr.at(-1).ms < 1900, `last at ${fr.at(-1).ms} ms`);
  // What the panel is left with is the page as it stands: the same bytes a new stream starts with.
  const rest = fr.at(-1);
  await act(() => send({ t: "pause" }), 300);
  send({ t: "open", url: main, size, zoom: 1, scheme: "dark" }); await sleep(1200);
  await act(async () => { for (let k = 0; k < 40; k++) { send({ t: "wheel", x: 300, y: 500, dx: 0, dy: 90 }); await sleep(8); } }, 1000);
  ok("the last scroll frame is the page as it ended", rest.buf.equals(frames.at(-1).buf), `scrollY ${await evaluate("scrollY")}`);
  ok("frames arrive in order", frames.every((f, k) => !k || f.n > frames[k - 1].n));
  fs.writeFileSync(path.join(home, "last.jpg"), rest.buf);
  ok("the picture decodes", execFileSync("sips", ["-g", "pixelWidth", path.join(home, "last.jpg")], { encoding: "utf8" }).includes("1440"));
  fr = await act(() => send({ t: "zoom", zoom: 1.5 }));
  ok("zoomed in: 2x of a 480 px layout, and no second size", settled(fr, 960, 1066) && fr.at(-1).w === 480 && new Set(fr.map((f) => f.px.w)).size === 1, say(fr));
  fr = await act(() => send({ t: "zoom", zoom: 0.5 }));
  ok("zoomed out: the panel's own pixels, with a 1440 px layout", settled(fr) && fr.at(-1).w === 1440, say(fr));
  fr = await act(() => send({ t: "zoom", zoom: 1 }));
  fr = await act(() => send({ t: "resize", w: 500, h: 600, physW: 500, physH: 600 }));
  ok("resize settles at the new size", settled(fr, 1000, 1200) && fr.at(-1).w === 500, say(fr));
  await act(() => send({ t: "open", url: finite, size, zoom: 1, scheme: "dark" }), 1200);
  const ends = [];
  for (let k = 0; k < 6; k++) {
    await evaluate("go()"); await sleep(3600 + k * 37);
    const last = frames.at(-1).buf;
    await act(() => send({ t: "zoom", zoom: 0.5 }), 900); await act(() => send({ t: "zoom", zoom: 1 }), 900);
    ends.push(last.equals(frames.at(-1).buf));
  }
  ok("an animation that stops by itself leaves its last frame", ends.every(Boolean), ends.join(" "));
  // Past an end nothing may move: a rubber band draws dozens of frames while scrollY stays put, so frames are what's counted.
  // Two at most, as a late repaint of the same page is no bounce.
  const wheel = (dy, dx = 0, y = 150, n = 30) => act(async () => { for (let k = 0; k < n; k++) { send({ t: "wheel", x: 300, y, dx, dy }); await sleep(16); } }, 1000);
  const looksOf = (fr) => new Set(fr.map((f) => f.buf.toString("base64"))).size;
  const still = async (name, ...a) => { const n = looksOf(await wheel(...a)); ok(`no bounce: ${name}`, n <= 2, `${n} different frames`); };
  await act(() => send({ t: "open", url: main, size, zoom: 1, scheme: "dark" }), 1500);
  await still("up past the top, first scroll on the page", -80);
  fr = await wheel(40);
  ok("scrolling still moves smoothly", await evaluate("scrollY") === 1200 && looksOf(fr) >= 20, `scrollY ${await evaluate("scrollY")}, ${looksOf(fr)} different frames`);
  await evaluate("scrollTo(0, 1e9)"); await sleep(600);
  await still("down past the end", 80);
  ok("stays at the end", await evaluate("Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 1"));
  await still("sideways", 0, 80);
  for (const [name, url] of [["a scroller in the page", nested], ["an iframe", framed]]) {
    await act(() => send({ t: "open", url, size, zoom: 1, scheme: "dark" }), 1500);
    await still(`up past the top of ${name}`, -80);
  }
  fr = await act(() => send({ t: "open", url: spinner, size, zoom: 1, scheme: "dark" }), 1500);
  fr = await act(() => {}, 3000);
  ok("a page that animates by itself: about 4 frames a second", fr.length >= 8 && fr.length <= 13 && fr.every((f) => f.px.w === 1440), `${fr.length} in 3 s`);
  fr = await act(() => send({ t: "pause" }), 200);
  fr = await act(() => {}, 700);
  ok("pause stops the frames", fr.length === 0);
  ok("pause leaves no frame files", fs.readdirSync(path.join(home, "cache/mentions-browser")).length === 0);
  fr = await act(() => send({ t: "open", url: main, size, zoom: 1, scheme: "dark" }), 1200);
  ok("reopen ends on a 2x JPEG", settled(fr), say(fr));
  ok("no errors", !msgs.some((m) => m.t === "error"));
  sock.destroy();
} catch (e) {
  ok(String(e?.stack ?? e), false);
} finally {
  run("--stop");
  await sleep(400);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
process.exit(failed ? 1 : 0);
