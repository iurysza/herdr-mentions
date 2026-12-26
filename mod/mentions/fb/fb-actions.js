// Side effects for the shared Herdr file browser: Preview, Annotate, Neovim, Default app, Copy path.
import { exec, run, notify, appHome } from "herdr";
import { canAnnotateNode, previewKind, isTextKind, isRemoteTerminal, remoteFeedbackLabel, safeFeedbackLabel } from "./fb-model.js";

/** @type {Array<{ id: string, label: string, key: string, keyLabel: string, icon: string, primary?: boolean, run?: (node: any, ctx: any) => any }>} */
export const DEFAULT_ACTIONS = [
  { id: "preview",  label: "Preview",     key: "enter", keyLabel: "↵", icon: "eye",         primary: true },
  { id: "annotate", label: "Annotate",    key: "a",     keyLabel: "a", icon: "plannotator" },
  { id: "nvim",     label: "Neovim",      key: "e",     keyLabel: "e", icon: "square-pen" },
  { id: "open",     label: "Default app", key: "o",     keyLabel: "o", icon: "app-window" },
  { id: "copy",     label: "Copy path",   key: "y",     keyLabel: "y", icon: "copy" },
];

let cachedNodeBin = null;

/** Resolve a usable `node` executable once per mod lifetime (Herdr's PATH may omit mise/homebrew). */
export async function resolveNodeBin() {
  if (cachedNodeBin) return cachedNodeBin;
  const r = await exec("sh", ["-c",
    'for c in "$(command -v node 2>/dev/null)" "$HOME/.local/share/mise/shims/node" "$HOME/.volta/bin/node" /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && printf "%s" "$c" && exit 0; done; /bin/zsh -lc "command -v node" 2>/dev/null',
  ]).catch(() => ({ stdout: "" }));
  const bin = String(r?.stdout ?? "").trim();
  if (bin) cachedNodeBin = bin;
  return bin || "node";
}

/** Default availability rule for built-in actions on a non-folder node. */
export function defaultCanAct(actionId, node, { machine = null } = {}) {
  if (!node || node.kind === "folder") return false;
  const exists = node.exists !== false;
  const isUrl = node.kind === "url";
  switch (actionId) {
    case "preview":
      return isUrl ? Boolean(node.url) : Boolean(node.path) && exists;
    case "annotate":
      return canAnnotateNode(node);
    case "nvim": {
      if (isUrl || !node.path || !exists || machine) return false;
      return isTextKind(previewKind(node));
    }
    case "open":
      return isUrl ? Boolean(node.url) : Boolean(node.path) && exists;
    case "copy":
      return Boolean(isUrl ? node.url : node.path);
    default:
      return true;
  }
}

/** Open a file in a right-hand split pane running Neovim. */
export function openInNvim(absPath, { line = null, pane = null } = {}) {
  if (!absPath) return;
  const lineArg = Number.isSafeInteger(line) && line > 0 ? [`+${line}`] : [];
  run("pane.split", {
    direction: "right",
    ...(pane ? { pane } : {}),
    argv: ["nvim", ...lineArg, "--", absPath],
  });
}

/** Open a file or URL with the macOS default app. URLs always open locally. */
export async function openDefaultApp(target, { on = null } = {}) {
  if (!target) return;
  const isUrl = /^https?:\/\//i.test(target);
  const args = isUrl ? [target] : ["--", target];
  const r = await exec("/usr/bin/open", args, { on: isUrl ? null : on }).catch((e) => ({
    code: -1,
    stderr: String(e?.message ?? e),
  }));
  if (r.code !== 0) {
    notify({ title: "Couldn't open it", body: r.stderr?.trim() || target, level: "warning" });
  }
}

/** Open a page in Zen Browser on macOS, else the default browser. A local file opens on the space's machine. */
export async function openInBrowser(target, { on = null } = {}) {
  if (!target) return false;
  const isUrl = /^https?:\/\//i.test(target);
  for (const args of [["-b", "app.zen-browser.zen", target], [target]]) {
    const r = await exec("/usr/bin/open", args, { on: isUrl ? null : on }).catch(() => null);
    if (r?.code === 0) return true;
  }
  notify({ title: "Couldn't open it", body: target, level: "warning" });
  return false;
}

/**
 * Start a detached Plannotator session via `plannotator-session.mjs`: annotate `target`, or with mode "review"
 * a code review of `commit` read in `cwd` (on `machine` when set). Never blocks the mod.
 * `feedbackLabel`: undefined when `terminal` and the target are both here. Else remoteFeedbackLabel(the file's own path): the feedback
 * names that instead of `target`, or nothing when it's "", and no path of this machine reaches the agent. A URL for an agent
 * elsewhere takes "": it is always named as it is, and the rest is cleaned the same way.
 */
