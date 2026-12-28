#!/bin/sh
# The Artifacts panel in a private Herdr with synthetic data: herdr-inbox's control-room demo plus this checkout's mod, a session
# to read and a project index. Its own app home, core and HOME; the live app, its keys and its layout are never touched.
#
#   demo.sh up            start it (NEXUS_BIN: a nexus with `artifact`; default: the one on PATH)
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

  [ -f "$P/project.json" ] || jq -n --arg r "$H/code/beacon-app" '{ schemaVersion: 1, slug: "beacon-app", name: "Beacon Mobile", folders: [{ path: $r, role: "primary", git: true }] }' > "$P/project.json"
  mkdir -p "$P/artifacts/studio"
  printf '<!doctype html><title>Onboarding studio</title><body style="font:16px system-ui;padding:40px"><h1>Onboarding studio</h1><p>Three directions for the first run.</p>' > "$P/artifacts/studio/index.html"
  printf 'diff --git a/src/cache.js b/src/cache.js\n--- a/src/cache.js\n+++ b/src/cache.js\n@@ -1 +1 @@\n-export const CACHE_TTL_MS = 300000;\n+export const CACHE_TTL_MS = 30000;\n' > "$P/artifacts/cache-ttl.patch"
  printf '# Sync queue contract\n\nEvery event replays once, by its UUID.\n' > "$P/artifacts/sync-queue-spec.md"
  printf 'old\n' > "$P/artifacts/old-notes.md"
  add() { run nexus artifact add beacon-app "$@" >/dev/null; }
  add "$P/artifacts/old-notes.md" --title "Kickoff notes" --tag planning
  add "https://example.com/docs/offline-sync" --title "Offline sync guide" --tag sync --tag reference
  add "$P/artifacts/cache-ttl.patch" --title "Cache TTL fix" --tag auth --card crd_01DEMOAUTHTTL
  add "$P/artifacts/studio" --title "Onboarding studio" --tag design --summary "Three directions for the first run."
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
  sync) sync ;;
  do) shift; run "$@" ;;
  down)
    # The page preview's browser daemon runs on its own; stop this demo's, by its app home.
    pid=$(jq -r '.pid // empty' "$A/data/mentions-browser/state.json" 2>/dev/null || true)
    [ -z "$pid" ] || ! ps -o command= -p "$pid" | grep -qF "$A" || kill "$pid"
    # Its Chrome can outlive it; the profile folder names this demo's alone.
    pkill -f -- "--user-data-dir=$A/data/mentions-browser/profile" || true
    sh "$room" down ;;
  *) sed -n '2,8p' "$0" >&2; exit 2 ;;
esac
