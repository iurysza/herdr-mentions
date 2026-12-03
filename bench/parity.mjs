// The parser must read real sessions exactly as the old one did, whether fed at once or in pieces.
//
//   node bench/parity.mjs [--rev 2529ce4] [--max 40] [session files...]
//
// With no files it samples recent Pi, Claude Code and Codex sessions from this Mac. For each file it parses the
// last 2 MB with the old model.js (from --rev) and the current one, then feeds the current parser the same bytes
// in random line-aligned pieces, and compares turns and mentions.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const here = path.dirname(new URL(import.meta.url).pathname), repo = path.resolve(here, "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const rev = opt("--rev", "2529ce4"), max = Number(opt("--max", "40"));
const TAIL = 2000000;

const load = (src) => {
  const c = vm.createContext({});
  vm.runInContext(src.replace(/^export (function|const) /gm, "$1 ") + "\nglobalThis.m = { parseSession, createParser: typeof createParser === 'undefined' ? null : createParser, SLIM_PERL: typeof SLIM_PERL === 'undefined' ? null : SLIM_PERL };", c);
  return c.m;
};
const oldM = load(execFileSync("git", ["-C", repo, "show", `${rev}:mod/mentions/model.js`], { encoding: "utf8", maxBuffer: 64 << 20 }));
const newM = load(fs.readFileSync(path.join(repo, "mod/mentions/model.js"), "utf8"));

function sample() {
  const h = os.homedir(), out = [];
  const walk = (dir, depth) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const p = path.join(dir, d.name);
      if (d.isDirectory() && depth > 0) walk(p, depth - 1);
      else if (d.isFile() && d.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(`${h}/.pi/agent/sessions`, 1); walk(`${h}/.claude/projects`, 1); walk(`${h}/.codex/sessions`, 4);
  return out.map((f) => ({ f, s: fs.statSync(f) })).filter((x) => x.s.size > 20000)
    .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs).slice(0, max).map((x) => x.f);
}

const files = args.length ? args : sample();
const canon = (d) => JSON.stringify({ turns: d.turns, entries: d.entries, roots: d.roots });
let bad = 0, tOld = 0, tNew = 0, slimBytes = 0, rawBytes = 0;
for (const f of files) {
  const size = fs.statSync(f).size, fd = fs.openSync(f, "r");
  const n = Math.min(size, TAIL), buf = Buffer.alloc(n);
  fs.readSync(fd, buf, 0, n, size - n); fs.closeSync(fd);
  const tail = buf.toString("utf8"), opts = { cwd: "/Users/u/dev/app", home: os.homedir(), now: 1796300000000, branch: "main" };
  let t = performance.now(); const a = oldM.parseSession(tail, opts); tOld += performance.now() - t;
  t = performance.now(); const b = newM.parseSession(tail, opts); tNew += performance.now() - t;
  // Pieces cut at random newlines, as polls would bring them.
  const p = newM.createParser(opts);
  let i = 0;
  while (i < tail.length) {
    let j = Math.min(tail.length, i + 1 + Math.floor(Math.random() * 200000));
    const nl = tail.indexOf("\n", j); j = nl < 0 ? tail.length : nl + 1;
    p.feed(tail.slice(i, j)); i = j;
  }
  const c = p.snapshot({ now: opts.now });
  // What a linked Mac sends after its Perl filter must parse the same.
  const slim = execFileSync("perl", ["-ne", newM.SLIM_PERL], { input: buf, maxBuffer: 64 << 20 }).toString("utf8");
  const d = newM.parseSession(slim, opts);
  slimBytes += Buffer.byteLength(slim); rawBytes += n;
  const okB = canon(a) === canon(b), okC = canon(a) === canon(c), okD = canon(a) === canon(d);
  if (!okB || !okC || !okD) bad++;
  console.log(`${okB && okC && okD ? "ok  " : "DIFF"} ${okB ? "" : "[one-shot] "}${okC ? "" : "[pieces] "}${okD ? "" : "[perl] "}${a.turns.length} turns ${a.entries.length} mentions  ${Math.round(100 * Buffer.byteLength(slim) / n)}% sent  ${path.basename(path.dirname(f)).slice(0, 30)}/${path.basename(f).slice(0, 40)}`);
}
console.log(`\n${files.length - bad}/${files.length} sessions identical; the filter keeps ${Math.round(100 * slimBytes / rawBytes)}% of the bytes; parse time old ${tOld.toFixed(0)} ms, new ${tNew.toFixed(0)} ms (Node)`);
process.exitCode = bad ? 1 : 0;
