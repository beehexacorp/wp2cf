#!/usr/bin/env bash
# Runs inside the recorded Terminal window. Types each command visibly, then runs it for real.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
SITE="$ROOT/wp2cf-sites/127.0.0.1"
nav() { node docs/demo-video/chrome-nav.mjs "$@" >/dev/null 2>&1; }
front_chrome() { osascript -l JavaScript -e "ObjC.import('AppKit'); \$.NSRunningApplication.runningApplicationWithProcessIdentifier($CHROME_PID).activateWithOptions(2)" >/dev/null 2>&1; }
front_term() { osascript -e 'tell application "Terminal" to activate' >/dev/null 2>&1; }
typeit() { printf '\033[1;32m$\033[0m '; local s="$1" i; for ((i=0;i<${#s};i++)); do printf '%s' "${s:$i:1}"; sleep 0.04; done; echo; }
say() { printf '\n\033[1;36m# %s\033[0m\n' "$1"; sleep 2.5; }
run() { typeit "$1"; sleep 0.6; eval "$1"; sleep 2; }
trap 'kill $(jobs -p) 2>/dev/null' EXIT
clear; PS1=''; printf '\033]0;wp2cf demo\007'
say "BEFORE: a normal WordPress site. Goal: static on Cloudflare, same URLs."
nav http://127.0.0.1:8089/ 0; front_chrome; sleep 3; nav http://127.0.0.1:8089/ 600; sleep 3; front_term
say "Give wp2cf the public URL. No admin login, no database dump."
run "WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089"
say "Check: does every old URL still work?"
run "jq '{oldUrls, oldUrlsServed, coverage, brokenInternal, missingOld}' wp2cf-sites/127.0.0.1/migration/verify.json"
(cd "$SITE/dist" && python3 -m http.server 4399 --bind 127.0.0.1 >/dev/null 2>&1 &)
(cd "$SITE/migration/compare" && python3 -m http.server 4400 --bind 127.0.0.1 >/dev/null 2>&1 &)
sleep 1
say "AFTER: the static copy. Same look, same URLs."
nav http://127.0.0.1:4399/ 0; front_chrome; sleep 3; nav http://127.0.0.1:4399/ 600; sleep 3
nav http://127.0.0.1:4400/home-desktop.png; sleep 7
front_term
say "Limits: forms, search and comments need replacements. github.com/beehexacorp/wp2cf"
sleep 4
touch /tmp/wp2cf-demo-done
