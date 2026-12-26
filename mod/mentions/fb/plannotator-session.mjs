#!/usr/bin/env node
// Detached Plannotator annotate runner shared by Mentions and Project.
//   start: spawns a detached watcher, waits for Plannotator's loopback URL, prints JSON `{ ok, id, pid, runnerPid, url, stateFile }`
//   run:   background worker: runs `plannotator --browser none annotate <target> --json` (or, with --mode review,
//          `review --patch-file -` fed one commit's diff from `git show`), records ready/done state,
//          and delivers non-empty annotations to the focused agent terminal via `hc send`.
//   stop:  terminates a running Plannotator session and removes its state file.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Kept inline (mirroring fb-model.js) so Node runs this .mjs script without MODULE_TYPELESS_PACKAGE_JSON warnings.
function extractPlannotatorUrl(output) {
  if (typeof output !== "string" || !output) return null;
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s"'<>]*/i.exec(output);
  return m ? m[0].replace(/[.,;)]+$/, "") : null;
}

function parsePlannotatorResult(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return { shouldSend: false, decision: "dismissed", message: "" };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") {
      const decision = String(parsed.decision ?? "").toLowerCase();
      const message = String(parsed.message ?? parsed.feedback ?? "").trim();
      const t = parsed.target;
      const target = typeof t === "string" && t ? { target: t } : Array.isArray(t) && t.length ? { target: t.map(String) } : {};
      if (decision === "dismissed") return { shouldSend: false, decision: "dismissed", message: "" };
      if (decision === "approved" && !message) return { shouldSend: false, decision: "approved", message: "" };
      if (message) return { shouldSend: true, decision: decision || "annotated", message, ...target };
      return { shouldSend: false, decision: decision || "dismissed", message: "" };
    }
  } catch { /* fall through to plaintext */ }
  if (/^Review session closed without feedback\.?$/i.test(trimmed)) {
    return { shouldSend: false, decision: "dismissed", message: "" };
  }
  return { shouldSend: true, decision: "annotated", message: trimmed };
}

function feedbackTargetLine({ mode = "annotate", recordTarget = undefined, target = "", commit = "", cwd = "", isFolder = false }) {
  if (mode === "review") return commit ? `Commit: ${commit}${cwd ? ` in ${cwd}` : ""}` : "";
  if (Array.isArray(recordTarget) && recordTarget.length) return `Files: ${recordTarget.join(", ")}`;
  const value = typeof recordTarget === "string" && recordTarget ? recordTarget : target;
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return `URL: ${value}`;
  return `${isFolder ? "Folder" : "File"}: ${value}`;
}

function withFeedbackTarget(message, line) {
  const text = String(message ?? "");
  if (!line || !text) return text;
  const lines = text.split("\n");
  if (lines.includes(line)) return text;
  if (!/^# /.test(lines[0])) return `${line}\n\n${text}`;
  const rest = lines.slice(1).join("\n").replace(/^\s+/, "");
  return rest ? `${lines[0]}\n\n${line}\n\n${rest}` : `${lines[0]}\n\n${line}`;
}

function safeFeedbackLabel(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 255 || value === "." || value === "..") return "";
  return /[/\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? "" : value;
}

// Plannotator writes paths of its own into the feedback (linked documents, attached images, edits). For another machine's agent,
// the annotated copy reads as `label` and any other path under `roots` as its base name. One pass, so a replacement is never re-read.
function withoutLocalPaths(message, { target, label, roots, home }) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const forms = (p) => {
    const paths = [p, real(p)].flatMap((x) => [x, ...(x.startsWith(`${home}/`) ? [`~${x.slice(home.length)}`] : [])])
      .flatMap((x) => [x, x.normalize("NFC"), x.normalize("NFD")]);
    return paths.flatMap((x) => [x, encodeURI(x), encodeURIComponent(x)]);
  };
  const any = (list) => [...new Set(list)].sort((a, b) => b.length - a.length).map(esc).join("|");
  const isPath = isAbsolute(target);
  const dirs = [...roots, ...(isPath ? [dirname(target)] : [])].filter((p) => p && isAbsolute(p)).map((p) => p.replace(/\/+$/, "")).filter(Boolean);
  const before = "(?:file://(?:localhost)?)?(?:/private)?", end = "(?![\\w-]|\\.\\w)";
  const names = isPath ? [target, real(target)].map((p) => basename(p)).filter((n) => n && n !== label) : [];
  const parts = [
    isPath ? `(?<file>${before}(?:${any(forms(target))})${end})` : "",
    `${before}(?:${any(dirs.flatMap(forms))})(?:(?<tail>(?:/|%2F)[^\\s"'\`<>()\\[\\]]*)|${end})`,
    names.length ? `(?<name>(?<![\\w.-])(?:${any(names)})${end})` : "",
  ].filter(Boolean);
  return String(message ?? "").replace(new RegExp(parts.join("|"), "giu"), (...m) => {
    const g = m.at(-1);
    if (g.file || g.name) return label || "this file";
    return (g.tail ?? "").split(/\/|%2F/i).filter(Boolean).pop() || "this folder";
  });
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--feedback-label=")) {
      out["feedback-label"] = a.slice("--feedback-label=".length);
    } else if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) { out[k] = next; i++; }
      else out[k] = true;
    } else {
      out._.push(a);
    }
  }
  return out;
}

