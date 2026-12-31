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
# zt_orca_window -> JSON {id,x,y,width,height,title} of the target window (the meeting window, ZT_WINDOW,
# if open), also cached in test-runs/.bin/lastwin.json for click.sh. Returns 1 when the app has no window.
# A usable window is not minimized, not offscreen and has a real id (not missing, empty or "none").
_zt_usable='select(.isMinimized|not) | select(.isOffscreen|not) | select(((.id // "")|tostring) as $i | $i != "" and $i != "none") | {id,x,y,width,height,title}'
zt_orca_window() {
  local want="${ZT_WINDOW:-Zoom Meeting}" j
  j=$(orca computer list-windows --app "$ZT_ORCA_APP" --json 2>/dev/null | jq -c --arg t "$want" \
    '[.result.windows[]? | select(.isMinimized|not) | select(.isOffscreen|not)] | (map(select(.title==$t))[0] // .[0]) // empty | {id,x,y,width,height,title}')
  if [ -z "$j" ]; then
    # list-windows can answer an empty list for Zoom while get-app-state sees its window: ask that instead.
    # UNPROVEN until a real Zoom run: which window get-app-state answers without a selector, and whether
    # --window-index counts from 0 or 1. So: take its answer, and if it is not the wanted title look
    # through --window-index 0..5 (both bases) for it. No match: keep the first usable window and say
    # on stderr which one it is. stdout stays the JSON only.
    local n c first="" snap='.result.snapshot.window // empty'
    first=$(orca computer get-app-state --app "$ZT_ORCA_APP" --no-screenshot --max-elements 1 --json 2>/dev/null | jq -c "$snap | $_zt_usable")
    j=$first
    if [ -z "$j" ] || [ "$(jq -r .title <<<"$j")" != "$want" ]; then
      for n in 0 1 2 3 4 5; do
        c=$(orca computer get-app-state --app "$ZT_ORCA_APP" --window-index $n --no-screenshot --max-elements 1 --json 2>/dev/null | jq -c "$snap | $_zt_usable")
        [ -n "$c" ] || continue
        [ -n "$first" ] || first=$c
        [ "$(jq -r .title <<<"$c")" = "$want" ] && { j=$c; break; }
      done
      [ -n "$j" ] && [ "$(jq -r .title <<<"$j")" = "$want" ] || j=$first
    fi
    [ -n "$j" ] && [ "$(jq -r .title <<<"$j")" != "$want" ] && echo "zt_orca_window: no '$want' window found; using '$(jq -r .title <<<"$j")' (check the points are for the window you mean)" >&2
  fi
  [ -n "$j" ] || return 1
  mkdir -p "$BIN"; print -r -- "$j" > "$BIN/lastwin.json"; print -r -- "$j"
}
# zt_orca_click <window id> <orca click args: --x X --y Y | --element-index N>
# One click, and what orca's reply says about whether it landed:
#   0 clicked ({"ok":true}); 1 nothing was sent and the target is still valid (error.code
#   background_unavailable); 2 unclear: a timeout, no reply, an unreadable reply or any other error
#   code (action_timeout, accessibility_error, window_not_focused, ...), it may have clicked;
#   3 the window is gone or stale (window_not_found, window_stale): nothing sent, the target may be wrong.
# click.sh and ax.sh both use it, so their rules cannot drift. ZT_ORCA_TIMEOUT (default 15 s) caps the wait.
zt_orca_click() {
  local wid=$1; shift
  local out pid i max=$(( ${ZT_ORCA_TIMEOUT:-15} * 10 )); out=$(mktemp)
  orca computer click --app "$ZT_ORCA_APP" --window-id "$wid" "$@" --no-screenshot --json >"$out" 2>/dev/null &
  pid=$!; i=0
  while kill -0 $pid 2>/dev/null; do
    i=$((i+1)); [ $i -gt $max ] && { kill $pid 2>/dev/null; rm -f "$out"; return 2; }
    sleep 0.1
  done
  wait $pid 2>/dev/null
  if jq -e '.ok == true' "$out" >/dev/null 2>&1; then rm -f "$out"; return 0; fi
  local code; code=$(jq -r 'select(.ok == false) | .error.code // empty' "$out" 2>/dev/null); rm -f "$out"
  case $code in
    background_unavailable) return 1;;
    window_not_found|window_stale) return 3;;
    *) return 2;;
  esac
}
