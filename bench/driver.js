// Mentions load benchmark, run inside the live Herdr app (QuickJS, real hc/exec round trips).
// bench/run.sh copies a Mentions build next to this file as impl.js, opens it as a small overlay,
// and this view times the same work the panel does, then writes the results and closes itself.
import { View, div } from "gpui-kit";
import { agents, appHome, checking, closeOverlay, exec, props, readTextFile, writeTextFile } from "herdr";
import { __bench as B } from "./impl.js";

const UI = { view: "turn", q: "", category: "all", opened: {}, sel: null, selFile: null };
const sh = (script, args = [], on = null) => on ? exec("sh", ["-c", script, "sh", ...args], { on }) : exec("sh", ["-c", script, "sh", ...args]);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };

// ---- the panel's refresh body, before the reader existed (main.js @ 2529ce4) ----
function legacy() {
  const memo = { cache: new Map(), branches: new Map(), terminal: null, key: null };
  B.resetHomes?.();
  return {
    memo,
    async fetch(terminal) {
      const agentEntry = agents().find((a) => a.address === terminal) ?? null;
      try { JSON.parse((await readTextFile(`${appHome()}/settings.json`)) || "{}"); } catch { /* defaults */ }
      const prev = memo.cache.get(terminal);
      let session = null, stamp = null;
      if (prev?.session?.file && memo.terminal === terminal && memo.key === prev.session.key) {
        const st = await sh('stat -f "%z:%m" "$1" 2>/dev/null', [prev.session.file], prev.session.on);
        const cur = st.code === 0 ? st.stdout.trim() : "";
        if (cur && cur === prev.stamp) return { unchanged: true };
        if (cur) { session = prev.session; stamp = cur; }
      }
      if (!session) {
        session = await B.resolveSession(terminal, agentEntry);
        if (session.file) {
          const st = await sh('stat -f "%z:%m" "$1" 2>/dev/null', [session.file], session.on);
          stamp = st.code === 0 ? st.stdout.trim() : "";
        }
      }
      const where = `${session.on ?? ""}:${session.cwd ?? ""}`;
      if (session.cwd && !memo.branches.has(where)) {
        const b = await exec("git", ["-C", session.cwd, "rev-parse", "--abbrev-ref", "HEAD"], ...(session.on ? [{ on: session.on }] : []));
        memo.branches.set(where, b.code === 0 ? b.stdout.trim() : null);
      }
      const st = await B.load(session, session.cwd ? memo.branches.get(where) : null);
      if (session.file && stamp) memo.cache.set(terminal, { session, stamp });
      memo.terminal = terminal; memo.key = session.key;
      const v = B.buildView(st.data, UI);
      return { session, turns: st.data.turns.length, entries: st.data.entries.length, rows: v.rows.length };
    },
    // Point the cached session at another file (a copy we append to).
    retarget(terminal, file) {
      const prev = memo.cache.get(terminal);
      memo.cache.set(terminal, { session: { ...prev.session, file, key: file }, stamp: "" });
      memo.key = file;
    },
  };
}

// ---- the reader (main.js after SEE-40), called the way the panel's refresh() calls it ----
function current() {
  B.resetHomes?.();
  const reader = new B.SessionReader();
  let shown = { terminal: null, key: null };
  return {
    reader,
    async fetch(terminal) {
      const agentEntry = agents().find((a) => a.address === terminal) ?? null;
      try { JSON.parse((await readTextFile(`${appHome()}/settings.json`)) || "{}"); } catch { /* defaults */ }
      const shownKey = shown.terminal === terminal ? shown.key : null;
      const cached = shownKey ? null : reader.cached(terminal);
      if (cached) B.buildView(cached.data, UI); // the panel paints its last list for this terminal at once
      const r = await reader.fetch(terminal, agentEntry, { shownKey: cached ? cached.session.key : shownKey });
      if (r.unchanged) return { unchanged: true };
      shown = { terminal, key: r.session.key };
      const v = B.buildView(r.data, UI);
      return { session: r.session, partial: Boolean(r.partial), turns: r.data.turns.length, entries: r.data.entries.length, rows: v.rows.length };
    },
    retarget(terminal, file) { reader.retarget(terminal, file); },
  };
}

