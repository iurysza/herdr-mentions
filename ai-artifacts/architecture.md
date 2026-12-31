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

## Project scope

`mod/mentions/artifact-index.js` holds the pure logic: parsing the v1 index, sorting, filters, project detection and the `nexus` arguments. `main.js` reads the index every 4 seconds and after each change, and checks on disk which files still exist. It never writes the index: pin, remove and save run `nexus artifact`.

- **Cards and List**: two drawings of the same filtered rows. Cards use the Session cards' picture and text pipeline (`cacheArtifacts`), only for the cards built so far. Saved pages are shot by `browserd.mjs --shot`, because QuickLook runs no scripts; QuickLook is the fallback without a Chrome. Pictures and text are kept by path and `mtime-size`, so a rewritten file is read again within 30 seconds.
- **Beside the list**: from `SPLIT_W` (900 px), List and Calendar keep a `RAIL_W` rail and preview the selected artifact beside it (`splitView()`). `syncDetail()` follows the selection on render, so a filter, a removal and a click obey the same rules, and `splitKey()` holds the keys the preview adds to the list.
- **Subtitles**: `rowSubtitle()` in `artifact-calendar.js` words the line under a title in List and Calendar. The project shows only when every project does; the board card is in the tooltip.
- **Search inside files**: `mod/mentions/artifact-search.js` (pure; `check-artifacts.cjs`). Nothing is read until there is a query. `searchInside()` then sends batches of up to 24 files or 1 MB to one Perl process each (`READ_INSIDE`), which strips tags, decodes entities, drops embedded base64 and skips files with a NUL byte. The text is kept in memory by path and `mtime-size` (mtime in ms). Perl also returns a bitmap of each file's 2 to 4 character runs, which `holdsAll()` checks before it scans any text: Herdr's JS engine scans only about 0.6 MB a millisecond. `gramHash` in JS and the sum in the Perl script must stay the same. All text together is capped (`INSIDE_TOTAL_MAX`); files past it match by their record, and the list says how many.
- **Audience**: `audience: "internal"` in the index marks what agents hand each other; anything else, or nothing, is for the user. `buildProjectRows` applies it before every other filter, so all three layouts agree.
- **Press**: a filter in the kind row, not a kind a record can have (`KIND_FILTERS`, `isPress()` in `artifact-index.js`). It takes reports tagged `press`, tagged `front-page`, or registered by the author `press` (the first editions are tagged `journal`). For one project, `READ_PROJECT_AND_PRESS` also reads the indexes that mention `front-page` or `weekly`, and `mergeIndexes(files, home)` keeps only the editions about every project from them, each page once. `buildProjectRows` shows those only under Press. `coveredDay()` finds the day a report is about in its tags, file name, title, then folders; an ISO week counts as its Sunday. The Calendar places the report there, in a **Press** section, and uses the index dates when no day is found. A script can send `kind:press`.
- **Calendar**: the same filtered rows by date, from `mod/mentions/artifact-calendar.js` (pure; `check-calendar.cjs`). Apart from Press, it reads only the index's `createdAt` and `updatedAt`, never file times. An update within a minute of creation is not a modification, and entries with no valid date are counted, not placed. `buildCalendar` returns the month grid and one flat list of sections, bundles and items, which `stepKey` walks. Bundles go by board card, task, session, the folder a run wrote to, then title prefix. A script can send `calendar:2026-12-28` or `calendar:2026-W53`. Motion answers clicks only (`usingKeys` turns it off): a new period fades in and a clicked bundle grows open. A Calendar line has a fixed height, `CAL_ROW_H`, because that growth needs it. `scripts/demo.sh calendar` fills the demo with a synthetic month.
- **Which project**: the focused terminal's `project` label, then its space, then the deepest project folder that holds its working folder. None, or a linked machine's terminal, shows every project on this Mac.
- **Saved files are local**: `machineOf()` returns null for an artifact, so it opens from this Mac even while the focused agent is remote. Its notes to that agent still carry only the file's name.
- **Failures**: a missing index is an empty state, an unreadable one is named, and one bad record is dropped alone.

## Session resolution

Every refresh cycle checks `focused()` for the active terminal, inspects Herdr metadata and foreground process arguments via `hc`, and classifies the agent with `detectAgent()`. Resolution follows an explicit priority waterfall per harness:

