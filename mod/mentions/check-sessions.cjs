// Multi-agent session resolution and loading in main.js: `node mod/mentions/check-sessions.cjs`.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const strip = (f) => fs.readFileSync(path.join(__dirname, f), "utf8")
  .replace(/^import [^;]*;\r?\n/gm, "")
  .replace(/^export (function|const) /gm, "$1 ");

const source = strip("model.js") + "\n" + strip("panel-focus.js") + "\n" + strip("main.js")
  .replace("export default class Mentions", "globalThis.Mentions = class Mentions")
  + "\nglobalThis.__api = { resolveSession, load, sh, machineHome, remoteHomes };";

const HOME = "/Users/u";
const CWD = "/Users/u/dev/app";

function harness({ info, agentEntry = null, onExec, gets = [] }) {
  const ctx = vm.createContext({
    View: class {}, Date, encodeURI,
    home: () => HOME,
    hc: async (args) => {
      assert.equal(args[0], "get");
      gets.push(args[1]);
      return { code: 0, stdout: JSON.stringify(info), stderr: "" };
    },
    exec: async (cmd, args, opts) => onExec(cmd, args, opts),
    agents: () => (agentEntry ? [agentEntry] : []),
  });
  vm.runInContext(source, ctx);
  return ctx.__api;
}

let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log("ok  " + name); }

(async () => {
  await check("AGY resolves via lsof presence lock and handles empty new transcript gracefully", async () => {
    const id = "d83e9df2-97c7-4e6c-97c0-ddedfa46399c";
    const { resolveSession, load } = harness({
      info: { cwd: CWD, status: { app: "antigravity" }, foreground: { pid: 123, argv: ["agy"], name: "agy" } },
      onExec: (cmd, args) => {
        if (cmd === "lsof") return { code: 0, stdout: `p123\nn${HOME}/.gemini/antigravity-cli/presence/${id}.lock\n`, stderr: "" };
        if (cmd === "sh" && args[1].includes('[ -f "$1" ]')) return { code: 1, stdout: "", stderr: "" };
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
    await sh('head -c 1 "$1"', ["/a b"], "work-herdr");
    assert.deepEqual(JSON.parse(JSON.stringify(seen)), [
      { cmd: "sh", args: ["-c", 'head -c 1 "$1"', "sh", "/a b"] },
      { cmd: "sh", args: ["-c", 'head -c 1 "$1"', "sh", "/a b"], opts: { on: "work-herdr" } },
    ]);
  });

  await check("a remote Pi session resolves and loads on its machine, with that machine's home, asked once", async () => {
    const RHOME = "/Users/iury.souza", RCWD = `${RHOME}/dev/app`;
    const file = `${RHOME}/.pi/agent/sessions/--Users-iury.souza-dev-app--/2026-11-20T10-52-28-831Z_633f.jsonl`;
    const calls = [], gets = [];
    const header = JSON.stringify({ type: "session", id: "x", timestamp: "2026-11-20T10:52:28.831Z", cwd: RCWD });
    const msg = JSON.stringify({ type: "message", timestamp: "2026-11-20T10:53:00.000Z", message: { role: "assistant", content: [{ type: "text", text: `See ${RHOME}/dev/app/README.md` }] } });
    const { resolveSession, load, remoteHomes } = harness({
      gets,
      info: { cwd: RCWD, labels: { "pi.session.file": file }, foreground: { pid: 12393, cwd: RCWD, name: "node", argv: ["pi"] }, status: { app: "pi" } },
      onExec: (cmd, args, opts) => {
        calls.push({ cmd, script: args?.[1] ?? "", on: opts?.on ?? null });
        if (cmd === "sh" && args[1].includes('"$HOME"')) return { code: 0, stdout: RHOME, stderr: "" };
        if (cmd === "sh" && args[1].includes('[ -f "$1" ]') && !args[1].includes("for p")) return { code: 0, stdout: "", stderr: "" };
        if (cmd === "sh" && args[1].includes("tail -c")) return { code: 0, stdout: header + "\n" + header + "\n" + msg + "\n", stderr: "" };
        if (cmd === "sh" && args[1].includes("for p")) return { code: 0, stdout: `${RHOME}/dev/app/README.md\0`, stderr: "" };
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const s = await resolveSession("work-herdr/t101");
    assert.deepEqual(gets, ["work-herdr/t101"], "hc get uses the full address");
    assert.equal(s.on, "work-herdr");
    assert.equal(s.home, RHOME);
    assert.equal(s.file, file);
    await resolveSession("work-herdr/t101");
    assert.equal(calls.filter((c) => c.script.includes('"$HOME"')).length, 1, "remote home asked once");
    assert.equal(remoteHomes.get("work-herdr"), RHOME);
    const loaded = await load(s, "main");
    assert.equal(loaded.data.home, RHOME, "paths shorten with the remote home");
    assert.ok(calls.length > 0 && calls.every((c) => c.on === "work-herdr"), JSON.stringify(calls));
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

  console.log(`\n${passed} session checks passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