function enrichedEnv() {
  const home = homedir();
  const extra = [
    join(home, ".local", "bin"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".volta", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const cur = process.env.PATH || "";
  const parts = [...extra, ...cur.split(":").filter(Boolean)];
  return { ...process.env, PATH: [...new Set(parts)].join(":") };
}

function writeJsonAtomic(filePath, obj) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj), "utf8");
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function cmdStart(args) {
  const appHome = args["app-home"] || join(homedir(), ".config", "herdr-app");
  const mode = args.mode || "annotate";
  const target = typeof args.target === "string" ? args.target : "";
  const commit = typeof args.commit === "string" ? args.commit : "";
  const cwd = typeof args.cwd === "string" ? args.cwd : "";
  const fail = (error) => { process.stdout.write(JSON.stringify({ ok: false, error })); process.exit(1); };
  if (mode !== "annotate" && mode !== "review") fail(`Unknown --mode ${mode}`);
  if (mode === "annotate" && !target) fail("Missing --target");
  if (mode === "review" && !/^[0-9a-f]{7,40}$/i.test(commit)) fail("Missing or invalid --commit (7-40 hex characters)");
  if (mode === "review" && !cwd) fail("Missing --cwd for --mode review");
  const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const stateDir = args["state-dir"] || join(appHome, "data", "fb-plannotator");
  mkdirSync(stateDir, { recursive: true });
  const stateFile = join(stateDir, `${id}.json`);
  writeJsonAtomic(stateFile, {
    id,
    status: "starting",
    target: mode === "review" ? commit : target,
    terminal: args.terminal || "",
    startedAt: Date.now(),
  });

  const self = fileURLToPath(import.meta.url);
  const runArgs = [self, "run", "--id", id, "--state", stateFile];
  if (mode === "review") {
    runArgs.push("--mode", "review", "--commit", commit);
    if (typeof args.machine === "string" && args.machine) runArgs.push("--machine", args.machine);
  } else {
    runArgs.push("--target", target);
  }
  if (args.terminal) runArgs.push("--terminal", args.terminal);
  if (args.title) runArgs.push("--title", args.title);
  if (args.cwd) runArgs.push("--cwd", args.cwd);
  if (mode === "annotate" && Object.hasOwn(args, "feedback-label")) {
    runArgs.push("--app-home", appHome, `--feedback-label=${safeFeedbackLabel(args["feedback-label"])}`);
  }

  const child = spawn(process.execPath, runArgs, {
    detached: true,
    stdio: "ignore",
    env: enrichedEnv(),
  });
  child.unref();

  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const st = readJsonSafe(stateFile);
    if (st?.status === "ready" && st.url) {
      process.stdout.write(JSON.stringify({ ok: true, id, pid: st.pid, runnerPid: st.runnerPid, url: st.url, stateFile }));
      return;
    }
    if (st?.status === "error") {
      try { unlinkSync(stateFile); } catch { /* ignore */ }
      process.stdout.write(JSON.stringify({ ok: false, error: st.error || "Plannotator failed to start" }));
      process.exit(1);
    }
    if (st?.status === "done") {
      process.stdout.write(JSON.stringify({ ok: false, error: "Plannotator exited before opening a session." }));
      process.exit(1);
    }
    await sleep(40);
  }

  try { process.kill(child.pid, "SIGTERM"); } catch { /* ignore */ }
  try { unlinkSync(stateFile); } catch { /* ignore */ }
  process.stdout.write(JSON.stringify({ ok: false, error: "Timed out waiting for Plannotator session URL." }));
  process.exit(1);
}

