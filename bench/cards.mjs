#!/usr/bin/env node
// Time the Artifacts cards' pictures through the panel's own code (cacheArtifacts in main.js) with real subprocesses:
// real Chrome, sips and shell, in a temporary app home. Only the drawing host is stubbed.
//
//   node bench/cards.mjs --pages <folder of .html> [--rev <git rev>] [--cards 12] [--rounds 5] [--delay 300]
//
//   files.cold    N saved pages, empty picture cache, until the last card has its picture (first: until the first has)
//   files.reopen  a second view on the same cache
//   links.cold    N web links; a loopback server answers each after --delay ms
//   links.reopen  a second view on the same cache
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const rev = opt("rev"), N = Number(opt("cards", 12)), rounds = Number(opt("rounds", 5)), delay = Number(opt("delay", 300));
const app = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-cards-")), modDir = path.join(app, "mods/mentions");
fs.mkdirSync(modDir, { recursive: true });
const read = (f) => rev ? execFileSync("git", ["-C", repo, "show", `${rev}:mod/mentions/${f}`], { encoding: "utf8", maxBuffer: 64 << 20 }) : fs.readFileSync(path.join(repo, "mod/mentions", f), "utf8");
// An older build may start Chrome without these, and macOS may then show a keychain dialog.
let daemon = read("browserd.mjs");
if (!daemon.includes("--password-store=basic")) daemon = daemon.replaceAll('"--no-default-browser-check",', '"--no-default-browser-check", "--use-mock-keychain", "--password-store=basic",');
if (!daemon.includes("--password-store=basic")) throw new Error("this build's Chrome can't be given the mock keychain");
fs.writeFileSync(path.join(modDir, "browserd.mjs"), daemon);
const strip = (s) => s.replace(/^import [^;]*;\r?\n/gm, "").replace(/^export (?!default )/gm, "");
const { elements } = createRequire(import.meta.url)(path.join(repo, "mod/mentions/check-kit.js"));
const el = elements(), make = (k) => (...a) => el(k, a[0]);
let spawned = 0;
const exec = (cmd, argv = [], o = {}) => new Promise((resolve) => {
  spawned++;
  const p = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"], timeout: o.timeout });
  let stdout = "", stderr = "";
  p.stdout.on("data", (d) => { stdout += d; }); p.stderr.on("data", (d) => { stderr += d; });
  p.on("error", (e) => resolve({ code: -1, stdout, stderr: String(e) }));
  p.on("close", (code) => resolve({ code, stdout, stderr }));
});
const input = () => ({ value: () => "", set_value() {}, focus() {}, release() {}, on() {} });
const host = {
  View: class {}, div: make("div"), svg: make("svg"), image: make("image"), h_flex: make("h"), v_flex: make("v"), list: make("list"),
  Input: { new: make("i") }, InputState: { new: input }, ScrollHandle: { new: () => ({}) }, Editor: { new: make("e") }, EditorState: { new: () => ({ release() {} }) }, TextView: { markdown: make("md") },
  exec, home: os.homedir, appHome: () => app, theme: () => ({}), settings: () => ({}), run: () => null, notify() {}, checking: () => false, props: () => ({}),
  layout: () => ({}), focused: () => null, agents: () => [], shared: () => null, setShared() {}, readTextFile: async (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } }, net: {},
  exists: async (p) => fs.existsSync(p),
  resolveNodeBin: async () => process.execPath, console,
};
const names = (s) => [...s.matchAll(/^export (?:async )?(?:function|const|class) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
const load = (src, more, out) => { const c = vm.createContext({ ...host, ...more }); vm.runInContext(src + `\nglobalThis.__o = {${out}};`, c); return c.__o; };
const model = load(strip(read("model.js")), {}, [...names(read("model.js")), "THUMB_H"].join());
const parts = ["fb/color.js", "fb/tip.js", "fb/tokens.js", "fb/button.js", "fb/parts.js"].map((f) => strip(read(f))).join("\n");
const { Mentions } = load(parts + strip(read("panel-focus.js")) + strip(read("main.js")).replace("export default class Mentions", "class Mentions"), model, "Mentions");

async function open(rows) {
  const mod = new Mentions(), tasks = [];
  Object.assign(mod, { qlThumbs: new Map(), htmlTitles: new Map(), excerpts: new Map(), pdfPages: new Map(), externalDomains: [], closed: false, state: {}, cacheId: `b${Math.random()}`.replace(".", ""), cacheSerial: 0 });
  mod.view = () => ({ view: "artifacts", rows });
  const t0 = performance.now(), before = spawned;
  let first = 0;
  const cx = { notify() { first ||= [...mod.qlThumbs.values()].some(Boolean) ? performance.now() - t0 : 0; }, spawn(fn) { tasks.push(Promise.resolve().then(() => fn(cx))); }, timer: { after: (ms, fn) => setTimeout(() => fn(cx), ms) } };
  mod.cacheArtifacts(mod.view(), cx);
  for (let i = 0; i < tasks.length; i++) await tasks[i];
  const pics = [...mod.qlThumbs.values()].filter((p) => p && fs.existsSync(path.join(app, p))).length;
  if (pics !== rows.length) throw new Error(`${pics} of ${rows.length} cards have a picture`);
  return { all: performance.now() - t0, first, spawns: spawned - before };
}
const server = http.createServer((q, r) => setTimeout(() => r.end(`<title>t</title><body style="font:60px system-ui;background:hsl(${q.url.length * 40} 60% 40%)">Page ${q.url}`), delay));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => x.isDirectory() ? walk(path.join(d, x.name)) : x.name.endsWith(".html") ? [path.join(d, x.name)] : []);
const files = walk(path.resolve(opt("pages"))).sort().slice(-N).map((p) => ({ path: p, previewKind: "html", artifact: { stamp: "1" } }));
// 127.0.0.1 written as one number: loopback, but not a spelling the picture cache treats as a page on this Mac.
if (files.length < N) throw new Error(`--pages has only ${files.length} .html files, ${N} are needed`);
const links = Array.from({ length: N }, (_, i) => ({ url: `http://2130706433:${server.address().port}/${i}`, previewKind: "url", isUrl: true }));
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const out = { build: rev ?? "worktree", cards: N, rounds, delay };
try {
  for (const [name, rows] of [["files", files], ["links", links]]) {
    const cold = [], again = [];
    for (let i = 0; i <= rounds; i++) {
      fs.rmSync(path.join(app, "cache"), { recursive: true, force: true });
      const a = await open(rows), b = await open(rows);
      if (i) { cold.push(a); again.push(b); }
    }
    for (const [k, v] of [["cold", cold], ["reopen", again]]) {
      const all = v.map((x) => x.all);
      out[`${name}.${k}`] = { ms: Math.round(med(all)), min: Math.round(Math.min(...all)), max: Math.round(Math.max(...all)), firstMs: Math.round(med(v.map((x) => x.first))), spawns: v[0].spawns };
    }
  }
} finally { server.close(); fs.rmSync(app, { recursive: true, force: true }); }
console.log(JSON.stringify(out));
process.exit(0);
