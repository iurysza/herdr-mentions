// Multi-agent session resolution and loading in main.js: `node mod/mentions/check-sessions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8")
  .replace(/^import [^;]*;\r?\n/gm, "")
  .replace(/^export (function|const) /gm, "$1 ");

const source = strip("model.js") + "\n" + strip("panel-focus.js") + "\n" + strip("fb/tokens.js") + "\n" + strip("main.js")
  .replace("export default class Mentions", "globalThis.Mentions = class Mentions")
  + "\nglobalThis.__api = { resolveSession, load, sh, machineHome, remoteHomes, SessionReader, READ_FULL, READ_MORE, READ_RANGE, CHECK_FILES, FIRST_KEEP, load };";
const CHECK_FILES_SRC = 'for p; do [ -f "$p" ] && printf "%s\\0" "$p"; done; exit 0';

const HOME = "/Users/u";
const CWD = "/Users/u/dev/app";

// A linked Mac's large reads come back packed (PACKED/UNPACK in main.js): the fake host packs the answer the
// script would give and unpacks the file the reader writes, so tests answer the plain script.
const zlib = require("node:zlib");
function harness({ info, agentEntry = null, onExec, gets = [] }) {
  const files = new Map();
  const ctx = vm.createContext({
    View: class {}, Date, encodeURI,
    home: () => HOME, appHome: () => "/app",
    writeTextFile: async (p, text) => { files.set(p, text); return null; },
    hc: async (args) => {
      assert.equal(args[0], "get");
      gets.push(args[1]);
      return { code: 0, stdout: JSON.stringify(info), stderr: "" };
    },
    exec: async (cmd, args, opts) => {
      const script = cmd === "sh" ? args[1] : "";
      if (script.startsWith('base64 -d -i "$1"')) return { code: 0, stdout: zlib.gunzipSync(Buffer.from(files.get(args[3]), "base64")).toString("utf8"), stderr: "" };
      const packed = /^SPAN_PERL='[^']*'\no=\$\(mktemp\)[^\n]*\n\(\n([\s\S]*)\n\) > "\$o"; rc=\$\?\n/.exec(script);
      if (!packed) return onExec(cmd, args, opts);
      const inner = await onExec(cmd, [args[0], script.slice(0, script.indexOf("'\n", 11) + 2) + packed[1], ...args.slice(2)], opts);
      return { ...inner, stdout: inner.stdout ? zlib.gzipSync(inner.stdout).toString("base64") : "" };
    },
    agents: () => (agentEntry ? [agentEntry] : []),
  });
  vm.runInContext(source, ctx);
  return ctx.__api;
}

let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log("ok  " + name); }

