# Sourced by every helper. Resolves the repo, the active run folder and Node 22.
ROOT="$(git -C "$(dirname "${(%):-%x}")" rev-parse --show-toplevel 2>/dev/null)"
[ -z "$ROOT" ] && ROOT="$(cd "$(dirname "${(%):-%x}")/../../../.." && pwd)"
RUN="$(cat "$ROOT/test-runs/.current" 2>/dev/null)"
BIN="$ROOT/test-runs/.bin"
# Wrangler refuses Node < 22; a fresh shell after sleep/restart may default to 20.
# (N): a pattern that matches nothing is dropped. Without it zsh stops reading this file here.
for n in "$HOME"/.nvm/versions/node/v2[2-9]*/bin(N) /opt/homebrew/opt/node@2[2-9]/bin(N); do
  [ -x "$n/node" ] && { export PATH="$n:$PATH"; break; }
done
# True while the Mac's screen is locked. A locked screen still lets screencapture
# write a file (all black) and lets Zoom launch, but shows no window and takes no
# clicks; unlocking is the user's to do. Seen 2026-11-30: a run got as far as
# deploying and launching Zoom before a black screenshot gave it away.
screen_locked() { ioreg -n Root -d1 -a 2>/dev/null | grep -A1 CGSSessionScreenIsLocked | grep -q '<true/>'; }
need_run() { [ -n "$RUN" ] && [ -d "$RUN" ] || { echo "No active run — start one with new-run.sh <name>" >&2; exit 1; }; }

# ---- shared helpers (one interface, two backends; see backend.sh) -------------------------
# Name of the frontmost app. lsappinfo answers in ~0.1 s; osascript/System Events took 1-2.4 s.
frontmost_app() {
  local n; n=$(lsappinfo info -only name "$(lsappinfo front 2>/dev/null)" 2>/dev/null | sed -n 's/.*="\(.*\)"$/\1/p')
  [ -n "$n" ] || n=$(osascript -e 'tell application "System Events" to get name of first process whose frontmost is true' 2>/dev/null)
  print -r -- "$n"
}
# png_dims <file> -> "W H" in pixels, read from the PNG header (no sips).
png_dims() { local b; b=($(od -An -tu1 -j16 -N8 "$1")); print $(( b[1]*16777216 + b[2]*65536 + b[3]*256 + b[4] )) $(( b[5]*16777216 + b[6]*65536 + b[7]*256 + b[8] )); }
# Seconds since the user last touched the keyboard or mouse.
hid_idle() { ioreg -c IOHIDSystem 2>/dev/null | awk '/HIDIdleTime/{printf "%d", $NF/1000000000; exit}'; }
source "$(dirname "${(%):-%x}")/backend.sh"
# Option parsing: an option that needs N-1 values but got fewer must stop the script. A bare
# `shift 2` fails without shifting when one argument is left, and the loop then never ends.
# usage inside the parse loop:  --foo) need_args "$1" $# 2; foo=$2; shift 2;;
need_args() { [ "$2" -ge "$3" ] || { echo "option $1 needs a value" >&2; exit 1; }; }
# The user's pointer is about to move (cliclick click, scroll wheel). Same notice rule as
# claim-mac.sh on the cliclick backend: claim-mac.sh stamped this run, or the user said they are
# away (CLAIM_AWAY=1), or the Mac has been idle for 60 s or more. Otherwise return 1: no move.
zt_pointer_notice_ok() {
  [ -n "$CLAIM_AWAY" ] && return 0
  [ -f "$BIN/claimed-pointer" ] && return 0
  local idle; idle=$(hid_idle); [ "${idle:-0}" -ge 60 ]
}
# zt_pointer_guard <app> <what>: exit 3 unless <app> is frontmost and the notice rule holds.
zt_pointer_guard() {
  local app=$1 what=$2 front; front=$(frontmost_app)
  if [ "$front" != "$app" ]; then
    front=$(osascript -e 'tell application "System Events" to get name of first process whose frontmost is true')   # confirm before refusing
  fi
  if [ "$front" != "$app" ]; then
    echo "REFUSED: frontmost app is '$front', expected '$app'. The user may be using the Mac — ask before taking over, or run zoom-front.sh first." >&2
    exit 3
  fi
  if ! zt_pointer_notice_ok; then
    echo "REFUSED: $what would move the user's pointer without the 60 s notice. Run claim-mac.sh on the cliclick backend first (ZT_BACKEND=cliclick claim-mac.sh), or set CLAIM_AWAY=1 if the user said they are away." >&2
    exit 3
  fi
}
