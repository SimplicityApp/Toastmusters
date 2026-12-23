#!/bin/zsh
# b.sh <command> [args] — drive machine B: the Windows PC signed in to Zoom as account B
# (references/machine-b.md). Talks to machine-b/agent.py on the PC through an SSH tunnel.
#
#   config <user> <address>        save the PC's login (machine-b.local, gitignored) and test ssh
#   install                        copy the agent to the PC, register its sign-in task, start it
#   ping                           state of the PC as JSON (locked, foreground, Zoom, DevTools port)
#   awake [hours]                  screen on, no sleep for that long (default 4)
#   zoom-start | join [no [pwd]] | quit   Zoom on the PC (join defaults to meeting.local's PMI)
#   windows [exe] | front [title]  list visible windows / bring the Zoom meeting window forward
#   snap <name> [x y w h]          screenshot into $RUN/shots (…-B-<name>.view.png; to-pt.sh works)
#   click X,Y [--double] [--app Zoom.exe] | type "text" | key <name> [--mods ctrl,shift] [--count n]
#   scroll X,Y <lines>             wheel; negative = down
#   targets | js '<expression>' [--match <url text>]   Zoom's app webview over DevTools
#   bench-start '<regions>' <secs> [fps] | bench-result <out.jsonl> | bench-stop
#                                  sample the colour benchmark's regions (references/bench.md)
#   down                           close the tunnel
#
# Exit 0 = done; 3 = refused (PC locked, someone on it, or the wrong app in front: wait, as
# with click.sh); 4 = machine B unreachable (B's steps are ⏭ "machine B offline"); 1 = other.
source "$(dirname "$0")/_env.sh"
setopt pipefail   # `call … | jq` must keep call's exit code
[ -n "$B_RUN" ] && RUN="$B_RUN"
D="${0:A:h}"; CFG="$D/../machine-b.local"; TOK="$D/../machine-b.token.local"
[ -f "$CFG" ] && source "$CFG"
KEY="${B_KEY:-$HOME/.ssh/tt_machine_b}"
LP=${B_LOCAL_PORT:-18765}; LCDP=${B_LOCAL_CDP:-19222}
BASE="http://127.0.0.1:$LP"
CTL="${TMPDIR%/}/tt-machine-b.sock"
SSHO=(-i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new
      -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ControlPath="$CTL")
DEST="$B_USER@$B_ADDR"

need_cfg() { [ -n "$B_USER" ] && [ -n "$B_ADDR" ] || { echo "machine B is not set up: b.sh config <user> <address>" >&2; exit 1; }; }
urlenc() { jq -rn --arg v "$1" '$v|@uri'; }

# The agent and the DevTools ports listen on the PC's 127.0.0.1 only; one SSH connection
# carries them all (the DevTools forwards are added per call, see cdp_ports).
tunnel() {
  [ -n "$B_DIRECT" ] && return 0
  need_cfg
  ssh "${SSHO[@]}" -O check "$DEST" 2>/dev/null && return 0
  local err; err=$(ssh "${SSHO[@]}" -f -N -M -o ControlPersist=yes -o ExitOnForwardFailure=yes \
    -L "${LP}:127.0.0.1:8765" "$DEST" 2>&1) \
    || { echo "⏭ machine B unreachable ($B_ADDR): ${err##*$'\n'}" >&2; exit 4; }
}

