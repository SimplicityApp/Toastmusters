#!/bin/zsh
# snap.sh <name> [x y w h]   (points; omit the region for the whole main display)
# Saves shots/<HHMMSS>-<name>.png (full res) + .view.png (≤1600 px, what you Read)
# + .json sidecar so to-pt.sh can turn a spot on the view image back into click points.
# Backends (backend.sh): orca = a screenshot of the Zoom window itself (ScreenCaptureKit, works even
# when another app covers Zoom; 1x scale, so the .png and .view.png are the same file);
# cliclick = screencapture of the display. A region (x y w h) always uses screencapture: it takes
# 0.4 s and is the way to get exact pixels. Orca failing falls back to screencapture.
source "$(dirname "$0")/_env.sh"; need_run
f="$RUN/shots/$(date +%H%M%S)-$1.png"; v="${f%.png}.view.png"; side="${f%.png}.json"
done_orca=""
if [ -z "$5" ] && [ "$(zt_backend)" = orca ]; then
  # one orca call when the window id is cached from the last snap/click (its geometry comes back in the
  # reply); list-windows only the first time or after the cached window is gone
  for try in cached fresh; do
    if [ $try = cached ]; then w=$(cat "$BIN/lastwin.json" 2>/dev/null); else w=$(zt_orca_window); fi
    [ -n "$w" ] || continue
    j=$(orca computer get-app-state --app "$ZT_ORCA_APP" --window-id "$(jq -r .id <<<"$w")" --max-elements 1 --screenshot-scale 1 --json 2>/dev/null) || continue
    p=$(jq -r '.result.screenshot.path // empty' <<<"$j"); [ -s "$p" ] || continue
    w=$(jq -c '.result.snapshot.window | {id,x,y,width,height,title}' <<<"$j"); print -r -- "$w" > "$BIN/lastwin.json"
    cp "$p" "$f"; cp "$p" "$v"
    jq -nc --argjson w "$w" --argjson s "$(jq -c .result.screenshot <<<"$j")" '{x:$w.x,y:$w.y,w:$w.width,h:$w.height,viewW:$s.width}' > "$side"
    done_orca=1; break
  done
  if [ -z "$done_orca" ]; then echo "orca snapshot failed: falling back to screencapture" >&2; fi
fi
if [ -z "$done_orca" ]; then
  if [ -n "$5" ]; then x=$2 y=$3 w=$4 h=$5; screencapture -x -R$x,$y,$w,$h "$f"; fi
  [ -n "$5" ] || screencapture -x -m "$f"
  [ -s "$f" ] || { echo "screencapture failed — Screen Recording permission?" >&2; exit 1; }
  d=($(png_dims "$f")); pw=$d[1]; ph=$d[2]
  if [ -z "$5" ]; then   # display size in points: asked of Finder once per display size, then cached
    c="$BIN/display.$pw.$ph"
    [ -s "$c" ] || { mkdir -p "$BIN"; osascript -e 'tell application "Finder" to get bounds of window of desktop' | tr -d ' ' > "$c"; }
    b=$(<"$c"); x=0 y=0 w=${${b#*,*,}%%,*} h=${b##*,}
  fi
  if [ $(( pw > ph ? pw : ph )) -gt 1600 ]; then sips -Z 1600 "$f" --out "$v" >/dev/null; vw=$(( pw >= ph ? 1600 : pw * 1600 / ph ))
  else cp "$f" "$v"; vw=$pw; fi
  printf '{"x":%s,"y":%s,"w":%s,"h":%s,"viewW":%s}\n' $x $y $w $h $vw > "$side"
fi
print -r -- "  - screenshot: [shots/${f:t}](shots/${f:t})" >> "$RUN/run.md"
echo "$v"
