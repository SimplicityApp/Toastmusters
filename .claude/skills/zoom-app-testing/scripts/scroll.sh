#!/bin/zsh
# scroll.sh <X,Y> <lines> [--app <process name>]   (negative = down). The Zoom webview ignores Page
# Down and cliclick cannot scroll, so this posts a real pointer move and wheel event (compiled once,
# cached). That moves the user's pointer on either backend, so it has click.sh's guards: the app
# (default zoom.us) must be frontmost and the notice rule must hold (claim-mac.sh stamp, CLAIM_AWAY=1
# or the Mac idle for 60 s), and a point outside the app's window is refused. Exit 3 = refused,
# nothing moved.
source "$(dirname "$0")/_env.sh"; mkdir -p "$BIN"
[ -n "$2" ] || { echo "usage: scroll.sh X,Y LINES [--app name]"; exit 1; }
p=$1; n=$2; shift 2; app="zoom.us"
while [ -n "$1" ]; do case $1 in --app) need_args "$1" $# 2; app=$2; shift 2;; *) shift;; esac; done
[[ "$p" =~ '^-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?$' ]] || { echo "bad point '$p': expected X,Y" >&2; exit 1; }
[[ "$n" =~ '^-?[0-9]+$' ]] || { echo "bad line count '$n'" >&2; exit 1; }
zt_pointer_guard "$app" "a scroll"
w=$(zt_orca_window 2>/dev/null) || w=$(cat "$BIN/lastwin.json" 2>/dev/null)
if [ -n "$w" ] && [ "$app" = "$ZT_APP" ]; then
  wx=$(( ${p%,*} - $(jq -r .x <<<"$w") )); wy=$(( ${p#*,} - $(jq -r .y <<<"$w") ))
  if (( wx < 0 || wy < 0 || wx >= $(jq -r .width <<<"$w") || wy >= $(jq -r .height <<<"$w") )); then
    echo "REFUSED: point $p is outside the $ZT_APP window. Nothing scrolled." >&2; exit 3
  fi
fi
S="$BIN/scroll"
if [ ! -x "$S" ]; then
cat > "$BIN/scroll.swift" <<'SW'
import CoreGraphics
import Foundation
let a = CommandLine.arguments
let x = Double(a[1])!, y = Double(a[2])!, n = Int32(a[3])!
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(50000)
let e = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: n, wheel2: 0, wheel3: 0)
e?.location = CGPoint(x: x, y: y)
e?.post(tap: .cghidEventTap)
SW
swiftc -O -o "$S" "$BIN/scroll.swift" || exit 1
fi
"$S" ${p%,*} ${p#*,} $n
