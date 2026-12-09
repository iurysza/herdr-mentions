#!/bin/sh
# Time how long Mentions takes to load a session, inside the live Herdr app.
#
#   bench/run.sh [--rev <git rev>] [--rounds N] [--append BYTES] [--out FILE] <terminal>:<other terminal>...
#
#   bench/run.sh jetson-nano/t16c:t17b t17b:jetson-nano/t16c
#   bench/run.sh --rev 2529ce4 jetson-nano/t16c:t17b t17b:jetson-nano/t16c
#
# It installs the Mentions build (this checkout, or --rev) as a temporary mod `mentions-bench`, opens it as a
# small overlay that times the panel's own load path for each terminal, then removes the mod and prints the
# medians. Read-only for the sessions: growth is measured on a copy of each session file, deleted afterwards.
#
# Scenarios, per terminal, N rounds each:
#   cold        a fresh panel opens on the terminal, until its first list paints
#   complete    the same open until the whole window is read and every text path checked
#   unchanged   the next 4 s poll, nothing new in the session
#   switchBack  back to the terminal after looking at <other terminal>
#   grown       a poll after the session grew by --append bytes (default 16384) of real records
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
rev="" rounds=5 append=16384 out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --rev) rev=$2; shift 2 ;;
    --rounds) rounds=$2; shift 2 ;;
    --append) append=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || { echo "usage: bench/run.sh [--rev R] [--rounds N] <terminal>:<other>..." >&2; exit 2; }

app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dest="$app/mods/mentions-bench"
work=$(mktemp -d)
# On any exit, swap in a view that closes its own overlay, so an interrupted run leaves no window behind.
cleanup() {
  if [ -d "$dest" ]; then
    printf '%s\n' 'import { View, div } from "gpui-kit";' 'import { checking, props, closeOverlay } from "herdr";' \
      'export default class Done extends View { init(_p, cx) { if (!checking()) cx.spawn(async () => closeOverlay(props().overlay)); } render() { return div(); } }' > "$dest/main.js"
    j=0; while [ $j -lt 10 ] && herdr-app status 2>/dev/null | grep -q '"mentions-bench"'; do j=$((j + 1)); sleep 0.5; done
  fi
  rm -rf "$work" "$dest"
}
trap cleanup EXIT INT TERM
[ -n "$out" ] || out="$work/result.json"

if [ -n "$rev" ]; then
  git -C "$repo" archive "$rev" mod/mentions | tar -x -C "$work"
  src="$work/mod/mentions"
else
  src="$repo/mod/mentions"
fi

rm -rf "$dest" && mkdir -p "$dest"
cp -R "$src"/. "$dest"/
mv "$dest/main.js" "$dest/impl.js"
# What the driver needs from the build. The legacy build has no reader; remoteHomes is its module cache.
cat >> "$dest/impl.js" <<'EOF'

export const __bench = {
  resolveSession, load, buildView,
  SessionReader: typeof SessionReader === "undefined" ? null : SessionReader,
  resetHomes: () => { try { remoteHomes.clear(); } catch { /* the reader keeps its own */ } },
};
EOF
# BENCH_PI_LABELS="terminal=file;terminal=file" makes a build read that Pi session file for that terminal, as if
# Pi had labelled it. Use it with the same value for both builds to compare them on one fixed session (a terminal
# may move on to a new session between runs), and to time the old build on a session whose label is missing,
# which it cannot find at all (the bug this branch fixes).
if [ -n "${BENCH_PI_LABELS:-}" ]; then
  node -e '
    const fs = require("fs"), [file, spec] = process.argv.slice(1);
    const map = Object.fromEntries(spec.split(";").filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
    const from = "const labeled = info.labels?.[\"pi.session.file\"]";
    const src = fs.readFileSync(file, "utf8");
    if (!src.includes(from)) { console.error("could not inject BENCH_PI_LABELS"); process.exit(1); }
    fs.writeFileSync(file, src.replace(from, `const labeled = (${JSON.stringify(map)})[info.address] || info.labels?.["pi.session.file"]`));
  ' "$dest/impl.js" "$BENCH_PI_LABELS"
fi
cp "$here/driver.js" "$dest/main.js"
printf '{ "place": "none", "title": "Mentions bench", "overlay": { "width": 260, "height": 60 } }\n' > "$dest/mod.json"

targets=""
for pair in "$@"; do
  t=${pair%%:*}; o=${pair#*:}
  [ "$t" != "$pair" ] || { echo "give each terminal with another to switch to: t1:t2" >&2; exit 2; }
  targets="$targets${targets:+,}{\"terminal\":\"$t\",\"other\":\"$o\"}"
done
rm -f "$out"
printf '{"rounds":%s,"append":%s,"out":"%s","targets":[%s]}\n' "$rounds" "$append" "$out" "$targets" > "$dest/bench.json"

herdr-app check "$dest" >/dev/null
herdr-app do mod.open --name mentions-bench >/dev/null
i=0
while [ ! -s "$out" ]; do
  i=$((i + 1)); [ $i -lt 900 ] || { echo "bench timed out" >&2; exit 1; }
  sleep 1
done
sleep 0.2
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
if (r.error) { console.error(r.error); process.exit(1); }
console.log(`build: ${r.impl}, rounds: ${r.rounds}, growth: ${r.append} bytes`);
for (const t of r.targets) {
  if (t.error) { console.log(`${t.terminal}: ERROR ${t.error.split("\n")[0]}`); continue; }
  const i = t.info;
  console.log(`${t.terminal}  ${i.agent} ${i.on ? "on " + i.on : "local"}  ${i.turns} turns, ${i.entries} mentions, ${i.rows} rows  (${i.how})`);
  if (i.firstPaint) console.log(`  first paint ${i.firstPaint.turns} turns, ${i.firstPaint.entries} mentions; then the rest of the window`);
  for (const k of ["cold", "complete", "unchanged", "switchBack", "grown"]) console.log(`  ${k.padEnd(11)} median ${String(t[k + "Median"]).padStart(6)} ms   [${t[k].join(", ")}]`);
}' "$out"