function cmdRun(args) {
  const id = args.id || "";
  const stateFile = args.state || "";
  const target = args.target || "";
  const terminal = String(args.terminal || "");
  // `machine/tN` is another machine's terminal, whatever the caller passed: nothing of this one's goes there.
  const terminalMachine = terminal.includes("/") ? terminal.split("/")[0] : "";
  const title = args.title || "";
  const mode = args.mode === "review" ? "review" : "annotate";
  const commit = typeof args.commit === "string" ? args.commit : "";
  const machine = typeof args.machine === "string" ? args.machine : "";
  // Present, even as "", means the file or the agent is on another machine.
  const feedbackLabel = mode === "annotate" && Object.hasOwn(args, "feedback-label") ? safeFeedbackLabel(args["feedback-label"]) : null;
  const env = enrichedEnv();
  // A remote repo's path need not exist here: git runs there through hc exec.
  const gitCwd = typeof args.cwd === "string" ? args.cwd : "";
  const cwd = gitCwd && existsSync(gitCwd) ? gitCwd : homedir();

  const absTarget = (p) => (!p || /^https?:\/\//i.test(p) || isAbsolute(p) ? p : resolve(cwd, p));
  const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  const targetLine = (recordTarget) => {
    if (terminalMachine && mode === "review") return feedbackTargetLine({ mode, commit, cwd: machine === terminalMachine ? gitCwd : "" });
    if ((terminalMachine || feedbackLabel !== null) && /^https?:\/\//i.test(target)) return `URL: ${target}`;
    if (terminalMachine && feedbackLabel === null) return "";
    if (feedbackLabel !== null) return feedbackLabel && `${isDir(absTarget(target)) ? "Folder" : "File"}: ${feedbackLabel}`;
    const value = typeof recordTarget === "string" && recordTarget ? absTarget(recordTarget) : absTarget(target);
    return feedbackTargetLine({ mode, recordTarget: Array.isArray(recordTarget) ? recordTarget : value, target: value, commit, cwd: gitCwd, isFolder: isDir(value) });
  };

  const outgoing = (message) => {
    if (feedbackLabel === null && !terminalMachine) return message;
    const tmp = tmpdir();
    let account = "";
    try { account = userInfo().homedir; } catch { /* no account entry */ }
    return withoutLocalPaths(message, {
      target: absTarget(target), label: feedbackLabel ?? "", home: homedir(),
      roots: [homedir(), account, machine ? "" : gitCwd, typeof args["app-home"] === "string" ? args["app-home"] : "", env.PLANNOTATOR_DATA_DIR || "",
        join(tmp, "plannotator"), /^(\/private)?\/tmp\/?$/.test(tmp) ? "" : tmp],
    });
  };

  let patch = "";
  if (mode === "review") {
    const gitArgs = ["--no-optional-locks", "show", "--patch", "-m", "--first-parent", "--format=fuller", commit];
    const r = machine
      ? spawnSync("hc", ["exec", "--on", machine, "--cwd", gitCwd, "--", "git", ...gitArgs], { encoding: "utf8", env, maxBuffer: 32 * 1024 * 1024 })
      : spawnSync("git", gitArgs, { cwd: gitCwd, encoding: "utf8", env, maxBuffer: 32 * 1024 * 1024 });
    patch = r.status === 0 ? String(r.stdout ?? "") : "";
    if (!patch.trim()) {
      const why = r.error?.message || String(r.stderr ?? "").trim().split("\n").filter(Boolean)[0] || `No diff for ${commit}.`;
      writeJsonAtomic(stateFile, { id, status: "error", error: `git show ${commit.slice(0, 12)} failed: ${why}` });
      process.exit(1);
    }
  }

  const cliArgs = mode === "review"
    ? ["--browser", "none", "review", "--patch-file", "-", "--no-git-remote-check", "--json"]
    : ["--browser", "none", "annotate", target, "--json"];
  if (title) cliArgs.push("--title", title);

  let child;
  try {
    child = spawn("plannotator", cliArgs, {
      cwd,
      env,
      stdio: [mode === "review" ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch (err) {
    writeJsonAtomic(stateFile, { id, status: "error", error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }
  if (mode === "review") {
    child.stdin.on("error", () => { /* plannotator exited early; close handler reports it */ });
    child.stdin.write(patch);
    child.stdin.end();
  }

  let stdout = "";
  let stderr = "";
  let readySent = false;
  let stopped = false;

  const terminateChild = () => {
    stopped = true;
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
  };
  process.on("SIGTERM", terminateChild);
  process.on("SIGINT", terminateChild);

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (!readySent) {
      const url = extractPlannotatorUrl(stderr);
      if (url) {
        readySent = true;
        writeJsonAtomic(stateFile, {
          id,
          status: "ready",
          pid: child.pid,
          runnerPid: process.pid,
          url,
          terminal,
          target: mode === "review" ? commit : target,
          startedAt: Date.now(),
        });
      }
    }
  });

  child.on("error", (err) => {
    writeJsonAtomic(stateFile, {
      id,
      status: "error",
      error: err?.code === "ENOENT" ? "plannotator CLI not found on PATH." : (err?.message || String(err)),
    });
    process.exit(1);
  });

  child.on("close", (code, signal) => {
    if (stopped || signal === "SIGTERM" || signal === "SIGINT") {
      try { unlinkSync(stateFile); } catch { /* ignore */ }
      process.exit(0);
    }
    if (!readySent && code !== 0) {
      const errMsg = stderr.trim().split("\n").filter(Boolean).pop() || `plannotator exited with code ${code}`;
      writeJsonAtomic(stateFile, { id, status: "error", error: errMsg });
      process.exit(1);
    }

    const parsed = parsePlannotatorResult(stdout);
    const message = parsed.shouldSend ? withFeedbackTarget(outgoing(parsed.message), targetLine(parsed.target)) : "";
    let sent = false;
    let sendError = "";
    if (parsed.shouldSend && terminal) {
      const r = spawnSync("hc", ["send", terminal, message], { encoding: "utf8", env });
      if (r.status === 0) {
        sent = true;
      } else {
        sendError = (r.stderr || r.error?.message || `hc send exited with code ${r.status}`).trim();
      }
    }

    writeJsonAtomic(stateFile, {
      id,
      status: "done",
      decision: parsed.decision,
      shouldSend: parsed.shouldSend,
      sent,
      sendError,
      chars: message.length,
      terminal,
      finishedAt: Date.now(),
    });
    process.exit(0);
  });
}

function cmdStop(args) {
  const stateFile = args.state || "";
  const st = stateFile ? readJsonSafe(stateFile) : null;
  for (const pid of [st?.pid, st?.runnerPid, Number(args.pid) || 0]) {
    if (pid && Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
      try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
    }
  }
  if (stateFile) {
    try { unlinkSync(stateFile); } catch { /* ignore */ }
  }
  process.stdout.write(JSON.stringify({ ok: true }));
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

if (cmd === "start") {
  cmdStart(args).catch((err) => {
    process.stdout.write(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  });
} else if (cmd === "run") {
  cmdRun(args);
} else if (cmd === "stop") {
  cmdStop(args);
} else {
  process.stderr.write("Usage: plannotator-session.mjs <start|run|stop> [options]\n");
  process.exit(2);
}
