# Herdr Mentions Pane: which way to build it

Status: research done, nothing built. Date: 2026-11-23.

## Recommendation

Build it as a **herdr-app mod** that sits in the right-hand panel of the `herdr-t3` layout, under Files. Feed it from the focused agent's Pi session file. Port termscope's path and URL rules to JavaScript; leave termscope itself alone.

## The surprise that changes the picture

The brief assumed mods are sandboxed. That is true for **Sheprd** (`/Applications/Herdr.app`, Luau mods). But the window Iury uses with the `herdr-t3` layout and the Files panel is **herdr-app** (`~/Applications/Herdr.app`). Its mods are trusted JavaScript:

- `exec(cmd, args)`, `readTextFile(path)`, `watchFolder(dir)` and `hc(...)` are all available.
- `focused()` returns the focused terminal and agent. The mod re-renders when focus changes, so no polling.
- Evidence: `~/.config/herdr-app/AGENTS.md` line 1140, "Mods are trusted code: commands and network access are unrestricted".

So a mod can read the session file itself. No outside data channel is needed.

## Options compared

| Option | Works? | Why |
|---|---|---|
| A. herdr-app mod in the right panel (recommended) | Yes | Reads the session file, follows focus live, sits next to Files, opens files and links. |
| B. TUI in a split pane | Yes, with friction | Has to poll `herdr-app status` for focus. Clicking it makes it the focused pane, so it must remember the last agent pane. Looks like a terminal, not like Files. |
| C. Herdr plugin, like termscope | Probably not | Plugins belong to the legacy `herdr` TUI. Their panes are invisible in herdr-app (from the herdr skill; not tested). |
| D. Sheprd Luau mod plus a data channel | No | Sandbox has no file or process access and no field an outside process can write. Links must be `https://`. |
| E. Sheprd browser side pane | No | Only works in the Sheprd window, and the page cannot open files. |

## How option A would work

1. **Which agent.** `focused().terminal` gives the terminal, for example `t14r`. `hc get t14r --json` gives its cwd, argv and process id.
2. **Which session file.** Pi keeps one folder per working folder under `~/.pi/agent/sessions`. Pi does not hold the file open and sets no environment variable, so the mod finds it like this:
   - If the command line has `--session <path>`, use that.
   - Otherwise take the session in the cwd folder whose start time matches the process start time (within a second or two) and that has no parent session.
   - Tested on this lead's own terminal: it found the right file. "Newest file in the folder" is wrong, because subagent sessions land in the same folder.
   - Weak spot: `/new`, `/resume` and forks switch the file while the process keeps running. A ~20-line Pi extension that writes the session path to an `hc` label on start and on every switch would fix this. That extension lives outside this repo, so it needs Iury's go.
3. **What to list.** Each line of the session file is one record.
   - `read`, `edit`, `write` tool calls carry exact paths in `arguments.path`.
   - `bash` calls carry paths inside `arguments.command`. Extract with termscope's rules and keep only paths that exist.
   - Links come from user and assistant text, and tool-call arguments such as subagent prompts.
   - Skip tool output by default: it is large and noisy.
   - Show newest first, deduped, with a marker for edited, read or mentioned.
4. **Big files.** Some sessions exceed 100 MB. Read from a saved byte offset and only parse new lines.
5. **Opening.** Files open in an nvim split beside the agent (`nvim +LINE path`, through herdr-app's own `pane.split`), or in the Files panel. Links open in the default browser with `open`. termscope's own nvim opener calls the legacy `herdr` command, which herdr-app cannot see, so we cannot call it directly.

## termscope reuse

- termscope is one Python script. Its URL and path rules are pure functions over text (`termscope` lines 492–703).
- Calling Python on every focus change would be slow and would need a new stdin mode in termscope, which means changing termscope.
- So: copy the rules to JavaScript, with a comment pointing back to the source lines, and test against termscope's cases.

## Scope for a first version

- Pi sessions only.
- Claude Code (`~/.claude/projects`) is easy to add later. Codex is harder, because its paths sit inside free shell text.

## What happens next

A throwaway spike of option A is being built now in this repo. It will show the focused agent's mentions in a temporary panel. It gets removed after the test, whatever Iury decides.