# Zoom runs one WebView2 browser for its own pages and another for apps in a meeting, each on
# a port it picks at start. Forward them to $LCDP, $LCDP+1, … and print those ports, comma-joined.
cdp_ports() {
  local js ports p spec lp=$LCDP out=() FWD="${TMPDIR%/}/tt-machine-b.fwd"
  js=$(call GET /cdp) || exit $?
  ports=(${(f)"$(jq -r '.[].port' <<<"$js")"})
  [ ${#ports} -gt 0 ] || { echo "⏭ no DevTools port on machine B: Zoom has to be started by the agent (b.sh quit, then b.sh zoom-start or b.sh join)." >&2; exit 4; }
  [ -n "$B_DIRECT" ] && { print -r -- "${(j:,:)ports}"; return; }
  # The ports change with every Zoom start: drop the old forwards, add the current ones.
  [ -f "$FWD" ] && while read -r spec; do ssh "${SSHO[@]}" -O cancel -L "$spec" "$DEST" 2>/dev/null; done < "$FWD"
  : > "$FWD"
  for p in $ports; do
    spec="${lp}:127.0.0.1:${p}"
    ssh "${SSHO[@]}" -O forward -L "$spec" "$DEST" >/dev/null 2>&1 && { print -r -- "$spec" >> "$FWD"; out+=($lp); }
    lp=$((lp+1))
  done
  print -r -- "${(j:,:)out}"
}

# PowerShell on the PC, whatever its SSH shell is (cmd or PowerShell): -EncodedCommand has no quoting.
# UTF-8 out (the test PC's Windows is Chinese: its console code page garbles text), no progress
# records (they arrive as CLIXML on stderr).
rps() { need_cfg; local s="\$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $1"
  ssh "${SSHO[@]}" "$DEST" powershell -NoProfile -NonInteractive -EncodedCommand \
  "$(printf '%s' "$s" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n')"; }

token() {
  [ -n "$B_TOKEN" ] && { print -r -- "$B_TOKEN"; return; }
  [ -s "$TOK" ] && { cat "$TOK"; return; }
  local t; t=$(rps '[IO.File]::ReadAllText("$env:LOCALAPPDATA\tt-zoom-agent\token").Trim()' 2>/dev/null | tr -d '\r\n')
  [ -n "$t" ] || { echo "❌ no agent token on machine B: run b.sh install" >&2; exit 1; }
  (umask 077; print -r -- "$t" > "$TOK"); print -r -- "$t"
}

# call METHOD PATH [curl args…] → the JSON body on stdout; HTTP status → the exit codes above.
call() {
  local m=$1 p=$2 t out code attempt; shift 2
  tunnel; t=$(token) || exit 1
  for attempt in 1 2; do
    out=$(curl -sS -m 60 -X "$m" -H "X-Agent-Token: $t" "$@" -w $'\n%{http_code}' "$BASE$p" 2>&1) \
      || { echo "⏭ machine B's agent is not answering (${out%%$'\n'*}). Someone signed in at the PC? Then b.sh install." >&2; exit 4; }
    code=${out##*$'\n'}; out=${out%$'\n'*}
    [ "$code" = 401 ] && [ $attempt = 1 ] && [ -z "$B_TOKEN" ] && { rm -f "$TOK"; t=$(token) || exit 1; continue; }
    break
  done
  case $code in
    200) print -r -- "$out" ;;
    409|423) echo "REFUSED on machine B: $(jq -r .error <<<"$out" 2>/dev/null || print -r -- "$out")" >&2; exit 3 ;;
    *) echo "❌ machine B $m $p → $code: $out" >&2; exit 1 ;;
  esac
}

opt_app() { app=Zoom.exe; dbl=0; mods=""; count=1; match=""
  while [ -n "$1" ]; do case $1 in
    --app) app=$2; shift 2;; --double) dbl=1; shift;; --mods) mods=$2; shift 2;;
    --count) count=$2; shift 2;; --match) match=$2; shift 2;; *) shift;; esac; done; }