1. **Pi**: reads `pi.session.file` (or absolute `pi.session`) terminal label first, then `--session` argv flag, then the root session file under `~/.pi/agent/sessions/--<cwd>--/` named within 4 seconds of the process start, then within 4 seconds of the Herdr terminal's start (`created_ms`), using the launch prompt as tie-breaker. The terminal start covers a Pi that quit and came back on the same session (`pi -c`, `pi -r`, an update) when no label says so: its new process start matches no file name. One shell call returns the process start and the first line of every candidate.
2. **Antigravity CLI (`agy`)**: checks open `presence/<uuid>.lock` or `conversations/<uuid>.db` handles via `lsof`, then `--conversation`, `--resume` or `-r` flags, then `conversation_summaries.db` matched by workspace URI. Reads `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
3. **Claude Code**: checks `~/.claude/sessions/<pid>.json`, then `--resume` or `--session-id` flags, then `~/.claude/projects/<slug>/*.jsonl` matched by start time or recency. Skips `tool_result` turns and sidechain records.
4. **Codex**: checks open rollout JSONL or `thread-writer-locks/<uuid>.lock` via `lsof`, then `resume <id>`, `--session` or `--thread` flags, then `~/.codex/state_5.sqlite` matched by `cwd` and time. Parses `apply_patch`, `exec` wrappers and `function_call`.
5. **Cursor**: checks open transcripts via `lsof`, then `--resume` flag, then `~/.cursor/projects/<slug>/agent-transcripts/*/*.jsonl`.
6. **OpenCode**: checks `-s` or `--session` flags, then `~/.local/share/opencode/opencode.db` (`session_v2`), reading `session_message` and `session_part` through read-only `sqlite3`.

Transcript reads are capped at the tail 2 MB and 30 recent turns so large sessions do not stall the UI thread.

## Session reads

`SessionReader` in `mod/mentions/main.js` keeps each terminal's session between polls: the resolved session, the byte offset read so far, an incremental parser (`createParser()` in `mod/mentions/model.js`), which text-found paths exist, and the last result.

- **First paint**: one round trip returns size, branch and first line. It also returns the newest 128 KB of records that Mentions keeps from the 2 MB window. Text-found paths not checked yet stay hidden, and the result is `partial`.
- **Fill in**: the panel fetches again at once. It reads the older part of the window in parallel with the poll, restarts the parser on the whole text, and checks the new paths in one call.
- **Polls**: one call returns the size and only the complete lines appended since the last offset. A file that shrank is read again from the start. The offset moves only after every read of that fetch succeeded.
- **Session switches**: every 10 s, and on return to a terminal, `hc get` and the resolver run again. A session switch that changes no pid, label or argv (Claude `/clear`, Codex `/new`, OpenCode, a Pi file that appears late) still moves the panel to the new session.
- **Line-exact reads**: `SPAN_PERL` runs on the session's own Mac. It reads a byte span, cuts only at line ends and reports the exact span it covers. A record is therefore never split between reads, and neither is a UTF-8 character. It drops records Mentions never uses (`SLIM_SKIP_PERL`: tool output, and Pi bookkeeping such as `compaction` and `custom`). `skippableRecord()` is the same rule in JS. Reads from a linked Mac are gzipped there and unpacked here, because the link moves about 0.5 MB/s.
- **Path checks**: each text path is checked once. A missing one is checked again after 30 s.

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

Text sizes and corners come from herdr-inbox's shared scale. `scripts/vendor-file-browser.sh` copies `tokens.js`, `parts.js` and `button.js` into `mod/mentions/fb/`, and `mod/mentions/check-scale.cjs` fails a literal that is off it.

Two scripts in `bench/` cover speed and parse fidelity:

```sh
# Load time inside the live app (QuickJS, real hc round trips): cold first paint, complete, polls, switch-back.
bench/run.sh work-herdr/t16c:t17b t17b:work-herdr/t16c
bench/run.sh --rev 2529ce4 work-herdr/t16c:t17b t17b:work-herdr/t16c   # the same, for an older build
# The parser, fed at once, in pieces or through the Perl filter, must read real sessions exactly as the old one did.
node bench/parity.mjs
```
