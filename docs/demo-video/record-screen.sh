#!/usr/bin/env bash
# Records a REAL screen region: a fresh Terminal window (left) + a fresh-profile Chrome (right).
# Needs: Screen Recording + Automation (Terminal) permission, ffmpeg, demo WP seeded on :8089, Do Not Disturb on.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
OUT="$ROOT/docs/demo-video/wp2cf-demo.mp4"; PROF="$(mktemp -d)"; RAW="$PROF/raw.mkv"
rm -rf wp2cf-sites/127.0.0.1 /tmp/wp2cf-demo-done
# region in points: x=0 y=40 w=1512 h=850; Terminal and Chrome both FULL width, switched with activate
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$PROF/chrome" --remote-debugging-port=9333 \
  --no-first-run --no-default-browser-check --window-position=0,40 --window-size=1512,850 about:blank >/dev/null 2>&1 &
CHROME=$!; export CHROME_PID=$CHROME; sleep 3
osascript <<OSA
tell application "Terminal"
  activate
  do script "cd '$ROOT' && export CHROME_PID=$CHROME && clear && bash docs/demo-video/live-demo.sh"
  set bounds of front window to {0, 40, 1512, 890}
end tell
OSA
sleep 2
# screen index 4 = "Capture screen 0"; retina 2x -> crop in pixels
ffmpeg -y -loglevel error -f avfoundation -framerate 30 -capture_cursor 1 -i "4:none" \
  -vf "crop=3024:1700:0:80,scale=1920:1080" -c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p "$RAW" </dev/null &
FF=$!
while [ ! -f /tmp/wp2cf-demo-done ]; do sleep 1; done
sleep 1; kill -INT $FF; wait $FF 2>/dev/null || true
kill $CHROME 2>/dev/null || true
ffmpeg -y -loglevel error -i "$RAW" -c copy -movflags +faststart "$OUT" 2>/dev/null || ffmpeg -y -loglevel error -i "$RAW" -c:v libx264 -crf 24 -pix_fmt yuv420p -movflags +faststart "$OUT"
rm -rf "$PROF"; echo "wrote $OUT"
