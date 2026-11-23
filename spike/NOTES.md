# Spike notes: zz-spike-mentions (throwaway)

Date: 2026-11-23. Source: `spike/zz-spike-mentions/{mod.json,main.js}`. Screenshots: `spike/shots/`.
Live link: `~/.config/herdr-app/mods/zz-spike-mentions` -> the repo folder (the only live-config change).

## Verdict

Option A works. A herdr-app mod can map the focused terminal to its Pi session file and list the newest
deduped file and URL mentions, and follows focus live. `herdr-app check` passes.

## What worked (evidence)

- **Focus follow.** `focused().terminal` changed when I ran `herdr-app do pane.focus --terminal t14r`; the panel
  switched from t156 to t14r within one render and listed t14r's mentions (`shots/04-t14r.png`,
  `04-crop.png`: session `2026-11-23T09-57-35-203Z_01a207d6...jsonl`, "via start-time match (203 ms)").
- **Terminal -> session.** `hc get <t> --json` gave `cwd`, `foreground.pid`. Process start came from
  `date -j -f "%a %b %e %T %Y" "$(ps -o lstart= -p PID | sed 's/ *$//')" +%s` run through `exec("sh", ...)`
  (macOS `ps` has no `etimes`; the date parse needs the trailing blanks stripped). Candidates come from `ls` of
  `~/.pi/agent/sessions/--<cwd with / -> ->--` with the UTC time parsed out of the filename (no header read
  needed for ranking), then `head -n1` to confirm a root session (`parentSession` absent/null).
- **Mentions.** `tail -c 2000000 <file>` via `exec` (8 MiB cap is fine), drop the partial first line, parse
  JSON lines. `read/edit/write` -> `arguments.path`; `bash` -> regexes over `arguments.command`; `text`
  items -> URL + path regexes. Newest first, deduped, 30 rows, marker colored per kind. Paths found by regex
  are kept only if `[ -f ]` says they exist (one `sh -c` batch); tool-argument paths are kept as given.
- **Click on a file.** `run("pane.split", {direction:"right", pane, argv:["nvim","+LINE",path]})` opened
  an nvim split beside the agent (t158/t159; `shots/06-after-split.png`, `hc get` showed the exact argv).
  New pane takes focus.
- **Click on a URL.** `exec("open", [url])` dispatched with no error and without opening a pane. I could
  not observe the browser (see gaps).
- **Showing it with no layout edit.** `mod.json` `"place":"none"` plus `"overlay":{"kind":"window","key":..,
  "width":460,"height":620}`, opened with `herdr-app do mod.open --name zz-spike-mentions` (run it again to close).
  A window overlay does not take focus, so `focused()` stays on the agent terminal.
- **Test hook.** `nextCommand()` loop: `herdr-app do zz-spike-mentions.click-N` and `.click-url` run the same
  `open()` a click runs.

## APIs used

`herdr`: `focused`, `agents`, `hc`, `exec`, `home`, `theme`, `run`, `checking`, `closeOverlay`, `props`,
`nextCommand`. `gpui-kit`/`gpui-base`: `View`, `div`, `h_flex`, `v_flex`, `.overflow_y_scrollbar()`,
`.hover`, `.on_click`, `.truncate`, `.when`, `.children`. `cx.spawn`, `cx.timer.every(4000)`. Commands:
`mod.open`, `pane.split`, `pane.focus`, `terminal.kill`.

## Gaps and bugs (with evidence)

1. **Same-second starts are ambiguous.** `ps lstart` has 1 s resolution. This worker (session `...28-746Z`)
   and a sibling (`...28-727Z`) started in the same second; the plain nearest-time pick chose the sibling and
   showed another agent's files (`shots/01-first.png`: `/tmp/recommendation-390-*.png`, not mine). Fix in the
   spike: break ties by checking that the first user message (first 80 chars) appears in the terminal's argv
   (the launch prompt). Result: "via start-time 746 ms + prompt match among 2" (`03-crop.png`). This fails for an
   agent started by typing `pi` in a shell (no prompt in argv) and shows "AMBIGUOUS" then. Needs the planned
   Pi extension that labels the terminal with its session path.
2. **`foreground.argv` is mangled** for t14r: `["pi","","","",""]`. Use the terminal's own `argv`
   (the `zsh -lic` wrapper holds the real args and prompt). No `--session` appeared in any argv tried.
3. **`/new`, `/resume`, forks** switch the file under a live process: not handled (time match would be stale).
4. **A mod pane would lose focus tracking.** `focused().terminal` is null for mod panes, so a docked panel
   must remember the last agent terminal (the spike does, and ignores non-agent terminals via `agents()`;
   before that filter the panel followed focus onto the new nvim pane and showed "no session within 4s").
5. **Hot reload does not refresh an already open overlay.** After saving main.js the old build kept running
   (`shots/02-promptmatch.png` showed old text); toggle with `mod.open` twice. Live reload is fine for docked mods.
6. **Mod folder not seen for ~1-2 s after the symlink.** First `mod.open` returned `no mod folder
   "zz-spike-mentions"`; the retry worked.
7. **Real mouse click not driven.** `peekaboo click --app Herdr` (background) failed: "No pressable
   accessibility element was found"; a foreground synthetic click would move the user's mouse, so I used the
   `nextCommand` hook instead. Row hit-testing/`on_click` itself is therefore unverified by a real click.
8. **URL open unobserved.** `open` returned without error; I could not read Chrome's front tab (`osascript`
   hung on an Apple-events prompt and I killed it; Chrome History showed nothing for the URL). Treat as
   probably fine, not proven.
9. **Regexes are crude.** `/tmp/`-style prefixes, quoted paths with spaces, `~user`, relative paths with no
   slash, and tokens like `a/b` that are not files are mishandled; trailing punctuation is stripped only for URLs.
   Bash paths from `cd x; ...` are resolved against the session cwd, not the `cd` target. Port termscope
   `492-703` for the real thing.
10. **Cost unmeasured.** A refresh runs hc + ps + ls + head + tail + parse every 4 s and on focus change. For a
    >100 MB file `tail -c` is cheap, but I did not time 2 MB of JSON parsing in the mod runtime. No incremental
    offset reading.
11. **The window overlay covers the agent text** and is draggable; it is a spike surface, not the docked panel.
12. User and tool-result text are not scanned (spec scope: assistant text and tool calls only).

## Clean-up

Remove the live link (leaves the repo files):

    rm ~/.config/herdr-app/mods/zz-spike-mentions

State when I finished: no overlay open, no extra panes of mine (I killed the nvim splits t158 and t159).
