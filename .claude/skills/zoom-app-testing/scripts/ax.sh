#!/bin/zsh
# ax.sh tree [TEXT] | find TEXT | click TEXT [--activate] [--nth N]   — the accessibility tree (orca backend).
# tree: the app's elements ("12 button Start"), only those containing TEXT (with ancestors) if given.
# find: matching lines only.  click: click the Nth match (default 1st, buttons/links/menu items first)
# by element, so no screenshot or coordinates are needed. An element Zoom does not expose (some
# popovers, gotchas.md) will not be found: fall back to act.sh for those.
# Exit codes (click uses the same reply rules as click.sh, one shared function: zt_orca_click):
#   0 done   1 bad use / no window / no such element   3 refused, nothing clicked (background input
#   unavailable: ax.sh never falls back to cliclick, use snap.sh + act.sh; or the window is gone or
#   stale: look again)   4 UNCLEAR, the click may have landed (timeout, no reply, any other orca error,
#   or the second --activate click failed after the first landed): never click again, look first
#   5 the cliclick backend has no tree: use snap.sh + act.sh. (5, not 4, so a caller can tell it
#   from an unclear click.)
source "$(dirname "$0")/_env.sh"
[ "$(zt_backend)" = orca ] || { echo "ax.sh needs the orca backend (cliclick fallback is active): use snap.sh + act.sh" >&2; exit 5; }
cmd=$1; shift
w=$(zt_orca_window) || { echo "no $ZT_APP window" >&2; exit 1; }; id=$(jq -r .id <<<"$w")
state() { local q=(); [ -n "$1" ] && q=(--query "$1"); orca computer get-app-state --app "$ZT_ORCA_APP" --window-id "$id" --no-screenshot --json $q 2>/dev/null | jq -r '.result.snapshot.treeText // empty'; }
case $cmd in
  tree) state "$1";;
  find) state "$1" | grep -iF -- "$1" | grep -E '^[[:space:]]*[0-9]+ ';;
  click)
    text=$1; shift; act=""; nth=1
    while [ -n "$1" ]; do case $1 in --activate) act=1; shift;; --nth) need_args "$1" $# 2; nth=$2; shift 2;; *) shift;; esac; done
    lines=$(state "$text" | grep -iF -- "$text" | grep -E '^[[:space:]]*[0-9]+ ')
    pick=$(print -r -- "$lines" | grep -iE '[0-9]+ (button|link|menu item|menu button|checkbox|radio button|tab|pop up button|switch|text field)' | sed -n "${nth}p")
    [ -n "$pick" ] || pick=$(print -r -- "$lines" | sed -n "${nth}p")
    [ -n "$pick" ] || { echo "no element containing '$text'" >&2; exit 1; }
    idx=$(print -r -- "$pick" | sed -E 's/^[[:space:]]*([0-9]+) .*/\1/')
    zt_orca_click "$id" --element-index "$idx"; rc=$?
    case $rc in
      0) ;;
      1) echo "REFUSED: orca cannot send background input to the window (background_unavailable). Nothing clicked. ax.sh never falls back to cliclick: use snap.sh + act.sh." >&2; exit 3;;
      3) rm -f "$BIN/lastwin.json"; echo "REFUSED: orca says the window is gone or stale. Nothing clicked. Take a new look (ax.sh tree or snap.sh) before clicking again." >&2; exit 3;;
      *) echo "UNCLEAR: orca gave no clear answer to the click on element $idx (timeout, no reply or an error that does not guarantee nothing was sent), so it may have landed. Not clicking again: look at a snapshot first." >&2; exit 4;;
    esac
    if [ -n "$act" ]; then
      sleep 0.4; zt_orca_click "$id" --element-index "$idx"; rc=$?
      [ $rc -eq 0 ] || { echo "UNCLEAR: the first click on element $idx landed, the second did not (orca rc $rc). Not clicking again: look at a snapshot first." >&2; exit 4; }
    fi
    echo "clicked: $pick";;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1;;
esac
