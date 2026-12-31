#!/bin/zsh
# log.sh "<markdown text>" — timestamped line appended to run.md right now.
# Several lines in one call (one tool call per step group, not per line): pipe them in, one per line:
#   printf '%s\n' "✅ Step 3 …" "✅ Step 4 …" | log.sh
source "$(dirname "$0")/_env.sh"; need_run
t="$(date '+%H:%M:%S')"
if [ $# -eq 0 ] && [ ! -t 0 ]; then while IFS= read -r l; do [ -n "$l" ] && print -r -- "- \`$t\` $l" >> "$RUN/run.md"; done
else print -r -- "- \`$t\` $*" >> "$RUN/run.md"; fi
