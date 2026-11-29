#!/usr/bin/env bash
# One-shot pipeline: survey → export → scaffold → build → verify → local server → visual compare.
# Usage: run.sh <wordpress-url> [workspace] [export options, e.g. --max-pages N --concurrency 4]
# Default workspace: ${WP2CF_WORKSPACE:-$PWD/wp2cf-sites}/<domain>
set -euo pipefail
URL="${1:?usage: run.sh <wordpress-url> [workspace] [--max-pages N]}"; shift
B="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL="$(dirname "$B")"
HOST=$(node -e "const u=process.argv[1];console.log(new URL(u.startsWith('http')?u:'https://'+u).hostname.replace(/^www\./,''))" "$URL")
WS="${WP2CF_WORKSPACE:-$PWD/wp2cf-sites}/$HOST"
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then WS="$1"; shift; fi
mkdir -p "$WS"; WS="$(cd "$WS" && pwd)"
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"  # avoids hangs on hosts with broken IPv6

npm_i() { for i in 1 2 3; do npm install --no-audit --no-fund --loglevel=error "$@" && return 0; echo "[wp2cf] npm install retry $i"; sleep 5; done; return 1; }
# skill dependencies (cheerio) — installed once next to the scripts
[ -d "$SKILL/node_modules/cheerio" ] || (cd "$SKILL" && npm_i)

node "$B/survey.mjs" "$URL" --out "$WS" > /dev/null
node "$B/export.mjs" --out "$WS" "$@"
node "$B/scaffold.mjs" --out "$WS"
cd "$WS"
[ -x node_modules/.bin/astro ] || npm_i
npx astro build > migration/build.log 2>&1 || { tail -30 migration/build.log; exit 1; }
node "$B/verify.mjs" --out . > /dev/null || echo "[wp2cf] verify reported problems (migration/verify.json)"

# visual compare needs Playwright + Chromium; install into the skill folder on first use
if ! (cd "$SKILL" && node -e "require('playwright')" 2>/dev/null) && ! node -e "require(require('child_process').execSync('npm root -g').toString().trim()+'/playwright')" 2>/dev/null; then
  if [ "${WP2CF_NO_COMPARE:-}" = 1 ]; then echo "[wp2cf] skipping visual compare"; else
    (cd "$SKILL" && npm_i --no-save playwright && npx playwright install chromium) || echo "[wp2cf] Playwright unavailable — visual compare skipped"
  fi
fi
if [ "${WP2CF_NO_COMPARE:-}" != 1 ]; then
  PORT=$(( 8800 + RANDOM % 100 ))
  npx wrangler dev --port $PORT --ip 127.0.0.1 > migration/wrangler-dev.log 2>&1 & DEV=$!
  trap 'kill $DEV 2>/dev/null || true' EXIT
  for i in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 1; done
  node "$B/compare.mjs" --out . --target "http://127.0.0.1:$PORT" --n 12 > /dev/null || echo "[wp2cf] compare failed (see output above)"
fi

node -e "
const r=(f)=>{try{return require('$WS/migration/'+f)}catch{return {}}};
const s=r('survey.json'),e=r('export.json'),v=r('verify.json'),c=r('compare/report.json');
const d=Array.isArray(c)?c.filter(x=>x.diffPct!=null):[];
console.log(JSON.stringify({workspace:'$WS',origin:s.origin,risks:s.risks,export:e,coverage:v.coverage,missingOld:(v.missingOld||[]).length,brokenInternal:v.brokenInternal,assetsLeftOnOrigin:(v.assetsLeftOnOrigin||[]).length,pagesWithForms:v.pagesWithForms,visual:d.length?{avgDiffPct:+(d.reduce((a,x)=>a+x.diffPct,0)/d.length).toFixed(2),worst:d.slice(0,5).map(x=>x.viewport+' '+x.path+' '+x.diffPct+'%')}:'skipped'},null,2))"
