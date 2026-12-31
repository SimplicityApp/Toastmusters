#!/bin/zsh
# click.sh <X,Y> [--activate] [--app <process name>]     X,Y = screen points (from to-pt.sh)
# orca backend: the click goes to the app's window in the background (no raise, no pointer move),
#   so the frontmost-app guard does not apply. A point outside the window is refused (exit 3).
#   Only a reply that says the click was refused ({"ok":false}) or no window to click in lets it
#   fall back to cliclick. A timeout, no reply or a reply it cannot read means the click may have
#   landed: it exits 4 and never clicks again. After the first --activate click succeeded it never
#   falls back either: a failed second click exits 4.
# cliclick path (the cliclick backend, or the fallback above): moves the user's real pointer, so it
#   clicks only if the expected app is frontmost (default zoom.us) and the notice rule holds
#   (claim-mac.sh stamped the run, CLAIM_AWAY=1, or the Mac idle for 60 s). Exit 3 = refused,
#   nothing clicked.
# --activate: click twice, 0.4 s apart, for the Zoom panel when a first click only highlights.
# Never use --activate on dropdowns/toggles — the second click closes them.
# Exit: 0 clicked, 1 bad use, 3 refused (nothing clicked), 4 unclear (it may have clicked).
source "$(dirname "$0")/_env.sh"
p="$1"; shift; [ -z "$p" ] && { echo "usage: click.sh X,Y [--activate] [--app name]"; exit 1; }
[[ "$p" =~ '^-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?$' ]] || { echo "bad point '$p': expected X,Y" >&2; exit 1; }
act=""; app="zoom.us"
while [ -n "$1" ]; do case $1 in --activate) act=1; shift;; --app) need_args "$1" $# 2; app=$2; shift 2;; *) shift;; esac; done
# oc <wx> <wy> <window id>: 0 = clicked, 1 = orca answered that it did not click, 2 = unclear.
oc() {
  local out pid i max=$(( ${ZT_ORCA_TIMEOUT:-15} * 10 )); out=$(mktemp)
  orca computer click --app "$ZT_APP" --window-id "$3" --x $1 --y $2 --no-screenshot --json >"$out" 2>/dev/null &
  pid=$!; i=0
  while kill -0 $pid 2>/dev/null; do
    i=$((i+1)); [ $i -gt $max ] && { kill $pid 2>/dev/null; rm -f "$out"; return 2; }
    sleep 0.1
  done
  wait $pid 2>/dev/null
  if jq -e '.ok == true' "$out" >/dev/null 2>&1; then rm -f "$out"; return 0; fi
  if jq -e '.ok == false' "$out" >/dev/null 2>&1; then rm -f "$out"; return 1; fi
  rm -f "$out"; return 2
}
if [ "$(zt_backend)" = orca ] && [ "$app" = "$ZT_APP" ]; then
  w=$(cat "$BIN/lastwin.json" 2>/dev/null); [ -n "$w" ] || w=$(zt_orca_window)
  if [ -n "$w" ]; then
    wx=$(( ${p%,*} - $(jq -r .x <<<"$w") )); wy=$(( ${p#*,} - $(jq -r .y <<<"$w") )); id=$(jq -r .id <<<"$w")
    if (( wx < 0 || wy < 0 || wx >= $(jq -r .width <<<"$w") || wy >= $(jq -r .height <<<"$w") )); then
      echo "REFUSED: point $p is outside the $ZT_APP window (window point $wx,$wy). Nothing clicked." >&2
      exit 3
    fi
    oc $wx $wy $id; rc=$?
    if [ $rc -eq 0 ] && [ -n "$act" ]; then
      sleep 0.4; oc $wx $wy $id; rc=$?
      [ $rc -eq 0 ] || { echo "UNCLEAR: the first click landed, the second did not (orca rc $rc). Not falling back and not clicking again: look at a snapshot first." >&2; exit 4; }
    fi
    [ $rc -eq 0 ] && exit 0
    [ $rc -eq 2 ] && { echo "UNCLEAR: orca did not answer clearly (timeout, no reply or unreadable reply), so the click may have landed. Not falling back and not clicking again: look at a snapshot first." >&2; exit 4; }
    echo "orca refused the click: falling back to cliclick" >&2
  else
    echo "no $ZT_APP window for orca: falling back to cliclick" >&2
  fi
fi
zt_pointer_guard "$app" "a cliclick click"
if [ -n "$act" ]; then cliclick c:$p w:400 c:$p; else cliclick c:$p; fi