cmd=$1; [ -n "$1" ] && shift
case $cmd in
  config)
    [ -n "$2" ] || { echo "usage: b.sh config <windows user (whoami)> <address>"; exit 1; }
    B_USER=${1##*\\}; B_ADDR=$2; DEST="$B_USER@$B_ADDR"
    printf 'B_USER=%q\nB_ADDR=%q\n' "$B_USER" "$B_ADDR" > "$CFG"; rm -f "$TOK"
    echo "wrote ${CFG:A}"
    out=$(ssh "${SSHO[@]}" "$DEST" whoami 2>&1) && echo "✅ ssh works: $out" || { echo "❌ ssh $DEST: $out"; exit 4; } ;;
  install)
    need_cfg
    # ${DEST}: in braces. zsh reads "$DEST:t…" as the :t (tail) modifier, and scp then
    # copies to a local file named after the host (seen 2026-12-03).
    scp -q "${SSHO[@]}" "$D/../machine-b/agent.py" "${DEST}:tt-zoom-agent.py" \
      && scp -q "${SSHO[@]}" "$D/../machine-b/install-agent.ps1" "${DEST}:tt-zoom-agent-install.ps1" \
      || { echo "❌ copying the agent to machine B failed"; exit 4; }
    ssh "${SSHO[@]}" "$DEST" powershell -NoProfile -ExecutionPolicy Bypass -File tt-zoom-agent-install.ps1; rc=$?
    [ $rc = 0 ] || exit $rc
    rm -f "$TOK"; sleep 1; "$0" ping ;;
  ping) call GET /ping | jq . ;;
  awake) call POST "/awake?hours=${1:-4}" | jq -c . ;;
  zoom-start) call POST /zoom/start | jq -c . ;;
  join)
    LOCAL="$D/../meeting.local"; [ -f "$LOCAL" ] && source "$LOCAL"
    no=${1:-$ZOOM_TEST_PMI}; pwd=${2:-$ZOOM_TEST_PWD}
    [ -n "$no" ] || { echo "❌ no meeting number: b.sh join <number> [pwd], or ZOOM_TEST_PMI in meeting.local"; exit 1; }
    call POST "/zoom/join?confno=$no${pwd:+&pwd=$(urlenc "$pwd")}" | jq -c . ;;
  quit) call POST /zoom/quit | jq -c . ;;
  windows) call GET "/windows${1:+?exe=$(urlenc "$1")}" \
    | jq -r '.[] | "\(.exe)\t\(.title)\t@ \(.x),\(.y) \(.w)x\(.h)\(if .minimized then " (minimized)" else "" end)"' ;;
  front) call POST "/front?exe=Zoom.exe${1:+&title=$(urlenc "$1")}" | jq -c . ;;
  snap)
    need_run; [ -n "$1" ] || { echo "usage: b.sh snap <name> [x y w h]"; exit 1; }
    st=$(call GET /ping) || exit $?
    [ "$(jq -r .locked <<<"$st")" = true ] && { echo "REFUSED on machine B: the PC is locked (a black screenshot proves nothing)" >&2; exit 3; }
    t=$(token); mkdir -p "$RUN/shots"; f="$RUN/shots/$(date +%H%M%S)-B-$1.png"; hdr=$(mktemp)
    q=""; [ -n "$5" ] && q="?x=$2&y=$3&w=$4&h=$5"
    code=$(curl -sS -m 60 -H "X-Agent-Token: $t" -D "$hdr" -o "$f" -w '%{http_code}' "$BASE/snap$q") \
      || { echo "⏭ machine B's agent is not answering" >&2; exit 4; }
    [ "$code" = 200 ] || { echo "❌ snap → $code: $(cat "$f")" >&2; rm -f "$f" "$hdr"; exit 1; }
    reg=$(awk -F': ' 'tolower($1)=="x-region"{print $2}' "$hdr" | tr -d '\r'); rm -f "$hdr"
    IFS=, read -r x y w h <<<"$reg"
    v="${f%.png}.view.png"; sips -Z 1600 "$f" --out "$v" >/dev/null
    vw=$(sips -g pixelWidth "$v" | awk '/pixelWidth/{print $2}')
    printf '{"x":%s,"y":%s,"w":%s,"h":%s,"viewW":%s}\n' $x $y $w $h $vw > "${f%.png}.json"
    print -r -- "  - screenshot (machine B): [shots/${f:t}](shots/${f:t})" >> "$RUN/run.md"
    echo "$v" ;;
  click)
    [ -n "$1" ] || { echo "usage: b.sh click X,Y [--double] [--app Zoom.exe]"; exit 1; }
    p=$1; shift; opt_app "$@"
    call POST "/click?x=${p%,*}&y=${p#*,}&double=$dbl&app=$(urlenc "$app")" >/dev/null && echo "clicked $p on machine B" ;;
  type)
    [ -n "$1" ] || { echo "usage: b.sh type \"text\" [--app Zoom.exe]"; exit 1; }
    text=$1; shift; opt_app "$@"
    print -rn -- "$text" | call POST "/type?app=$(urlenc "$app")" -H 'Content-Type: text/plain; charset=utf-8' \
      --data-binary @- >/dev/null && echo "typed ${#text} characters on machine B" ;;
  key)
    [ -n "$1" ] || { echo "usage: b.sh key <enter|tab|esc|backspace|delete|up|…|a> [--mods ctrl,shift] [--count n]"; exit 1; }
    name=$1; shift; opt_app "$@"
    call POST "/key?name=$(urlenc "$name")&mods=$(urlenc "$mods")&count=$count&app=$(urlenc "$app")" >/dev/null \
      && echo "pressed ${mods:+$mods+}$name ×$count on machine B" ;;
  scroll)
    [ -n "$2" ] || { echo "usage: b.sh scroll X,Y <lines, negative = down>"; exit 1; }
    p=$1 n=$2; shift 2; opt_app "$@"
    call POST "/scroll?x=${p%,*}&y=${p#*,}&lines=$n&app=$(urlenc "$app")" >/dev/null && echo "scrolled $n at $p on machine B" ;;
  targets) cp=$(cdp_ports) || exit $?; node "$D/b-cdp.mjs" "$cp" targets ;;
  js)
    [ -n "$1" ] || { echo "usage: b.sh js '<expression>' [--match <url text>]"; exit 1; }
    expr=$1; shift; opt_app "$@"
    margs=(); [ -n "$match" ] && margs=(--match "$match")
    cp=$(cdp_ports) || exit $?; node "$D/b-cdp.mjs" "$cp" eval "$expr" "${margs[@]}" ;;
  bench-start)
    # b.sh bench-start '{"swatch":[x,y,w,h],"video":[…],"label":[…],"readout":[…]}' <secs> [fps]
    # Regions in B's screen pixels (as b.sh snap gives them). Returns at once; the
    # agent samples in the background (references/bench.md).
    [ -n "$2" ] || { echo "usage: b.sh bench-start '<regions json>' <secs> [fps]"; exit 1; }
    body=$(jq -cn --argjson r "$1" --argjson s "$2" --argjson f "${3:-30}" '{regions:$r, secs:$s, fps:$f}') || exit 1
    call POST /bench/start -H 'Content-Type: application/json' --data-binary "$body" | jq -c . ;;
  bench-stop) call POST /bench/stop | jq -c . ;;
  bench-result)
    # b.sh bench-result <out.jsonl>: writes the frames as the Mac capture does, or
    # says it is still running (exit 5).
    [ -n "$1" ] || { echo "usage: b.sh bench-result <out.jsonl>"; exit 1; }
    res=$(call GET /bench/result) || exit $?
    st=$(jq -r .state <<<"$res")
    case $st in
      running) echo "still sampling: $(jq -r .frames <<<"$res") frames so far"; exit 5 ;;
      done)
        { jq -c '{meta: {source: "machine-b", startedAt: ((.started * 1000) | floor)}}' <<<"$res"
          jq -c '.frames[]' <<<"$res"; } > "$1"
        echo "wrote $(jq '.frames | length' <<<"$res") frames to $1" ;;
      *) echo "❌ bench sample: $st $(jq -r '.error // ""' <<<"$res")" >&2; exit 1 ;;
    esac ;;
  down) [ -n "$B_DIRECT" ] || { need_cfg; ssh "${SSHO[@]}" -O exit "$DEST" 2>&1; } ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; [ -z "$cmd" ] || exit 1 ;;
esac
