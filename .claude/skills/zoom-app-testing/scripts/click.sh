#!/bin/zsh
# click.sh <X,Y> [--activate] [--app <process name>]     X,Y = screen points (from to-pt.sh)
# cliclick backend: clicks only if the expected app is frontmost (default zoom.us) — the user may
# be using the Mac, and a blind click lands in *their* window. Exit 3 = refused, nothing clicked.
# orca backend: the click goes to the app's window in the background (no raise, no pointer move),
# so there is nothing to guard; if orca refuses the click it falls back to the guarded cliclick path.
# --activate: click twice, 0.4 s apart, for the Zoom panel when a first click only highlights.
# Never use --activate on dropdowns/toggles — the second click closes them.
source "$(dirname "$0")/_env.sh"
p="$1"; shift; [ -z "$p" ] && { echo "usage: click.sh X,Y [--activate] [--app name]"; exit 1; }
act=""; app="zoom.us"
while [ -n "$1" ]; do case $1 in --activate) act=1; shift;; --app) app=$2; shift 2;; *) shift;; esac; done
if [ "$(zt_backend)" = orca ] && [ "$app" = "$ZT_APP" ]; then
  w=$(cat "$BIN/lastwin.json" 2>/dev/null); [ -n "$w" ] || w=$(zt_orca_window)
  if [ -n "$w" ]; then
    wx=$(( ${p%,*} - $(jq -r .x <<<"$w") )); wy=$(( ${p#*,} - $(jq -r .y <<<"$w") )); id=$(jq -r .id <<<"$w")
    oc() { orca computer click --app "$ZT_ORCA_APP" --window-id "$id" --x $wx --y $wy --no-screenshot --json 2>/dev/null | jq -e .ok >/dev/null; }
    if oc && { [ -z "$act" ] || { sleep 0.4; oc; }; }; then exit 0; fi
  fi
  echo "orca click failed: falling back to cliclick" >&2
fi
front=$(frontmost_app)
if [ "$front" != "$app" ]; then
  front=$(osascript -e 'tell application "System Events" to get name of first process whose frontmost is true')   # confirm before refusing
fi
if [ "$front" != "$app" ]; then
  echo "REFUSED: frontmost app is '$front', expected '$app'. The user may be using the Mac — ask before taking over, or run zoom-front.sh first." >&2
  exit 3
fi
if [ -n "$act" ]; then cliclick c:$p w:400 c:$p; else cliclick c:$p; fi
