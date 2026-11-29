---
description: Source-backed runtime architecture of Herdr Mentions: component boundaries, 6-agent session resolution, tree compaction, actions and checks.
---

# Herdr Mentions architecture

Herdr Mentions splits pure transcript parsing and tree logic (`mod/mentions/model.js`) from GPUI rendering, shell probing and Herdr host actions (`mod/mentions/main.js`). See [CONTEXT.md](./CONTEXT.md) for canonical terms.

## Component boundaries

```mermaid
flowchart TB
  Main["mod/mentions/main.js<br/>GPUI View, 4s refresh, shell probes, image cache"]
  Model["mod/mentions/model.js<br/>Pure JS: agent detection, parsers, priority, tree compaction"]
  Focus["mod/mentions/panel-focus.js<br/>t3.panelFocus handshake with Herdr Inbox"]
  Host["Herdr App host<br/>focused(), exec(), hc(), run(), shared()"]

  Main --> Model
  Main --> Focus
  Main --> Host
  Focus --> Host
```

`mod/mentions/model.js` imports no `herdr` or `gpui-kit` APIs so `check-mentions.cjs` runs it directly in Node without a Herdr runtime.

## Session resolution

Every refresh cycle checks `focused()` for the active terminal, inspects Herdr metadata and foreground process arguments via `hc`, and classifies the agent with `detectAgent()`. Resolution follows an explicit priority waterfall per harness:

1. **Pi**: reads `pi.session.file` (or absolute `pi.session`) terminal label first, then `--session` argv flag, then the root session file under `~/.pi/agent/sessions/--<cwd>--/` closest to process start time (within 4 seconds, using launch prompt as tie-breaker).
2. **Antigravity CLI (`agy`)**: checks open `presence/<uuid>.lock` or `conversations/<uuid>.db` handles via `lsof`, then `--conversation`, `--resume` or `-r` flags, then `conversation_summaries.db` matched by workspace URI. Reads `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
3. **Claude Code**: checks `~/.claude/sessions/<pid>.json`, then `--resume` or `--session-id` flags, then `~/.claude/projects/<slug>/*.jsonl` matched by start time or recency. Skips `tool_result` turns and sidechain records.
4. **Codex**: checks open rollout JSONL or `thread-writer-locks/<uuid>.lock` via `lsof`, then `resume <id>`, `--session` or `--thread` flags, then `~/.codex/state_5.sqlite` matched by `cwd` and time. Parses `apply_patch`, `exec` wrappers and `function_call`.
5. **Cursor**: checks open transcripts via `lsof`, then `--resume` flag, then `~/.cursor/projects/<slug>/agent-transcripts/*/*.jsonl`.
6. **OpenCode**: checks `-s` or `--session` flags, then `~/.local/share/opencode/opencode.db` (`session_v2`), reading `session_message` and `session_part` through read-only `sqlite3`.

Transcript reads are capped at the tail 2 MB and 30 recent turns so large sessions do not stall the UI thread.

## Transcript parsing and tree building

`parseSession()` normalizes all 6 transcript schemas into turns and mentions:

- Explicit tool calls (`write`, `edit`, `apply_patch`, `read`, etc.) yield `M` or `R` mentions that survive even if a file was later removed.
- Command strings and prose text yield `$` and `"` soft paths; `main.js` checks their existence on disk and drops nonexistent matches.
- Inline Markdown links preserve Unicode captions and `:line` / `#L` anchors. Later bare occurrences keep an earlier caption within the same turn, and newer captions replace older ones without downgrading kind priority.
- **Files** view groups mentions by root (`wt`, `live`, `scratch`, `folder`, `links`), compacts single-child directories, inlines single-file subfolders and shortens UUID segments while summing repeat counts (`×N`).
- Live filtering (`/`) matches file name, directory, root label, tag, caption and URL, auto-expanding matching collapsed groups.

## Herdr Inbox integration

Mentions runs either as a `480x740` overlay (`mod/mentions/mod.json`) or docked in Herdr Inbox's `panel-body`.

- `mod/mentions/panel-focus.js` reads and claims the shared `t3.panelFocus` key so switching to Mentions (`cmd-2` or `ctrl-tab`) focuses its list immediately.
- Pressing `Enter` on a file opens it in `t3-files` (via `t3.panels` + `layout.select`) and hands keyboard focus to the **Files** tab.
- Pressing `e` opens non-image files in a right Neovim split at the captured line; `o` calls macOS `open`; `y` copies to clipboard; `Esc` returns focus to the last agent terminal.

## Failure paths and limits

- If a terminal runs a plain shell or an unrecognized process, Mentions renders an empty state instead of stale files from an earlier session.
- SQLite reads against OpenCode or Codex databases rely on the `sqlite3` CLI on `PATH`; missing `sqlite3` skips those fallbacks without crashing.
- Image previews (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`) are copied into Herdr App's local cache directory so GPUI can render paths outside `~/.config/herdr-app/`.

## Verification loop

Run the pure logic suites in Node and validate the mod with Herdr App:

```sh
node mod/mentions/check-mentions.cjs
herdr-app check ~/.config/herdr-app/mods/mentions
```

Additional focused check scripts live at `mod/mentions/check-sessions.cjs` and `mod/mentions/check-actions.cjs`.
