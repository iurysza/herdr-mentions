#!/bin/sh
# All Mentions checks: node check-*.cjs, the vendored file browser's own checks, herdr-app check, and the vendor drift check.
#   STRICT_VENDOR=1 also fails when herdr-inbox has file-browser changes newer than fb/SOURCE (otherwise a warning).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/scripts/file-browser-files.sh"
mod="$repo/mod/mentions"
fail=0

for f in "$mod"/check-*.cjs "$mod"/fb/check-*.cjs; do
  echo "== ${f#$repo/}"
  node "$f" >/dev/null || { echo "FAIL ${f#$repo/}"; fail=1; }
done

if command -v herdr-app >/dev/null 2>&1; then
  echo "== herdr-app check mod/mentions"
  herdr-app check "$mod" || fail=1
else
  echo "skip herdr-app check (herdr-app not on PATH)"
fi

echo "== vendored file browser"
sha=$(cat "$mod/fb/SOURCE" 2>/dev/null || true)
[ -n "$sha" ] || { echo "FAIL mod/mentions/fb/SOURCE missing: run scripts/vendor-file-browser.sh"; exit 1; }
if inbox=$(find_inbox "$repo"); then
  if ! git -C "$inbox" cat-file -e "$sha^{commit}" 2>/dev/null; then
    echo "FAIL fb/SOURCE $sha is not a commit in $inbox (fetch it)"; fail=1
  else
    drift=0
    same() { git -C "$inbox" show "$sha:$1" | cmp -s - "$2" || { echo "FAIL drift: ${2#$repo/} differs from herdr-inbox $sha:$1"; drift=1; }; }
    for f in $FB_FILES; do same "shared/file-browser/$f" "$mod/fb/$f"; done
    for f in $FB_SHARED; do same "shared/$f" "$mod/fb/$f"; done
    for f in $FB_KIT; do same "shared/$f" "$mod/$f"; done
    for f in $(fb_icons "$inbox" "$sha"); do same "shared/file-browser/icons/$f" "$mod/icons/$f"; done
    [ "$drift" = 0 ] && echo "ok  fb/ matches herdr-inbox $(git -C "$inbox" rev-parse --short "$sha")" || { echo "    edit herdr-inbox/shared/file-browser, commit, then scripts/vendor-file-browser.sh"; fail=1; }
    head=$(git -C "$inbox" rev-parse HEAD)
    if ! git -C "$inbox" diff --quiet "$sha" "$head" -- shared/file-browser shared/color.js shared/list.js shared/check-kit.js; then
      echo "WARN herdr-inbox HEAD $(git -C "$inbox" rev-parse --short HEAD) has file-browser changes not vendored yet: scripts/vendor-file-browser.sh"
      [ "${STRICT_VENDOR:-0}" = 1 ] && fail=1
    fi
  fi
else
  echo "skip drift check (herdr-inbox checkout not found; set HERDR_INBOX)"
fi

[ "$fail" = 0 ] && echo "all Mentions checks passed" || { echo "Mentions checks FAILED"; exit 1; }
