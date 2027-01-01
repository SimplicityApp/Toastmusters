#!/bin/zsh
# waitfor.sh req|window|text <what> [--timeout SECS] [--since LINES]
# Polls instead of sleeping. Exit 0 = seen, 1 = timed out.
#   req REGEX      a Worker request line in tail.jsonl matches (only lines after --since, if given)
#   window TITLE   the app has a window whose title contains TITLE
#   text TEXT      an accessibility-tree line of the app contains TEXT (orca backend; 4 = not available)
source "$(dirname "$0")/_env.sh"; need_run
kind=$1 what=$2; shift 2; tmo=15; since=0
while [ -n "$1" ]; do case $1 in --timeout) need_args "$1" $# 2; tmo=$2; shift 2;; --since) need_args "$1" $# 2; since=$2; shift 2;; *) shift;; esac; done
[ -n "$kind" ] && [ -n "$what" ] || { echo "usage: waitfor.sh req|window|text <what> [--timeout S] [--since LINES]"; exit 1; }
end=$(( $(date +%s) + tmo ))
case $kind in
  text)
    [ "$(zt_backend)" = orca ] || { echo "waitfor text needs the orca backend" >&2; exit 4; }
    orca computer wait --app "$ZT_ORCA_APP" --text "$what" --timeout $(( tmo * 1000 )) >/dev/null 2>&1; exit $?;;
  window)
    if [ "$(zt_backend)" = orca ]; then orca computer wait --app "$ZT_ORCA_APP" --window-title "$what" --timeout $(( tmo * 1000 )) >/dev/null 2>&1; exit $?; fi
    while [ "$(date +%s)" -lt $end ]; do
      osascript -e "tell application \"System Events\" to tell process \"$ZT_APP\" to get name of every window" 2>/dev/null | grep -qF -- "$what" && exit 0; sleep 0.3
    done; exit 1;;
  req)
    while [ "$(date +%s)" -lt $end ]; do
      tail -n +$(( since + 1 )) "$RUN/tail.jsonl" 2>/dev/null | grep -qE -- "$what" && exit 0; sleep 0.3
    done; exit 1;;
  *) echo "unknown kind $kind"; exit 1;;
esac
