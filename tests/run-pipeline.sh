#!/usr/bin/env bash
# run.sh end to end against the mock WordPress: the final JSON summary must carry the export, coverage and visual
# results. Runs in CI on Windows (Git Bash) too, where native Node cannot read POSIX paths (#51).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
node "$ROOT/tests/mock-wp.mjs" > "$TMP/origin" & MOCK=$!
trap 'kill $MOCK 2>/dev/null || true' EXIT
for i in $(seq 1 30); do [ -s "$TMP/origin" ] && break; sleep 1; done
export WP2CF_NO_DEPLOY=1 WP2CF_NO_COMPARE= WP2CF_CONFIG=/dev/null WP2CF_FORMS_TO=ci@example.com
bash "$ROOT/skills/wp2cf/scripts/run.sh" "$(cat "$TMP/origin")" "$TMP/ws" | tee "$TMP/out.log"
# the summary is the last thing printed: from the last line that is just "{"
cd "$TMP" && node -e '
const t=require("fs").readFileSync("out.log","utf8").replace(/\r/g,"");
const s=JSON.parse(t.slice(t.lastIndexOf("\n{\n")+1));
const bad=[];
if (s.mode!=="sample (3 pages)") bad.push("mode");
if (!s.export || !Object.keys(s.export).length) bad.push("export");
if (typeof s.coverage!=="number") bad.push("coverage");
if (!s.visual || s.visual==="skipped") bad.push("visual");
if (bad.length) { console.error("summary is missing:", bad.join(", ")); process.exit(1); }
console.log("run.sh summary OK: coverage "+s.coverage+", visual "+s.visual.avgDiffPct+"%");
'
