#!/bin/zsh
# end-run.sh [--quit-zoom] — stop what start-run.sh started (tail.sh, caffeinate); --quit-zoom then
# runs zoom-down.sh. Write the run.md summary first.
D="${0:A:h}"; source "$D/_env.sh"
for p in $(cat "$BIN/pids" 2>/dev/null); do pkill -P $p 2>/dev/null; kill $p 2>/dev/null; done; : > "$BIN/pids" 2>/dev/null
echo "helpers stopped (a stopped capture is intentional)"
[ "$1" = "--quit-zoom" ] && exec "$D/zoom-down.sh"
true