async function timed(fn) { const t = Date.now(); const r = await fn(); return { ms: Date.now() - t, r }; }

async function run(cfg) {
  const make = B.SessionReader ? current : legacy;
  const out = { impl: B.SessionReader ? "reader" : "legacy", rounds: cfg.rounds, append: cfg.append, targets: [] };
  for (const tg of cfg.targets) {
    const res = { terminal: tg.terminal, other: tg.other, cold: [], complete: [], unchanged: [], switchBack: [], grown: [], info: null, error: null };
    try {
      for (let i = 0; i < cfg.rounds; i++) {
        const m = make();
        const c = await timed(() => m.fetch(tg.terminal));
        res.cold.push(c.ms);
        // The panel fetches again at once while a result is partial (older turns, text paths to check).
        let done = c.ms, last = c.r;
        for (let k = 0; last.partial && k < 5; k++) { const f = await timed(() => m.fetch(tg.terminal)); done += f.ms; if (!f.r.unchanged) last = f.r; }
        res.complete.push(done);
        res.info ??= { agent: last.session?.agent, file: last.session?.file, how: last.session?.how, on: last.session?.on ?? null, turns: last.turns, entries: last.entries, rows: last.rows, firstPaint: { turns: c.r.turns, entries: c.r.entries } };
        const u = await timed(() => m.fetch(tg.terminal));
        res.unchanged.push(u.ms);
        await m.fetch(tg.other);
        const s = await timed(() => m.fetch(tg.terminal));
        res.switchBack.push(s.ms);
      }
      // Growth: a copy of the session file on its machine, appended to before each poll.
      const on = res.info.on, src = res.info.file;
      const copy = on ? `/tmp/mentions-bench-${tg.terminal.replace(/\W/g, "_")}.jsonl` : `${appHome()}/cache/mentions-bench-${tg.terminal.replace(/\W/g, "_")}.jsonl`;
      await sh('cp "$1" "$2"', [src, copy], on);
      const m = make();
      for (let k = 0; k < 4; k++) await m.fetch(tg.terminal);
      m.retarget(tg.terminal, copy);
      for (let k = 0; k < 4; k++) await m.fetch(tg.terminal); // read the copy in full (and finish any first paint)
      for (let i = 0; i < cfg.rounds; i++) {
        await sh('tail -c "$3" "$1" | tail -n +2 >> "$2"', [src, copy, String(cfg.append)], on);
        const g = await timed(() => m.fetch(tg.terminal));
        res.grown.push(g.ms);
      }
      await sh('rm -f "$1"', [copy], on);
    } catch (e) { res.error = String(e?.stack ?? e); }
    for (const k of ["cold", "complete", "unchanged", "switchBack", "grown"]) res[k + "Median"] = median(res[k]);
    out.targets.push(res);
  }
  return out;
}

export default class MentionsBench extends View {
  init(_p, cx) {
    this.msg = "Mentions bench running…";
    if (checking()) return;
    cx.spawn(async (cx) => {
      const dir = `${appHome()}/mods/mentions-bench`;
      let cfg = null, out;
      try {
        cfg = JSON.parse(await readTextFile(`${dir}/bench.json`));
        out = await run(cfg);
      } catch (e) { out = { error: String(e?.stack ?? e) }; }
      try { await writeTextFile(cfg?.out ?? `${dir}/result.json`, JSON.stringify(out, null, 1), null); } catch { /* run.sh reports the missing file */ }
      closeOverlay(props().overlay);
    });
  }
  render() { return div().p(12).child(this.msg); }
}
