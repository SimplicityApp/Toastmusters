#!/bin/zsh
# claim-mac.sh — the "I'm taking the Mac" step before the first click, without a fixed 60 s wait.
# orca backend: input goes to the window in the background, the user's keyboard and pointer stay
#   theirs, so there is nothing to wait for. Say in chat that a run has started and go.
# cliclick backend: the pointer is really moved. The user needs 60 s of notice that they are the
#   one being locked out; the Mac's own idle time says whether they are there. Idle >= 60 s means
#   they have been away longer than the notice, so go now; otherwise wait out the rest of the 60 s.
#   CLAIM_AWAY=1 (the user said they are away) skips the wait.
# The cliclick paths write test-runs/.bin/claimed-pointer (new-run.sh clears it). click.sh and scroll.sh
# refuse to move the pointer without it, an idle Mac (>= 60 s) or CLAIM_AWAY=1, also when click.sh
# falls back to cliclick from the orca backend (which never stamps).
source "$(dirname "$0")/_env.sh"
b=$(zt_backend)
if [ "$b" = orca ]; then echo "✅ backend orca: background input, no wait needed"; exit 0; fi
# Each exit below stamps the run: click.sh and scroll.sh (zt_pointer_notice_ok) then know the notice was given.
stamp() { mkdir -p "$BIN"; date +%s > "$BIN/claimed-pointer"; }
[ -n "$CLAIM_AWAY" ] && { stamp; echo "✅ backend cliclick: owner is away, no wait"; exit 0; }
idle=$(hid_idle); idle=${idle:-0}
if [ "$idle" -ge 60 ]; then echo "✅ backend cliclick: Mac idle ${idle}s (≥ 60), no wait"; stamp; exit 0; fi
w=$(( 60 - idle )); echo "⏳ backend cliclick: Mac idle ${idle}s, waiting ${w}s more (the user can still object)"
sleep "$w"; stamp; exit 0
