#!/bin/zsh
# start-run.sh <name> "<context>" [--kv <namespace-id>] [--tail <worker>]
# new-run.sh + backend detection + preflight + tail.sh + caffeinate, in the background, in one call.
# Zoom is not required yet (run zoom-up.sh after). Prints the run folder, the backend and the
# preflight lines that are not ✅. end-run.sh stops what this starts. Exit 1 = a preflight blocker.
D="${0:A:h}"; source "$D/_env.sh"
[ -n "$1" ] || { echo 'usage: start-run.sh <name> "<context>" [--kv ID] [--tail worker]'; exit 1; }
name=$1 ctx=$2; shift; [ $# -gt 0 ] && shift; kv=(); tw=()
while [ -n "$1" ]; do case $1 in --kv) need_args "$1" $# 2; kv=(--kv $2); shift 2;; --tail) need_args "$1" $# 2; tw=($2); shift 2;; *) shift;; esac; done
"$D/new-run.sh" "$name" "$ctx" >/dev/null; source "$D/_env.sh"; need_run
echo "run:     ${RUN#$ROOT/}"; echo "backend: $(zt_backend)  (ZT_BACKEND=orca|cliclick forces one)"
mkdir -p "$BIN"; : > "$BIN/pids"
"$D/preflight.sh" --no-zoom $kv > "$RUN/preflight.txt" 2>&1; pf=$?
grep -v '^✅' "$RUN/preflight.txt"; echo "preflight: $(grep -c '^✅' "$RUN/preflight.txt") ok, saved in preflight.txt"
nohup "$D/tail.sh" $tw >/dev/null 2>&1 & echo $! >> "$BIN/pids"
nohup caffeinate -d -t 14400 >/dev/null 2>&1 & echo $! >> "$BIN/pids"
"$D/probe.sh" || echo "(tail not live yet; run probe.sh again before a step that relies on requests)"
exit $pf