(async () => {
  await check("the reader marks a tool's file gone only after a check, and asks again for it later", async () => {
    let onDisk = new Set(["/w/keep.md"]), asked = [];
    const { SessionReader } = harness({ info: {}, onExec: (cmd, args) => {
      if (cmd === "sh" && args[1] === CHECK_FILES_SRC) { asked.push(args.slice(3)); return { code: 0, stdout: args.slice(3).filter((p) => onDisk.has(p)).map((p) => p + "\0").join(""), stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    } });
    const ent = (path, soft = false) => ({ fk: path, path, name: path.split("/").pop(), kind: "M", soft, isUrl: false, ts: 1, turn: "t" });
    const reader = new SessionReader();
    const e = reader.entry({ key: "k", file: "/s.jsonl", cwd: "/w" }, "");
    e.parser = { snapshot: () => ({ roots: {}, turns: [{ id: "t", ts: 1 }], entries: [ent("/w/keep.md"), ent("/tmp/gone.png"), ent("/w/maybe.md", true)], now: 2 }) };
    const first = await reader.result(e, false);
    assert.ok(first.data.entries.every((x) => !x.gone), "first paint: nothing asked yet, nothing gone");
    assert.ok(!first.data.entries.some((x) => x.path === "/w/maybe.md"), "unchecked text paths still wait");
    assert.equal(first.partial, true, "first paint asks for a second, checked read");
    assert.equal(asked.length, 0);
    const second = await reader.result(e, true);
    const byPath = Object.fromEntries(second.data.entries.map((x) => [x.path, x]));
    assert.equal(byPath["/tmp/gone.png"].gone, true);
    assert.ok(!byPath["/w/keep.md"].gone);
    assert.ok(!byPath["/w/maybe.md"], "a missing text path still drops out as before");
    // Back on disk later: the next check after the recheck window brings it back.
    onDisk.add("/tmp/gone.png");
    e.seen.set("/tmp/gone.png", { ok: false, at: 0 });
    const third = await reader.result(e, true);
    assert.ok(!third.data.entries.find((x) => x.path === "/tmp/gone.png").gone, "recheck restores it");
  });

  await check("AGY resolves via lsof presence lock and handles empty new transcript gracefully", async () => {
    const id = "d83e9df2-97c7-4e6c-97c0-ddedfa46399c";
    const { resolveSession, load } = harness({
      info: { cwd: CWD, status: { app: "antigravity" }, foreground: { pid: 123, argv: ["agy"], name: "agy" } },
      onExec: (cmd, args) => {
        if (cmd === "lsof") return { code: 0, stdout: `p123\nn${HOME}/.gemini/antigravity-cli/presence/${id}.lock\n`, stderr: "" };
        if (cmd === "sh" && args[1].includes('[ -f "$1" ] || exit 3')) return { code: 3, stdout: "", stderr: "" };
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });
    const s = await resolveSession("t1g7");
    assert.equal(s.agent, "agy");
    assert.equal(s.file, `${HOME}/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`);
    assert.equal(s.how, "presence lock");
    const loaded = await load(s, "main");
    assert.equal(loaded.data.entries.length, 0);
    assert.equal(loaded.time, "—");
  });

  await check("AGY falls back to conversation_summaries.db when lsof has no lock", async () => {
    const id = "af13130a-83c2-484c-bc47-9d5db9e98ee0";
    const { resolveSession } = harness({
      info: { cwd: CWD, status: { app: "antigravity" }, foreground: { pid: 124, argv: ["agy"] } },
      onExec: (cmd) => {
        if (cmd === "lsof") return { code: 0, stdout: "", stderr: "" };
        if (cmd === "sqlite3") return { code: 0, stdout: id + "\n", stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("t1fm");
    assert.equal(s.agent, "agy");
    assert.equal(s.how, "conversation_summaries.db");
    assert.ok(s.file.includes(id));
  });

  await check("Claude Code resolves via ~/.claude/sessions/<pid>.json", async () => {
    const sid = "a3bee157-c0dd-4531-9a01-1024ac26cfbd";
    const expected = `${HOME}/.claude/projects/-Users-u-dev-app/${sid}.jsonl`;
    const { resolveSession } = harness({
      info: { cwd: CWD, status: { app: "claude-code" }, foreground: { pid: 64780, argv: ["claude"], name: "2.1.322" } },
      onExec: (cmd, args) => {
        if (cmd === "sh" && args[3] === `${HOME}/.claude/sessions/64780.json`) {
          return { code: 0, stdout: JSON.stringify({ pid: 64780, sessionId: sid, cwd: CWD }), stderr: "" };
        }
        if (cmd === "sh" && args[1].includes('[ -f "$1" ]') && args[3] === expected) {
          return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("t1fx");
    assert.equal(s.agent, "claude");
    assert.equal(s.file, expected);
    assert.equal(s.how, "claude pid session");
  });

  await check("Codex resolves via thread-writer-locks + state_5.sqlite", async () => {
    const tid = "01a22231-ed87-7ac0-bfe9-6af0a3dca6fe";
    const rollout = `${HOME}/.codex/sessions/2026/11/28/rollout-2026-11-28T13-47-07-${tid}.jsonl`;
    const { resolveSession } = harness({
      info: { cwd: CWD, status: { app: "codex" }, foreground: { pid: 555, argv: ["codex"] } },
      onExec: (cmd) => {
        if (cmd === "lsof") return { code: 0, stdout: `n${HOME}/.codex/thread-writer-locks/${tid}.lock\n`, stderr: "" };
        if (cmd === "sqlite3") return { code: 0, stdout: rollout + "\n", stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("t1cd");
    assert.equal(s.agent, "codex");
    assert.equal(s.file, rollout);
    assert.equal(s.how, "thread-writer-lock");
  });

  await check("Cursor resolves via agent-transcripts dir and start-time match", async () => {
    const file = `${HOME}/.cursor/projects/Users-u-dev-app/agent-transcripts/agent-1/agent-1.jsonl`;
    const { resolveSession } = harness({
      info: { cwd: CWD, status: { app: "cursor" }, foreground: { pid: 777, argv: ["cursor-agent"] } },
      onExec: (cmd, args) => {
        if (cmd === "lsof") return { code: 0, stdout: "", stderr: "" };
        if (cmd === "sh" && args[1].includes("ps -o lstart")) return { code: 0, stdout: "1795873100\n", stderr: "" };
        if (cmd === "sh" && args[1].includes("stat -f")) return { code: 0, stdout: `1795873102 1795873105 ${file}\n`, stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("t1cu");
    assert.equal(s.agent, "cursor");
    assert.equal(s.file, file);
    assert.match(s.how, /start-time match/);
  });

  await check("OpenCode resolves via opencode.db and loads messages via sqlite3", async () => {
    const sid = "ses_abc123";
    const created = Date.UTC(2026, 10, 29, 12, 0, 0);
    const { resolveSession, load } = harness({
      info: { cwd: CWD, status: { app: "opencode" }, foreground: { pid: 888, argv: ["opencode"] } },
      onExec: (cmd, args) => {
        if (cmd === "sh" && args[1].includes("ps -o lstart")) return { code: 0, stdout: `${Math.floor(created / 1000)}\n`, stderr: "" };
        if (cmd === "sqlite3" && args[3].includes("FROM session_v2")) {
          return { code: 0, stdout: `${sid}\t${created + 500}\t${created + 2000}\n`, stderr: "" };
        }
        if (cmd === "sqlite3" && args[3].includes("FROM session_message")) {
          const rows = [
            { oc_type: "user", ts: created + 1000, data: { text: "Check README" } },
            { oc_type: "assistant", ts: created + 2000, data: { content: [{ type: "tool", name: "read", state: { input: { path: `${CWD}/README.md` } } }] } },
          ].map((x) => JSON.stringify(x)).join("\n") + "\n";
          return { code: 0, stdout: rows, stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("t1oc");
    assert.equal(s.agent, "opencode");
    assert.equal(s.sessionId, sid);
    assert.equal(s.key, `opencode:${sid}`);
    const loaded = await load(s, "main");
    assert.equal(loaded.data.turns.length, 1);
    assert.equal(loaded.data.entries.length, 1);
    assert.equal(loaded.data.entries[0].name, "README.md");
    assert.equal(loaded.data.entries[0].kind, "R");
  });

  await check("Pi still resolves via pi.session.file label", async () => {
    const file = `${HOME}/.pi/agent/sessions/--Users-u-dev-app--/2026-11-29T12-00-00-000Z_abc.jsonl`;
    const { resolveSession } = harness({
      info: { cwd: CWD, labels: { "pi.session.file": file }, foreground: { pid: 999, argv: ["pi"] } },
      onExec: () => ({ code: 1, stdout: "", stderr: "" }),
    });
    const s = await resolveSession("t17b");
    assert.equal(s.agent, "pi");
    assert.equal(s.file, file);
    assert.equal(s.how, "pi.session.file label");
  });

  await check("Unsupported agent surfaces a clear error", async () => {
    const { resolveSession } = harness({
      info: { cwd: CWD, foreground: { pid: 100, argv: ["/bin/zsh"], name: "zsh" } },
      onExec: () => ({ code: 1, stdout: "", stderr: "" }),
    });
    await assert.rejects(() => resolveSession("t99"), /Unsupported agent in t99/);
  });

  await check("sh passes { on } only for a linked machine, with literal argv", async () => {
    const seen = [];
    const { sh } = harness({ info: {}, onExec: (cmd, args, opts) => { seen.push({ cmd, args, opts }); return { code: 0, stdout: "", stderr: "" }; } });
    await sh('head -c 1 "$1"', ["/a b"]);
    await sh('head -c 1 "$1"', ["/a b"], "jetson-nano");
    assert.deepEqual(JSON.parse(JSON.stringify(seen)), [
      { cmd: "sh", args: ["-c", 'head -c 1 "$1"', "sh", "/a b"] },
      { cmd: "sh", args: ["-c", 'head -c 1 "$1"', "sh", "/a b"], opts: { on: "jetson-nano" } },
    ]);
  });

  await check("a remote Pi session resolves and loads on its machine, with that machine's home, asked once", async () => {
    const RHOME = "/home/remote", RCWD = `${RHOME}/dev/app`;
    const file = `${RHOME}/.pi/agent/sessions/--home-remote-dev-app--/2026-11-20T10-52-28-831Z_633f.jsonl`;
    const calls = [], gets = [];
    const header = JSON.stringify({ type: "session", id: "x", timestamp: "2026-11-20T10:52:28.831Z", cwd: RCWD });
    const msg = JSON.stringify({ type: "message", timestamp: "2026-11-20T10:53:00.000Z", message: { role: "assistant", content: [{ type: "text", text: `See ${RHOME}/dev/app/README.md` }] } });
    const { resolveSession, load, remoteHomes } = harness({
      gets,
      info: { cwd: RCWD, labels: { "pi.session.file": file }, foreground: { pid: 12393, cwd: RCWD, name: "node", argv: ["pi"] }, status: { app: "pi" } },
      onExec: (cmd, args, opts) => {
        calls.push({ cmd, script: args?.[1] ?? "", on: opts?.on ?? null });
        if (cmd === "sh" && args[1].includes('"$HOME"')) return { code: 0, stdout: RHOME, stderr: "" };
        if (cmd === "sh" && args[1].includes("exit 3") && args[1].includes("SPAN_PERL\" \"$1\" \"$((s - n))\"")) {
          const body = header + "\n" + msg + "\n";
          return { code: 0, stdout: `${body.length} 1796000000\tmain\n${header}\n0\t${body.length}\n${body}`, stderr: "" };
        }
        if (cmd === "sh" && args[1].includes("for p")) return { code: 0, stdout: `${RHOME}/dev/app/README.md\0`, stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("jetson-nano/t101");
    assert.deepEqual(gets, ["jetson-nano/t101"], "hc get uses the full address");
    assert.equal(s.on, "jetson-nano");
    assert.equal(s.home, RHOME);
    assert.equal(s.file, file);
    await resolveSession("jetson-nano/t101");
    assert.equal(calls.filter((c) => c.script.includes('"$HOME"')).length, 1, "remote home asked once");
    assert.equal(remoteHomes.get("jetson-nano"), RHOME);
    const loaded = await load(s, "main");
    assert.equal(loaded.data.home, RHOME, "paths shorten with the remote home");
    assert.ok(calls.length > 0 && calls.every((c) => c.on === "jetson-nano"), JSON.stringify(calls));
  });

  await check("a local terminal never passes { on }", async () => {
    const calls = [];
    const file = `${HOME}/.pi/agent/sessions/x.jsonl`;
    const { resolveSession } = harness({
      info: { cwd: CWD, labels: { "pi.session.file": file }, foreground: { pid: 9, argv: ["pi"] } },
      onExec: (cmd, args, opts) => { calls.push(opts); return { code: 1, stdout: "", stderr: "" }; },
    });
    const s = await resolveSession("t17b");
    assert.equal(s.on, null);
    assert.equal(s.home, HOME);
    assert.deepEqual(calls, [], "a labelled local session needs no host call at all");
  });

  // ---- Pi without a pi.session.file label ----
  const PIDIR = `${HOME}/.pi/agent/sessions/--Users-u-dev-app--`;
  const piName = (ms, id) => `${new Date(ms).toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`;
  // Answers the one-trip candidate script the way the shell would: files named in the 9 s around the process start
  // or with one of the prefixes passed (the terminal's start), each with its first line.
  const piHarness = ({ created, start, files, info = {} }) => harness({
    info: { cwd: CWD, created_ms: created, status: { app: "pi" }, foreground: { pid: 69199, cwd: CWD, argv: ["pi", "", "", ""], name: "node" }, argv: ["/bin/zsh", "-lic", "pi"], ...info },
    onExec: (cmd, args) => {
      if (cmd === "sh" && args[1].includes('"$HOME"')) return { code: 0, stdout: "/home/remote", stderr: "" };
      if (cmd === "sh" && args[1].includes("ps -o lstart")) {
        const st = Math.floor(start / 1000), prefixes = args.slice(5);
        for (let d = -4; d <= 4; d++) prefixes.push(new Date((st + d) * 1000).toISOString().slice(0, 19).replace(/:/g, "-"));
        const rows = prefixes.flatMap((p) => files.filter((f) => f.startsWith(p + "-")).map((f) => `${f}\t${JSON.stringify({ type: "session", id: f.slice(-12), cwd: CWD })}`));
        return { code: 0, stdout: `${st}\n${rows.join("\n")}\n`, stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  });

  await check("a fresh Pi with no label still matches the session started with its process", async () => {
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 57, 400);
    const own = piName(t0 + 600, "own"), other = piName(t0 + 3600000, "other");
    const { resolveSession } = piHarness({ created: t0, start: t0, files: [own, other] });
    const s = await resolveSession("t16c");
    assert.equal(s.file, `${PIDIR}/${own}`);
    assert.match(s.how, /^start-time match/);
  });

  await check("a Pi that quit and came back keeps the session its terminal started (jetson-nano/t16c)", async () => {
    // t16c: terminal and session began at 12:00:57Z; Pi was quit and restarted with the same session at 14:37:53Z,
    // and the restart left no pi.session.file label. No file is named near 14:37:53Z.
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 57, 424), restart = Date.UTC(2026, 11, 1, 14, 37, 53);
    const own = piName(Date.UTC(2026, 11, 1, 12, 0, 58, 23), "01a2317a"), sibling = piName(Date.UTC(2026, 11, 1, 14, 13, 6, 28), "01a231f3");
    const { resolveSession } = piHarness({ created: t0, start: restart, files: [sibling, own] });
    const s = await resolveSession("jetson-nano/t16c");
    assert.equal(s.home, "/home/remote");
    assert.equal(s.file, `/home/remote/.pi/agent/sessions/--Users-u-dev-app--/${own}`);
    assert.match(s.how, /^terminal start match \(599 ms\)$/);
  });

  await check("a Pi session nothing matches still waits, naming both anchors", async () => {
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
    const { resolveSession } = piHarness({ created: t0, start: t0 + 7200000, files: [piName(t0 + 3600000, "x")] });
    await assert.rejects(() => resolveSession("t1"), (e) => {
      assert.match(e.message, /^no Pi session within 4s of start-time or terminal start/);
      return true;
    });
  });

  // ---- the session reader, through the real shell scripts on real files ----
  await check("the reader reads once, then only appended bytes; unchanged polls cost one stat", async () => {
    const os = require("node:os"), { spawnSync } = require("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-reader-"));
    const real = path.join(dir, "notes.md"); fs.writeFileSync(real, "x");
    const file = path.join(dir, "2026-12-01T12-00-58-023Z_s.jsonl");
    const rec = (role, text, ts) => JSON.stringify({ type: "message", timestamp: new Date(ts).toISOString(), message: { role, content: [{ type: "text", text }] } }) + "\n";
    const t = Date.UTC(2026, 11, 1, 12, 1, 0);
    fs.writeFileSync(file, JSON.stringify({ type: "session", id: "s", timestamp: "2026-12-01T12:00:58.023Z", cwd: dir }) + "\n"
      + rec("user", "look", t) + rec("assistant", `See ${real} and ${dir}/missing.md`, t + 1000));
    const info = { cwd: dir, labels: { "pi.session.file": file }, status: { app: "pi" }, foreground: { pid: 9, cwd: dir, argv: ["pi"] } };
    const calls = [];
    const { SessionReader, READ_FULL, READ_MORE, READ_RANGE, CHECK_FILES } = harness({
      info, gets: calls,
      onExec: (cmd, args) => {
        const script = args[1];
        const is = (x) => typeof script === "string" && script.endsWith(x);
        calls.push(is(READ_FULL) ? "full" : is(READ_MORE) ? "more" : is(READ_RANGE) ? "older" : is(CHECK_FILES) ? `check:${args.length - 3}` : `${cmd}`);
        const r = spawnSync(cmd, args, { encoding: "utf8" });
        return { code: r.status, stdout: r.stdout, stderr: r.stderr };
      },
    });
    const reader = new SessionReader();
    const first = await reader.fetch("t1");
    assert.deepEqual(calls, ["t1", "full"], "the first paint costs one hc get and one read");
    assert.equal(first.partial, true, "text paths are still to check");
    assert.equal(first.data.entries.length, 0, "an unchecked text path is not shown yet");
    calls.length = 0;
    const a = await reader.fetch("t1", null, { shownKey: file });
    assert.deepEqual(calls, ["more", "check:2"]);
    assert.equal(a.partial, false);
    assert.equal(a.data.turns.length, 1);
    assert.deepEqual(a.data.entries.map((e) => e.name).join(), "notes.md", "a text path that is not a file drops out");
    assert.match(a.time, /^\d\d:00$/, "the start comes from the first line");

    calls.length = 0;
    assert.deepEqual(JSON.parse(JSON.stringify(await reader.fetch("t1", null, { shownKey: file }))), { unchanged: true });
    assert.deepEqual(calls, ["more"]);

    calls.length = 0;
    fs.appendFileSync(file, rec("user", "and the café notes?", t + 5000) + rec("assistant", `Yes: ${real}`, t + 6000));
    const b = await reader.fetch("t1", null, { shownKey: file });
    assert.deepEqual(calls, ["more"], "known paths are not asked again");
    assert.equal(b.data.turns.length, 2);
    assert.equal(b.data.turns[1].label, "and the café notes?");

    // A record still being written waits for the rest of its line.
    calls.length = 0;
    const next = rec("user", "third", t + 9000);
    fs.appendFileSync(file, next.slice(0, 20));
    assert.equal((await reader.fetch("t1", null, { shownKey: file })).unchanged, true, "half a record is not news");
    fs.appendFileSync(file, next.slice(20));
    assert.equal((await reader.fetch("t1", null, { shownKey: file })).data.turns.length, 3);
    assert.deepEqual(calls, ["more", "more"]);

    // A file that shrank is read again from the start.
    calls.length = 0;
    fs.writeFileSync(file, rec("user", "rewritten", t));
    const c = await reader.fetch("t1", null, { shownKey: file });
    assert.deepEqual(calls, ["more", "full"]);
    assert.equal(c.data.turns.map((x) => x.label).join(), "rewritten");

    // Back on the terminal after another: hc is asked again, and a new label means a new session.
    const file2 = path.join(dir, "2026-12-01T13-00-00-000Z_t.jsonl");
    fs.writeFileSync(file2, rec("user", "new session", t + 3600000));
    info.labels = { "pi.session.file": file2 };
    assert.equal(reader.cached("t1").session.file, file);
    calls.length = 0;
    const d = await reader.fetch("t1", null, { shownKey: null });
    assert.deepEqual(calls, ["t1", "more", "full"], "one hc get, reused to resolve the new session");
    assert.equal(d.session.file, file2);
    assert.equal(d.data.turns.map((x) => x.label).join(), "new session");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("a long session paints from its newest 128 KB of records, then reads the older part of the window", async () => {
    const os = require("node:os"), { spawnSync } = require("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-window-"));
    const file = path.join(dir, "2026-12-01T12-00-58-023Z_w.jsonl");
    const rec = (role, text, ts) => JSON.stringify({ type: "message", timestamp: new Date(ts).toISOString(), message: { role, content: [{ type: "text", text }] } }) + "\n";
    const t = Date.UTC(2026, 11, 1, 12, 1, 0), filler = "lorem ipsum ".repeat(1700); // ~20 KB a turn
    let body = JSON.stringify({ type: "session", id: "w", timestamp: "2026-12-01T12:00:58.023Z", cwd: dir }) + "\n";
    for (let i = 0; i < 40; i++) body += rec("user", `turn ${i}`, t + i * 1000) + rec("assistant", filler, t + i * 1000 + 500);
    fs.writeFileSync(file, body);
    const info = { cwd: dir, labels: { "pi.session.file": file }, status: { app: "pi" }, foreground: { pid: 9, cwd: dir, argv: ["pi"] } };
    const calls = [];
    const { SessionReader, READ_FULL, READ_MORE, READ_RANGE, CHECK_FILES, FIRST_KEEP } = harness({
      info,
      onExec: (cmd, args) => {
        const is = (x) => typeof args[1] === "string" && args[1].endsWith(x);
        calls.push(is(READ_FULL) ? `full:${args[6]}` : is(READ_MORE) ? "more" : is(READ_RANGE) ? "older" : is(CHECK_FILES) ? "check" : cmd);
        const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 });
        return { code: r.status, stdout: r.stdout, stderr: r.stderr };
      },
    });
    const reader = new SessionReader();
    const a = await reader.fetch("t1");
    assert.deepEqual(calls, ["full:" + FIRST_KEEP]);
    assert.equal(a.partial, true);
    assert.ok(a.data.turns.length > 5 && a.data.turns.length < 30, `first paint ${a.data.turns.length} turns`);
    assert.equal(a.data.turns.at(-1).label, "turn 39");
    fs.appendFileSync(file, rec("user", "turn 40", t + 50000));
    calls.length = 0;
    const b = await reader.fetch("t1", null, { shownKey: file });
    assert.deepEqual(calls.sort(), ["more", "older"], "the older part and the poll travel together");
    assert.equal(b.partial, false);
    assert.equal(b.data.turns.length, 30);
    assert.deepEqual(b.data.turns.map((x) => x.label).slice(-2).join(), "turn 39,turn 40");
    assert.equal(b.data.turns[0].label, "turn 11");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("a failed read of the older part keeps the list and reads the window again (Bugbot)", async () => {
    const os = require("node:os"), { spawnSync } = require("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-older-"));
    const file = path.join(dir, "2026-12-01T12-00-58-023Z_o.jsonl");
    const rec = (role, text, ts) => JSON.stringify({ type: "message", timestamp: new Date(ts).toISOString(), message: { role, content: [{ type: "text", text }] } }) + "\n";
    const t = Date.UTC(2026, 11, 1, 12, 1, 0), filler = "lorem ipsum ".repeat(1700);
    let body = JSON.stringify({ type: "session", id: "o", timestamp: "2026-12-01T12:00:58.023Z", cwd: dir }) + "\n";
    for (let i = 0; i < 40; i++) body += rec("user", `turn ${i}`, t + i * 1000) + rec("assistant", filler, t + i * 1000 + 500);
    fs.writeFileSync(file, body);
    const info = { cwd: dir, labels: { "pi.session.file": file }, status: { app: "pi" }, foreground: { pid: 9, cwd: dir, argv: ["pi"] } };
    const calls = [];
    let failOlder = true;
    const { SessionReader, READ_FULL, READ_RANGE } = harness({
      info,
      onExec: (cmd, args) => {
        const is = (x) => typeof args[1] === "string" && args[1].endsWith(x);
        if (is(READ_RANGE) && failOlder) { failOlder = false; calls.push("older:fail"); return { code: 1, stdout: "", stderr: "gunzip: broken" }; }
        if (is(READ_FULL)) calls.push(`full:${args[6]}`);
        const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 });
        return { code: r.status, stdout: r.stdout, stderr: r.stderr };
      },
    });
    const reader = new SessionReader();
    assert.equal((await reader.fetch("t1")).partial, true);
    const b = await reader.fetch("t1", null, { shownKey: file });
    assert.deepEqual(calls, ["full:131072", "older:fail", "full:0"]);
    assert.equal(b.data.turns.length, 30);
    assert.equal(b.data.turns.at(-1).label, "turn 39");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("a tool-output record cut by the first window never swallows the record after it", async () => {
    // The 256 KB window starts 40 bytes into a large tool result: before that marker, so a per-half filter would
    // keep its head in the older part and drop its tail, gluing the head to "the lost turn" (review finding).
    const os = require("node:os"), { spawnSync } = require("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-cut-"));
    const file = path.join(dir, "2026-12-01T12-00-58-023Z_c.jsonl");
    const info = { cwd: dir, labels: { "pi.session.file": file }, status: { app: "pi" }, foreground: { pid: 9, cwd: dir, argv: ["pi"] } };
    const { SessionReader, load } = harness({

      info, onExec: (cmd, args) => { const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; },
    });
    const t = Date.UTC(2026, 11, 1, 12, 1, 0);
    const rec = (role, text, ts) => JSON.stringify({ type: "message", id: "abcd1234", parentId: "abcd1233", timestamp: new Date(ts).toISOString(), message: { role, content: [{ type: "text", text }] } }) + "\n";
    const mid = rec("toolResult", "x".repeat(8000), t + 1500);
    let tail = mid.slice(40) + rec("user", "the lost turn", t + 2000) + rec("assistant", "see https://example.com/lost", t + 2500);
    const WINDOW = 262144;
    while (Buffer.byteLength(tail) < WINDOW - 6000) tail += rec("assistant", "pad ".repeat(1000), t + 3000);
    tail += rec("assistant", "p".repeat(WINDOW - Buffer.byteLength(tail) - Buffer.byteLength(rec("assistant", "", 0))), t + 4000);
    fs.writeFileSync(file, JSON.stringify({ type: "session", id: "c", timestamp: "2026-12-01T12:00:58.023Z", cwd: dir }) + "\n"
      + rec("user", "first turn", t) + rec("assistant", "a ".repeat(3000), t + 500) + mid.slice(0, 40) + tail);
    const show = (d) => JSON.stringify({ turns: d.turns.map((x) => x.label), urls: d.entries.filter((e) => e.url).map((e) => `${e.url}@${e.turn}`) });
    const r = new SessionReader();
    const first = await r.fetch("t1");
    const done = await r.fetch("t1", null, { shownKey: file });
    const whole = await load({ agent: "pi", file, key: file, cwd: dir, home: HOME });
    assert.equal(done.partial, false);
    assert.equal(show(done.data), show(whole.data));
    assert.equal(first.partial, true);
    assert.equal(done.data.turns.map((x) => x.label).join(), "first turn,the lost turn");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await check("a new session behind the same terminal facts is picked up on return (late Pi file, /clear, /new)", async () => {
    // No label. The terminal's own start matches session A; later a file for this process's start (B) appears.
    // pid, argv and labels never change, so only resolving again notices.
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 57, 424), restart = Date.UTC(2026, 11, 1, 14, 37, 53);
    const A = piName(Date.UTC(2026, 11, 1, 12, 0, 58, 23), "A"), B = piName(restart + 300, "B");
    const files = [A], reads = [];
    const { SessionReader } = harness({
      info: { cwd: CWD, created_ms: t0, status: { app: "pi" }, foreground: { pid: 69199, cwd: CWD, argv: ["pi"], name: "node" } },
      onExec: (cmd, args) => {
        const script = args[1] ?? "";
        if (script.includes("ps -o lstart")) {
          const st = Math.floor(restart / 1000), prefixes = args.slice(5);
          for (let d = -4; d <= 4; d++) prefixes.push(new Date((st + d) * 1000).toISOString().slice(0, 19).replace(/:/g, "-"));
          const rows = prefixes.flatMap((p) => files.filter((f) => f.startsWith(p + "-")).map((f) => `${f}\t${JSON.stringify({ type: "session", id: f.slice(-8) })}`));
          return { code: 0, stdout: `${st}\n${rows.join("\n")}\n`, stderr: "" };
        }
        if (script.includes('[ -f "$1" ] || exit 3')) { reads.push(path.basename(args[3])); return { code: 0, stdout: "10 1\tmain\n{}\n0\t10\n", stderr: "" }; }
        if (script.includes("st=$(stat")) return { code: 0, stdout: "10 1\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const r = new SessionReader();
    const a = await r.fetch("t1");
    assert.equal(path.basename(a.session.file), A);
    files.push(B);
    assert.equal((await r.fetch("t1", null, { shownKey: a.session.key })).unchanged, true, "within 10 s on the shown terminal: no extra calls");
    const b = await r.fetch("t1", null, { shownKey: a.session.key, returning: true });
    assert.equal(path.basename(b.session.file), B);
    assert.match(b.session.how, /^start-time match/);
    assert.deepEqual(reads, [A, B]);
  });

  console.log(`\n${passed} session checks passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
