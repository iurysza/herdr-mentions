#!/bin/sh
# Vendor herdr-inbox's shared file browser into mod/mentions/fb/ (plus its icons), from a committed inbox ref.
#   scripts/vendor-file-browser.sh [<inbox ref>]     default ref: HEAD of the inbox checkout
#   HERDR_INBOX=/path/to/herdr-inbox overrides where the inbox checkout is.
# Copies come from `git show <sha>:<path>`, never the working tree, so a dirty inbox can't leak in.
# Writes mod/mentions/fb/SOURCE with the inbox commit; scripts/check.sh fails when fb/ drifts from it.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/file-browser-files.sh"
inbox=$(find_inbox "$repo") || { echo "FAIL herdr-inbox checkout not found (set HERDR_INBOX)" >&2; exit 1; }
ref=${1:-HEAD}
sha=$(git -C "$inbox" rev-parse --verify "$ref^{commit}") || { echo "FAIL unknown inbox ref: $ref" >&2; exit 1; }

mod="$repo/mod/mentions"
mkdir -p "$mod/fb" "$mod/icons"
for f in $FB_FILES; do git -C "$inbox" show "$sha:shared/file-browser/$f" > "$mod/fb/$f"; done
for f in $FB_SHARED; do git -C "$inbox" show "$sha:shared/$f" > "$mod/fb/$f"; done
for f in $FB_KIT; do git -C "$inbox" show "$sha:shared/$f" > "$mod/$f"; done
for f in $(fb_icons "$inbox" "$sha"); do git -C "$inbox" show "$sha:shared/file-browser/icons/$f" > "$mod/icons/$f"; done
chmod +x "$mod/fb/plannotator-session.mjs"
printf '%s\n' "$sha" > "$mod/fb/SOURCE"
echo "vendored herdr-inbox $(git -C "$inbox" log -1 --format='%h %s' "$sha")"
