#!/bin/sh
# The Artifacts panel in a private Herdr with synthetic data: herdr-inbox's control-room demo plus this checkout's mod, a session
# to read and a project index. Its own app home, core and HOME; the live app, its keys and its layout are never touched.
#
#   demo.sh up            start it (NEXUS_BIN: a nexus with `artifact`; default: the one on PATH)
#   demo.sh calendar      swap the index for a synthetic month, for the Calendar
#   demo.sh sync          copy the mod in again
#   demo.sh do <cmd...>   run herdr-app, herdr-ctl, hc or nexus inside it
#   demo.sh down          stop it and delete it
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/file-browser-files.sh"
inbox=$(find_inbox "$repo") || { echo "herdr-inbox checkout not found; set HERDR_INBOX" >&2; exit 1; }
export DEMO="${DEMO:-/private/tmp/herdr-artifacts-qa}"
room="$inbox/scripts/demo/control-room.sh"
H=$DEMO/home A=$DEMO/app P=$DEMO/home/.projects/beacon-app
run() { sh "$room" do "$@"; }
sync() { rsync -a --exclude gpui-kit.d.ts --exclude jsconfig.json --exclude 'check-*' "$repo/mod/mentions/" "$A/mods/mentions/"; }

up() {
  nexus=$(realpath "${NEXUS_BIN:-$(command -v nexus)}")
  "$nexus" artifact --help >/dev/null 2>&1 || { echo "$nexus has no artifact command; set NEXUS_BIN" >&2; exit 1; }
  sh "$room" up
  sync
  # The page's slot in the right panel, as herdr-inbox's update.sh adds it.
  f=$A/layouts/herdr-inbox.json
  jq '(.. | objects | select(.id? == "panel-body") | .children) += [{ id: "mentions", type: "block", content: { mod: "mentions" } }]' "$f" > "$f.new" && mv "$f.new" "$f"
  # The demo's stand-in nexus for the Project page, the real one for artifacts.
  mv "$H/.local/bin/nexus" "$H/.local/bin/nexus-demo"
  printf '#!/bin/sh\n[ "$1" = artifact ] && exec "%s" "$@"\nexec "%s" "$@"\n' "$nexus" "$H/.local/bin/nexus-demo" > "$H/.local/bin/nexus"
  chmod +x "$H/.local/bin/nexus"
  if command -v herdr-ctl >/dev/null 2>&1; then ln -s "$(realpath "$(command -v herdr-ctl)")" "$H/.local/bin/herdr-ctl"; fi

  # Card pictures of pages use Playwright's headless Chrome when there is one; the system's takes many seconds a page.
  if [ -d "$HOME/Library/Caches/ms-playwright" ]; then mkdir -p "$H/Library/Caches"; ln -sfn "$HOME/Library/Caches/ms-playwright" "$H/Library/Caches/ms-playwright"; fi

  [ -f "$P/project.json" ] || jq -n --arg r "$H/code/beacon-app" '{ schemaVersion: 1, slug: "beacon-app", name: "Beacon Mobile", folders: [{ path: $r, role: "primary", git: true }] }' > "$P/project.json"
  mkdir -p "$P/artifacts/studio"
  # The page draws its own cards, as real studios do: a renderer that runs no scripts would leave them out.
  cat > "$P/artifacts/studio/index.html" <<'HTML'
<!doctype html><title>Onboarding studio</title>
<style>body{margin:0;font:18px system-ui;background:#f4efe6;color:#1d2a26;padding:44px 52px}h1{font-size:46px;margin:0 0 8px}main{display:flex;gap:24px;margin-top:34px}section{flex:1;height:360px;border-radius:22px;padding:24px;color:#fff;font-size:26px;font-weight:600}</style>
<h1>Onboarding studio</h1><p>Three directions for the first run.</p><main></main>
<script>for (const [n, c] of [["Guided", "#1f6f5c"], ["Playful", "#d9643a"], ["Quiet", "#34435e"]]) document.querySelector("main").insertAdjacentHTML("beforeend", `<section style="background:${c}">${n}</section>`);</script>
HTML
  cat > "$P/artifacts/flow.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="#14213d"/><circle cx="330" cy="400" r="150" fill="#fca311"/><circle cx="950" cy="400" r="150" fill="#2a9d8f"/><path d="M500 400h260m-60-50 60 50-60 50" stroke="#fff" stroke-width="22" fill="none"/></svg>
SVG
  sips -s format png "$P/artifacts/flow.svg" --out "$P/artifacts/flow.png" >/dev/null 2>&1 || qlmanage -t -s 1280 -o "$P/artifacts" "$P/artifacts/flow.svg" >/dev/null 2>&1 && [ -f "$P/artifacts/flow.png" ] || mv "$P/artifacts/flow.svg.png" "$P/artifacts/flow.png"
  printf 'diff --git a/src/cache.js b/src/cache.js\n--- a/src/cache.js\n+++ b/src/cache.js\n@@ -1 +1 @@\n-export const CACHE_TTL_MS = 300000;\n+export const CACHE_TTL_MS = 30000;\n' > "$P/artifacts/cache-ttl.patch"
  printf '# Sync queue contract\n\nEvery event **replays once**, in order, by its `UUID`.\n\n## Rules\n\n- The queue survives a restart\n- A retry waits twice as long each time\n' > "$P/artifacts/sync-queue-spec.md"
  printf 'old\n' > "$P/artifacts/old-notes.md"
  add() { run nexus artifact add beacon-app "$@" >/dev/null; }
  add "$P/artifacts/old-notes.md" --title "Kickoff notes" --tag planning
  add "https://example.com/docs/offline-sync" --title "Offline sync guide" --tag sync --tag reference
  add "$P/artifacts/cache-ttl.patch" --title "Cache TTL fix" --tag auth --card crd_01DEMOAUTHTTL
  add "$P/artifacts/studio" --title "Onboarding studio" --tag design --summary "Three directions for the first run."
  add "$P/artifacts/flow.png" --title "Sync flow diagram" --tag sync
  add "$P/artifacts/reports/perf-audit.md" --title "Cold start performance audit" --tag perf --card crd_01DEMOMETRIC
  add "$P/artifacts/sync-queue-spec.md" --title "Sync queue contract" --tag sync --tag architecture --pin --card crd_01DEMOSYNCQQ --summary "What the offline queue promises: every event replays once, in order, by its UUID."
  rm "$P/artifacts/old-notes.md"

  # A Pi session for the Lead's terminal, so the Session scope has something to read.
  s=$H/session.jsonl now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
  jq -nc --arg now "$now" --arg r "$H/code/beacon-app" --arg p "$P" '
    { type: "session", id: "demo", timestamp: $now, cwd: $r },
    { type: "message", id: "m1", timestamp: $now, message: { role: "user", content: [{ type: "text", text: "Write the release checklist" }] } },
    { type: "message", id: "m2", timestamp: $now, message: { role: "assistant", content: [
      { type: "toolCall", id: "c1", name: "write", arguments: { path: ($p + "/artifacts/handoffs/release-readiness.md"), content: "x" } },
      { type: "toolCall", id: "c2", name: "read", arguments: { path: ($r + "/README.md") } },
      { type: "toolCall", id: "c3", name: "edit", arguments: { path: ($r + "/src/cache.js") } } ] } }' > "$s"
  lead=$(jq -r .leadTerminal "$DEMO/nexus-state.json")
  run hc label "$lead" "pi.session.file=$s" >/dev/null
  run herdr-app do layout.switch '{"name":"herdr-inbox"}' >/dev/null
  run herdr-app do pane.focus "$(jq -nc --arg t "$lead" '{ terminal: $t }')" >/dev/null
  run herdr-app do t3-tabs.surface:mentions >/dev/null
  echo "artifacts demo: lead $lead"
}

case ${1-} in
  up) up ;;
  calendar) node "$repo/scripts/demo-calendar.mjs" "$P/artifacts" ;;
  sync) sync ;;
  do) shift; run "$@" ;;
  down)
    # The page preview's browser daemon runs on its own; stop this demo's, by its app home.
    pid=$(jq -r '.pid // empty' "$A/data/mentions-browser/state.json" 2>/dev/null || true)
    [ -z "$pid" ] || ! ps -o command= -p "$pid" | grep -qF "$A" || kill "$pid"
    # Its Chrome can outlive it; the profile folder names this demo's alone.
    pkill -f -- "--user-data-dir=$A/data/mentions-browser/profile" || true
    sh "$room" down ;;
  *) sed -n '2,9p' "$0" >&2; exit 2 ;;
esac
