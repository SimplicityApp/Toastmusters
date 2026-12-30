# Sourced by every helper. Resolves the repo, the active run folder and Node 22.
ROOT="$(git -C "$(dirname "${(%):-%x}")" rev-parse --show-toplevel 2>/dev/null)"
[ -z "$ROOT" ] && ROOT="$(cd "$(dirname "${(%):-%x}")/../../../.." && pwd)"
RUN="$(cat "$ROOT/test-runs/.current" 2>/dev/null)"
BIN="$ROOT/test-runs/.bin"
# Wrangler refuses Node < 22; a fresh shell after sleep/restart may default to 20.
for n in "$HOME"/.nvm/versions/node/v2[2-9]*/bin /opt/homebrew/opt/node@2[2-9]/bin; do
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
