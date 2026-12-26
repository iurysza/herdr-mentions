# Sourced by vendor-file-browser.sh and check.sh: which herdr-inbox files Mentions vendors, and where the inbox is.
FB_FILES="fb-model.js fb-actions.js fb-view.js plannotator-session.mjs check-file-browser.cjs"
# The size scale and shared parts (fb-view.js and main.js both draw from them), with what they import.
FB_SHARED="color.js list.js tip.js tipped.js tokens.js parts.js button.js"
# Shared check helpers the vendored check-file-browser.cjs requires as ../check-kit.js (lands in mod/mentions/).
FB_KIT="check-kit.js"

find_inbox() {
  for c in "${HERDR_INBOX:-}" "$1/../inbox" "$HOME/dev/personal/tools/herdr/inbox"; do
    [ -n "$c" ] && git -C "$c" rev-parse --git-dir >/dev/null 2>&1 && [ -d "$c/shared/file-browser" ] && { (cd "$c" && pwd); return 0; }
  done
  return 1
}

fb_icons() { git -C "$1" ls-tree --name-only "$2" shared/file-browser/icons/ | sed 's#.*/##'; }
