# Sourced by _env.sh. Picks how the helpers drive the Mac, behind one interface:
#   orca     `orca computer` (accessibility tree, background input: no window raised, the user's
#            keyboard and pointer stay theirs). The default when Orca's computer-use answers.
#   cliclick cliclick + screencapture, guarded by "Zoom is frontmost". The fallback everywhere else.
# ZT_BACKEND=orca|cliclick forces one; unset or "auto" detects once per run and caches the answer
# in test-runs/.bin/backend (new-run.sh clears it). ZT_APP is the app the helpers drive (zoom.us).
ZT_APP="${ZT_APP:-zoom.us}"
ZT_ORCA_APP="${ZT_ORCA_APP:-us.zoom.xos}"   # orca names the app "Zoom", not "zoom.us"; the bundle id resolves
zt_detect_backend() {
  command -v orca >/dev/null 2>&1 || { print cliclick; return; }
  local caps; caps=$(orca computer capabilities 2>/dev/null) || { print cliclick; return; }
  [[ "$caps" == *click* && "$caps" == *background=true* ]] && command -v jq >/dev/null && print orca || print cliclick
}
zt_backend() {
  case "${ZT_BACKEND:-auto}" in orca|cliclick) print -r -- "$ZT_BACKEND"; return;; esac
  local c="$BIN/backend"
  [ -s "$c" ] && { cat "$c"; return; }
  local b; b=$(zt_detect_backend); mkdir -p "$BIN"; print -r -- "$b" > "$c"; print -r -- "$b"
}
# zt_orca_window -> JSON {id,x,y,width,height} of the target window (the meeting window if open),
# also cached in test-runs/.bin/lastwin.json for click.sh. Returns 1 when the app has no window.
zt_orca_window() {
  local j; j=$(orca computer list-windows --app "$ZT_ORCA_APP" --json 2>/dev/null | jq -c --arg t "${ZT_WINDOW:-Zoom Meeting}" \
    '[.result.windows[]? | select(.isMinimized|not) | select(.isOffscreen|not)] | (map(select(.title==$t))[0] // .[0]) // empty | {id,x,y,width,height,title}')
  # list-windows can answer an empty list for Zoom while get-app-state sees its window: ask that instead
  [ -n "$j" ] || j=$(orca computer get-app-state --app "$ZT_ORCA_APP" --no-screenshot --max-elements 1 --json 2>/dev/null | jq -c '.result.snapshot.window // empty | select(.isMinimized|not) | {id,x,y,width,height,title}')
  [ -n "$j" ] || return 1
  mkdir -p "$BIN"; print -r -- "$j" > "$BIN/lastwin.json"; print -r -- "$j"
}
