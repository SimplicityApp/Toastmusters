#!/bin/zsh
# ax.sh tree [TEXT] | find TEXT | click TEXT [--activate] [--nth N]   — the accessibility tree (orca backend).
# tree: the app's elements ("12 button Start"), only those containing TEXT (with ancestors) if given.
# find: matching lines only.  click: click the Nth match (default 1st, buttons/links/menu items first)
# by element, so no screenshot or coordinates are needed. Exit 4 = the cliclick backend has no tree:
# use snap.sh + act.sh. An element Zoom does not expose (some popovers, gotchas.md) will not be found:
# fall back to act.sh for those.
source "$(dirname "$0")/_env.sh"
[ "$(zt_backend)" = orca ] || { echo "ax.sh needs the orca backend (cliclick fallback is active): use snap.sh + act.sh" >&2; exit 4; }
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
    orca computer click --app "$ZT_ORCA_APP" --window-id "$id" --element-index "$idx" --no-screenshot --json 2>/dev/null | jq -e .ok >/dev/null || { echo "click on element $idx failed" >&2; exit 1; }
    [ -n "$act" ] && { sleep 0.4; orca computer click --app "$ZT_ORCA_APP" --window-id "$id" --element-index "$idx" --no-screenshot --json >/dev/null 2>&1; }
    echo "clicked: $pick";;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1;;
esac
