#!/bin/sh
# Headless checks of the running dev page (python tools/serve.py 5182 must be up). Git Bash on Windows.
#
#   sh tools/test/headless.sh dump  <pre id> "<query>"        print the text of <pre id="..."> the page wrote
#                                                              (ids: selftest, trace, tap, probe)
#   sh tools/test/headless.sh shot  <out.png> "<query>" [w,h]  screenshot of the page (default 1280,800)
#   sh tools/test/headless.sh errors "<query>"                 console errors of the page
#   sh tools/test/headless.sh all   ["&extra"]                 one summary block per trace scenario (uses fmt.py)
#
# examples:
#   sh tools/test/headless.sh dump selftest "selftest"
#   sh tools/test/headless.sh dump trace "trace=climb&calm" | python tools/test/fmt.py
#   sh tools/test/headless.sh dump trace "trace=idle"
#   sh tools/test/headless.sh shot sheet.png "sheet=climb&calm&t0=0.3&t1=3.1&n=16&cols=4&tw=400&th=400" 1600,1600
#   PAGE=ik_bones.html sh tools/test/headless.sh dump selftest "selftest"     (the standalone build)
#
# The page is run with a virtual clock (it does not need to render in real time) and software GL.
here="$(cd "$(dirname "$0")" && pwd)"
CHROME="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
PORT="${PORT:-5182}"
PAGE="${PAGE:-}"
PROF="$(cygpath -w "${TEMP:-/tmp}/ik-bones-chrome-profile")"
run() { "$CHROME" --headless=new --disable-gpu-sandbox --use-angle=swiftshader --enable-unsafe-swiftshader --user-data-dir="$PROF" --virtual-time-budget=200000 "$@"; }
url() { echo "http://localhost:$PORT/$PAGE?$1"; }
case "$1" in
  dump) run --window-size=1280,800 --dump-dom "$(url "$3")" 2>/dev/null | python "$(cygpath -w "$here/pre.py")" "$2" ;;
  shot) run --window-size="${4:-1280,800}" --hide-scrollbars --screenshot="$(cygpath -w "$(pwd)/$2")" "$(url "$3")" 2>/dev/null ;;
  errors) run --window-size=1280,800 --enable-logging=stderr --v=0 --dump-dom "$(url "$2")" 2>&1 >/dev/null | grep "CONSOLE" | grep -v "GL Driver" ;;
  all) for s in climb yank fast wiggle down whip nudge; do sh "$0" dump trace "trace=$s&calm$2" | python "$(cygpath -w "$here/fmt.py")"; done ;;
  *) sed -n '2,16p' "$0" ;;
esac
