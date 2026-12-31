#!/bin/zsh
# act.sh <view.png> <vx> <vy> <name> [options]   one click, one answer.
# Turns a spot on a .view.png into screen points (to-pt.sh), clicks (click.sh), waits for the result,
# re-snaps (snap.sh) and logs the action — and prints only the final .view.png. Read that, judge it,
# then log the verdict. The same on both backends.
#   --activate          double click for the Zoom panel (click.sh --activate)
#   --wait-req REGEX    wait until a Worker request matching REGEX shows in tail.jsonl (waitfor.sh req)
#   --wait-text TEXT    wait until the app shows TEXT in its accessibility tree (orca backend only)
#   --wait-window TITLE wait until a window with TITLE opens
#   --settle SECS       plain pause after the click when nothing above applies (default 0.7)
#   --timeout SECS      cap for the waits (default 15); a wait that times out is logged, not fatal
#   --region x y w h    snap only this region (points) instead of the Zoom window / display
#   --log TEXT          extra text for the action's log line
#   --reqs N            also copy the last N Worker requests into run.md (reqs.sh N --log)
# Exit 3 = click refused (the user is on the Mac, or no notice, or a point outside the window),
# 4 = the orca click may have landed (do not click again; look at a snapshot), 1 = bad use / click failed.
D="${0:A:h}"; source "$D/_env.sh"; need_run
[ $# -ge 4 ] || { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
view=$1 vx=$2 vy=$3 name=$4; shift 4
activate=(); waitkind=""; waitarg=""; settle=0.7; tmo=15; region=(); note=""; reqs=""
while [ -n "$1" ]; do case $1 in
  --activate) activate=(--activate); shift;;
  --wait-req) need_args "$1" $# 2; waitkind=req; waitarg=$2; shift 2;;
  --wait-text) need_args "$1" $# 2; waitkind=text; waitarg=$2; shift 2;;
  --wait-window) need_args "$1" $# 2; waitkind=window; waitarg=$2; shift 2;;
  --settle) need_args "$1" $# 2; settle=$2; shift 2;;
  --timeout) need_args "$1" $# 2; tmo=$2; shift 2;;
  --region) need_args "$1" $# 5; region=($2 $3 $4 $5); shift 5;;
  --log) need_args "$1" $# 2; note=$2; shift 2;;
  --reqs) need_args "$1" $# 2; reqs=$2; shift 2;;
  *) echo "unknown option $1" >&2; exit 1;; esac; done
P=$("$D/to-pt.sh" "$view" "$vx" "$vy") || exit 1
mark=$(wc -l < "$RUN/tail.jsonl" 2>/dev/null); mark=${mark:-0}
"$D/click.sh" "$P" $activate || { rc=$?; "$D/log.sh" "⏸ $name — click at $P refused or failed (exit $rc)"; exit $rc; }
result="ok"
if [ -n "$waitkind" ]; then
  "$D/waitfor.sh" $waitkind "$waitarg" --timeout "$tmo" --since "$mark" >/dev/null 2>&1 || result="wait for $waitkind '$waitarg' timed out after ${tmo}s"
else sleep "$settle"; fi
out=$("$D/snap.sh" "$name" $region); snaprc=$?
[ $snaprc -eq 0 ] || result="${result:+$result; }snapshot failed (exit $snaprc)"
# The click happened: log it whether or not the snapshot worked, so the run trail has no hole.
"$D/log.sh" "▶️ $name — clicked $P ($vx,$vy on ${view:t})${note:+ — $note}${result:+ [$result]}"
[ $snaprc -eq 0 ] || exit 1
[ -n "$reqs" ] && "$D/reqs.sh" "$reqs" --log >/dev/null
echo "$out"; [ "$result" = ok ] || echo "⚠️ $result" >&2
true
