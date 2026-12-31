<p align="center">
  <img src="./assets/banner.png" alt="Herdr Mentions dark header banner with document and link icon" width="100%">
</p>

<h1 align="center">Herdr Mentions</h1>

<p align="center">Live file, image and URL rail for your focused coding agent in Herdr App.</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981" alt="MIT licence"></a>
  <a href="https://herdr.dev"><img src="https://img.shields.io/badge/Herdr%20App-GPUI%20mod-34d399" alt="Herdr App GPUI mod"></a>
  <img src="https://img.shields.io/badge/agents-6%20harnesses-059669" alt="Supports 6 coding agents">
  <img src="https://img.shields.io/badge/platform-macOS-2563eb" alt="macOS">
</p>

Herdr Mentions is a mod for [Herdr App](https://herdr.dev) that watches the focused agent terminal and lists every file, image and URL touched or referenced in the active session. It runs as a standalone `480x740` overlay window or docks into the right panel of [Herdr Inbox](https://github.com/iurysza/herdr-inbox).

In Herdr the panel is called **Artifacts**. The repository, the mod id and its commands keep the name `mentions`, so existing symlinks and key bindings still work.

## Project and Session

- **Project** (the default, `0`) lists the artifacts saved to the focused terminal's project. They stay when sessions end. **Cards** (the default) preview each one: a page's screenshot, a picture, or the first lines of Markdown, code or a diff. **List** (`v`) fits more on screen. **Calendar** (`c`) shows a month with one to four activity dots a day; click a day or an ISO week number to see only its artifacts, and click it again for the whole month. The artifacts are listed under the month: one click opens one or unfolds a bundle, and pointing at one offers Annotate, Pin and Remove. At 900px or wider, List and Calendar show a live preview beside the list: one click previews an artifact, and pointing at one offers its actions. Use `j` and `k` to browse, click a page to interact with it, and press `Esc` to return to the list. In a narrower panel the preview takes the whole panel, with Back to return: click an artifact in Calendar, or double-click it in List. With no project in focus it lists every project's. **For me** (the default) hides what agents hand each other; **All** (`i`) shows it too, marked **Internal**. **Press** lists the project's daily reports together with the Front Pages and Weekly Editions about every project, and the Calendar puts each on the day it covers. Filter by kind, tag, **Pinned** or search, then open, annotate, pin or remove. Remove takes the entry off the list and never deletes the file.
- **Session** (`1`, `2`, `3`) shows what the focused agent touched or mentioned, as **Cards**, **Turns** or **Files**. Press `s` or the bookmark to save an item to the project.

Search looks inside the files too: what a page shows, its HTML, CSS and JavaScript, and Markdown, JSON, code and diffs. Every word must match, in the title and details or in the file. Titles come first, and an artifact found by its file shows the matching line. Images, PDFs, media and archives match by title and details only, as do links. The first 1 MB of each file is searched.

The list comes from `~/.projects/<slug>/artifacts/index.json` (schema version 1). Every change goes through the `nexus artifact` command, so saving, pinning and removing need a `nexus` that has it. Items from a linked machine can't be saved.

## Why this exists

Long agent sessions bury modified files, screenshots and documentation links hundreds of lines up in scrollback. Mentions reads the active session transcript directly, verifies text-scanned paths on disk and groups them by turn or by folder so you can jump straight to any artifact with one key.

## How it works

```mermaid
flowchart LR
  Term["Focused terminal"] -->|"metadata + argv"| Detect["Agent detector<br/>Pi, AGY, Claude, Codex, Cursor, OpenCode"]
  Detect -->|"lsof / labels / SQLite"| Session["Session transcript<br/>last 2 MB, up to 30 turns"]
  Session -->|"extract + stat on disk"| Model["Turns & Files views<br/>priority M > R > $ > text"]
  Model -->|"Enter / a / e / o / y"| Actions["Preview, Annotate, Neovim, macOS app, clipboard"]
```

Mentions refreshes every 4 seconds and reads up to 30 recent turns from the last 2 MB of the active session transcript. It paints from the newest 128 KB of records first and fills in the rest right after. Each poll reads only the complete lines the agent appended since the last one, and returning to a terminal shows its last list at once. Tool output and Pi bookkeeping records never leave the session's Mac, and reads from a linked Mac travel gzipped:

- In the Session scope, switch between **Cards** (`1`), **Turns** (`2` / `t`) and **Files** (`3` / `f`) while keeping selection on the active item.
- **Turns** groups items chronologically, placing written files first and 4-up image thumbnail strips after regular files.
- **Files** builds compacted folder trees split by root (active worktree with git branch, `~/.config/herdr-app` live setup, scratch folders and links), collapsing single-child folders and shortening UUIDs.
- Priority ranks written (`M`), read (`R`), command (`$`) and text (`"`) mentions, deduplicating per turn and showing occurrence counts (`×N`) in **Files**.
- Text-scanned paths are checked on disk so nonexistent paths drop out, while explicit tool-call paths always stay.
- Inline Markdown link captions and `:line` / `#L` anchors stay attached to their target so Neovim (`e`) opens at the captured line.

## Supported agents

Mentions detects the active agent from Herdr terminal metadata and foreground process arguments, then resolves its session in order.

| Agent | Detection | Session resolution |
| --- | --- | --- |
| Pi | `pi.session.file` label, `pi` app or binary | `pi.session.file` (or absolute `pi.session`) label, `--session` flag or root session under `~/.pi/agent/sessions/--<cwd>--/` matched by process start, then by terminal start (a Pi restarted on the same session) |
| Antigravity CLI | `antigravity` or `agy` | Open `presence/<uuid>.lock` or `conversations/<uuid>.db` via `lsof`, `--conversation`/`--resume`/`-r` flag or `conversation_summaries.db` matched by workspace URI |
| Claude Code | `claude-code` or `claude` | `~/.claude/sessions/<pid>.json`, `--resume`/`--session-id` flag or `~/.claude/projects/<slug>/*.jsonl` matched by start time |
| Codex | `codex` | Open rollout or `thread-writer-locks/<uuid>.lock` via `lsof`, `resume <id>`/`--session`/`--thread` flag or `~/.codex/state_5.sqlite` matched by `cwd` and time |
| Cursor | `cursor`, `cursor-agent` or `agent` | Open transcript via `lsof`, `--resume` flag or `~/.cursor/projects/<slug>/agent-transcripts/*/*.jsonl` matched by start time |
| OpenCode | `opencode` | `-s`/`--session` flag or `~/.local/share/opencode/opencode.db` (`session_v2`), querying `session_message` and `session_part` read-only via `sqlite3` |

## Install

### Standalone overlay

Clone this repository and symlink `mod/mentions` into `~/.config/herdr-app/mods/mentions`:

```sh
git clone https://github.com/iurysza/herdr-mentions
mkdir -p ~/.config/herdr-app/mods
ln -s "$(pwd)/herdr-mentions/mod/mentions" ~/.config/herdr-app/mods/mentions
```

Open **Artifacts** from the Herdr command palette or bind `mod.open:mentions` in `~/.config/herdr-app/keys.json`.

### Herdr Inbox right panel

After creating the symlink above, [Herdr Inbox](https://github.com/iurysza/herdr-inbox)'s `scripts/update.sh` detects `~/.config/herdr-app/mods/mentions/main.js` and keeps the `mentions` slot in `panel-body`. Add these bindings to `~/.config/herdr-app/keys.json` to toggle Mentions with `cmd-2` and step right-panel tabs with `ctrl-tab`:

```json
{
  "global": {
    "cmd-2": "t3-tabs.mentions"
  },
  "layout:herdr-t3": {
    "cmd-2": "t3-tabs.mentions"
  },
  "mod:mentions": {
    "cmd-t": "t3-chrome.surface-menu",
    "cmd-w": "t3-tabs.panel-close-surface",
    "ctrl-tab": "t3-tabs.panel-next",
    "ctrl-shift-tab": "t3-tabs.panel-prev"
  }
}
```

## Links that open in your browser

Links to sign-in sites are never shot or previewed inline. Their card draws an unfurl face (site mark, name, a title read from the URL), shows an arrow-up-right mark on hover, and Enter or a click opens the system browser. Set the list in `~/.config/herdr-app/settings.json`; it is read again on each refresh. Patterns match the host or any subdomain:

```json
"mentions": { "open_externally": ["github.com", "*.atlassian.net", "*.slack.com", "linear.app", "notion.so", "docs.google.com"] }
```

That list is the default when the key is missing. An empty list turns it off.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `j`, `Down` / `k`, `Up` | Move to next or previous row |
| `Home` / `G`, `End` | Jump to first or last row |
| `]` / `[` | Jump to next or previous top-level group |
| `h`, `Left` / `l`, `Right` | Fold or unfold a group or step through nested folders |
| `0` | Show the **Project** scope |
| `v` / `c` | In Project, go to the next of **Cards**, **List** and **Calendar** / open **Calendar** |
| `<` / `>` | In **Calendar**, previous or next month |
| `i` | In Project, switch between **For me** and **All** |
| `1` / `2` / `3` | Show the Session scope's **Cards**, **Turns** or **Files** view (`t` / `f` aliases in the Session scope) |
| `s` | Save the selected session item to the project (in a preview of a page or Markdown file, `s` shows its source) |
| `p` / `x` | In Project, pin or unpin, or remove from the list (press `x` twice) |
| `/` | Focus the live filter (`Enter`, `Down` or `Esc` returns to the list) |
| `Enter` | Fold a folder, open an inline split/expandable preview or open a sign-in URL in your browser |
| `a` | Annotate the selected file or URL in Plannotator |
| `f` | Toggle expanded preview while previewing in **Files** |
| `e` | Open a non-image file in Neovim in a right split at the captured line |
| `o` | Open a file, image or URL in its default macOS app |
| `y` | Copy the absolute file path or URL to the clipboard |
| `Esc` | Close preview, clear filter or return focus to the agent terminal |

## Architecture

Start with the [Herdr Mentions knowledge base](./ai-artifacts/_index.md). It maps the [domain language](./ai-artifacts/CONTEXT.md) and [runtime architecture](./ai-artifacts/architecture.md), covering the 6-agent session resolver, mention priority rules and Herdr Inbox focus handoff.

## Checks

Run the pure Node test suite and validate the mod with Herdr App:

```sh
./scripts/check.sh
```

To see the panel in a private Herdr with synthetic data, run `scripts/demo.sh up`, then `scripts/demo.sh down`. It needs a `herdr-inbox` checkout.

## Licence

[MIT](./LICENSE)

## Agents on a linked machine

Mentions follows agents on linked machines too (terminal addresses such as `jetson-nano/t101`). It finds and reads the session on that machine through Herdr (`exec` and `readTextFile` with `{ on }`), using that machine's own home folder. Previews, thumbnails and Open in app use a copy pulled into `cache/mentions/<view>-remote/<machine>/` (at most 8 MB per file, once per view). Neovim and Herdr Files are hidden for remote files; Enter opens the preview instead. The header shows `remote: <machine>`. Links behave as before.