export async function startPlannotatorSession({ scriptPath, target = "", title, terminal = "", cwd = "", appHomeDir = appHome(), stateDir = "", mode = "annotate", commit = "", machine = "", feedbackLabel = undefined }) {
  const node = await resolveNodeBin();
  const cliArgs = [scriptPath, "start", "--app-home", appHomeDir];
  if (mode === "review") {
    cliArgs.push("--mode", "review", "--commit", commit);
    if (machine) cliArgs.push("--machine", machine);
  } else {
    cliArgs.push("--target", target);
  }
  if (title) cliArgs.push("--title", title);
  if (terminal) cliArgs.push("--terminal", terminal);
  if (cwd) cliArgs.push("--cwd", cwd);
  if (stateDir) cliArgs.push("--state-dir", stateDir);
  // Last, and one argument: a title that looks like this flag can't replace it, and "" or a leading "--" gets through.
  if (feedbackLabel !== undefined && mode !== "review") cliArgs.push(`--feedback-label=${safeFeedbackLabel(feedbackLabel)}`);

  const res = await exec(node, cliArgs, { timeout: 15000 }).catch((e) => ({
    code: -1,
    stdout: "",
    stderr: String(e?.message ?? e),
  }));
  let data = null;
  try {
    const out = String(res.stdout ?? "").trim();
    data = out ? JSON.parse(out) : null;
  } catch { /* handled below */ }
  if (res.code !== 0 || !data?.ok || !data.url) {
    return { ok: false, error: data?.error || res.stderr?.trim() || `Plannotator failed (exit ${res.code}).` };
  }
  return data;
}

/** Stop a detached Plannotator session cleanly. */
export async function stopPlannotatorSession({ scriptPath, stateFile = "", pid = 0 }) {
  if (!stateFile && !pid) return;
  const node = await resolveNodeBin();
  const cliArgs = [scriptPath, "stop"];
  if (stateFile) cliArgs.push("--state", stateFile);
  if (pid) cliArgs.push("--pid", String(pid));
  await exec(node, cliArgs, { timeout: 5000 }).catch(() => {});
}

/**
 * Whose file and whose terminal an annotation is between, read together at the click: either can change while a copy is made.
 * An adapter's `terminalMachine` is null for this computer, a name for another, undefined when it can't tell, which counts as another.
 */
export function annotateRoute(adapter) {
  const terminal = adapter.terminal?.() ?? "";
  const here = !terminal || (!isRemoteTerminal(terminal) && (!adapter.terminalMachine || adapter.terminalMachine() === null));
  return { machine: adapter.machine?.() ?? null, terminal, here, cwd: adapter.cwd?.() ?? "" };
}

/**
 * Execute one of the built-in actions for `node`.
 * @param {string} actionId
 * @param {any} node
 * @param {{
 *   mod: string,
 *   cx: any,
 *   adapter: any,
 *   scriptPath?: string,
 *   route?: ReturnType<typeof annotateRoute>,
 *   onCopied?: () => void,
 *   onAnnotateBusy?: (busy: boolean) => void
 * }} ctx
 */
export async function runDefaultAction(actionId, node, ctx) {
  const { mod, cx, adapter } = ctx;
  const route = ctx.route ?? annotateRoute(adapter);
  const machine = route.machine;
  const isUrl = node.kind === "url";

  if (actionId === "copy") {
    const text = isUrl ? node.url : node.path;
    if (!text) return;
    cx.write_to_clipboard(text);
    ctx.onCopied?.();
    return;
  }

  if (actionId === "nvim") {
    const local = isUrl ? null : (await adapter.localPath?.(node)) ?? node.path;
    if (!local) return;
    openInNvim(local, { line: node.line ?? null, pane: adapter.pane?.() ?? null });
    return;
  }

  if (actionId === "open") {
    if (isUrl) {
      await openDefaultApp(node.url, { on: null });
      return;
    }
    if (machine && adapter.localPath) {
      const local = await adapter.localPath(node);
      if (!local) {
        notify({ title: "Couldn't open this file", body: `Couldn't copy it from ${machine}.`, level: "warning" });
        return;
      }
      await openDefaultApp(local, { on: null });
      return;
    }
    await openDefaultApp(node.path, { on: machine });
    return;
  }

  if (actionId === "annotate") {
    if (adapter.onAnnotate) {
      adapter.onAnnotate(node, cx);
      return;
    }
    const local = isUrl ? null : await adapter.localPath?.(node);
    // Without a copy, another machine's path would open whatever has that path here.
    const target = isUrl ? node.url : machine ? local : local ?? node.path;
    if (!target) {
      notify({ title: "Couldn't annotate", body: "File is not available locally.", level: "warning" });
      return;
    }
    ctx.onAnnotateBusy?.(true);
    try {
      const scriptPath = ctx.scriptPath ?? `${appHome()}/${mod}/fb/plannotator-session.mjs`;
      const session = await startPlannotatorSession({
        scriptPath,
        target,
        title: node.name,
        terminal: route.terminal,
        cwd: machine || !route.here ? "" : route.cwd,
        stateDir: adapter.plannotatorStateDir?.() ?? "",
        ...(!route.here || (machine && !isUrl) ? { feedbackLabel: isUrl ? "" : remoteFeedbackLabel(node.path) } : {}),
      });
      if (!session.ok) {
        notify({ title: "Couldn't open Plannotator", body: session.error, level: "warning" });
        return;
      }
      if (adapter.onAnnotateSession) {
        adapter.onAnnotateSession(session, node, cx);
      } else {
        await openDefaultApp(session.url, { on: null });
      }
    } finally {
      ctx.onAnnotateBusy?.(false);
    }
  }
}
