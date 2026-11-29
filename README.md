# herdr-mentions

Side pane for Herdr that lists files and URLs mentioned in the focused agent conversation.

## Supported agents

- **Pi** — `pi.session.file` label, `--session`, or start-time match under `~/.pi/agent/sessions`.
- **Antigravity CLI (`agy`)** — open presence lock / conversation DB via `lsof`, `--conversation`/`--resume`, or `conversation_summaries.db`, reading `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
- **Claude Code (`claude`)** — `~/.claude/sessions/<pid>.json`, `--resume`/`--session-id`, or `~/.claude/projects/<slug>/*.jsonl`.
- **Codex (`codex`)** — open rollout or `thread-writer-locks` via `lsof`, `resume <id>`, or `~/.codex/state_5.sqlite`.
- **Cursor (`cursor` / `cursor-agent` / `agent`)** — open transcript via `lsof`, `--resume`, or `~/.cursor/projects/<slug>/agent-transcripts/*/*.jsonl`.
- **OpenCode (`opencode`)** — `-s`/`--session` or `~/.local/share/opencode/opencode.db` (`session_v2`, `session_message`, `session_part`).

## Keyboard access (Herdr T3 layout with the Mentions page)

Needs the layout's `t3-tabs.mentions` and `t3-tabs.panel-next` / `-prev` commands. Add to `keys.json`:

```json
"global":          { "cmd-2": "t3-tabs.mentions" },
"layout:herdr-t3": { "cmd-2": "t3-tabs.mentions" },
"mod:mentions":    { "ctrl-tab": "t3-tabs.panel-next", "ctrl-shift-tab": "t3-tabs.panel-prev" },
"mod:t3-files":    { "ctrl-tab": "t3-tabs.panel-next", "ctrl-shift-tab": "t3-tabs.panel-prev" },
"mod:review":      { "ctrl-tab": "t3-tabs.panel-next", "ctrl-shift-tab": "t3-tabs.panel-prev" }
```

(Merge into the existing `mod:` sections.) Then:

- `cmd-2` toggles by what the panel shows, not by who holds the keyboard (a `mod:` section's `cmd-2` was not seen by the host in live testing): closed or on another tab, it opens the right panel on Mentions with the keyboard in its list (arrows, `j`/`k`, `/` work at once); already on Mentions, it puts the panel away and gives the keyboard back to the terminal it came from. `esc` in Mentions goes back to the terminal and leaves the panel open.
- `ctrl-tab` / `ctrl-shift-tab` step the panel's tabs (Mentions, file previews) while the panel has the keyboard. `enter` on a file opens it in Files and hands Files the keyboard, so `ctrl-tab` goes on from there. Outside the panel `ctrl-tab` still steps terminal tabs and `cmd-1` still toggles the sidebar.
- Mentions asks for and answers the keyboard through the shared key `t3.panelFocus` (`panel-focus.js`, a copy of the layout's `shared/panel-focus.js`).
