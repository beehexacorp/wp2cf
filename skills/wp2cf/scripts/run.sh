#!/usr/bin/env bash
# One-shot pipeline: survey → export → scaffold → build → verify → local server → visual compare.
# Usage: run.sh <wordpress-url> [workspace] [--full] [export options, e.g. --max-pages N --concurrency 4]
#   default : SAMPLE — only 3 pages (homepage, one content page, one listing page), then a preview deploy
#   --full  : the whole site (every URL)
# Default workspace: ${WP2CF_WORKSPACE:-$PWD/wp2cf-sites}/<domain>
# Optional config file ~/.config/wp2cf/env (sourced): CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID,
#   WP2CF_PREVIEW_ZONE (preview at <site-slug>.<zone>), WP2CF_WORKSPACE, WP2CF_NO_DEPLOY=1, WP2CF_NO_COMPARE=1
set -euo pipefail
[ -f "${WP2CF_CONFIG:-$HOME/.config/wp2cf/env}" ] && set -a && . "${WP2CF_CONFIG:-$HOME/.config/wp2cf/env}" && set +a
URL="${1:?usage: run.sh <wordpress-url> [workspace] [--max-pages N]}"; shift
B="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL="$(dirname "$B")"
# fail fast: the pinned Astro needs the Node version in template/package.json "engines"
node -e '
const need=require(process.argv[1]).engines.node.replace(/^[^\d]*/,"").split(".").map(Number);
const have=process.versions.node.split(".").map(Number);
for(let i=0;i<3;i++){if(have[i]>need[i])process.exit(0);if(have[i]<need[i]){console.error("[wp2cf] Node "+process.versions.node+" is too old; need >="+need.join(".")+" (Astro requirement). Upgrade Node and re-run.");process.exit(1)}}
' "$SKILL/template/package.json"
HOST=$(node -e "const u=process.argv[1];console.log(new URL(u.startsWith('http')?u:'https://'+u).hostname.replace(/^www\./,''))" "$URL")
WS="${WP2CF_WORKSPACE:-$PWD/wp2cf-sites}/$HOST"
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then WS="$1"; shift; fi
MODE=--sample; EXPORT_ARGS=()
for x in "$@"; do if [ "$x" = --full ]; then MODE=""; else EXPORT_ARGS+=("$x"); fi; done
mkdir -p "$WS"; WS="$(cd "$WS" && pwd)"
. "$B/node-env.sh"  # IPv4 first; follow HTTPS_PROXY if one is set

npm_i() { for i in 1 2 3; do npm install --no-audit --no-fund --loglevel=error "$@" && return 0; echo "[wp2cf] npm install retry $i"; sleep 5; done; return 1; }
# skill dependencies (cheerio) — installed once next to the scripts
[ -d "$SKILL/node_modules/cheerio" ] || (cd "$SKILL" && npm_i)

node "$B/survey.mjs" "$URL" --out "$WS" > /dev/null
node "$B/export.mjs" --out "$WS" $MODE ${EXPORT_ARGS[@]+"${EXPORT_ARGS[@]}"}
node "$B/scaffold.mjs" --out "$WS" > "$WS/migration/scaffold.json"
cat "$WS/migration/scaffold.json" >&2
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
  PORT=$(wp2cf_free_port)
  npx wrangler dev --port $PORT --ip 127.0.0.1 > migration/wrangler-dev.log 2>&1 & DEV=$!
  trap 'kill $DEV 2>/dev/null || true' EXIT
  if ! wp2cf_wait_ready "$PORT" "$DEV" migration/wrangler-dev.log 60; then
    # never screenshot whatever else answers on the port: compare would report another site's diff
    echo "[wp2cf] wrangler dev did not start on port $PORT, visual compare skipped (see $WS/migration/wrangler-dev.log)"; tail -5 migration/wrangler-dev.log >&2
    WP2CF_NO_COMPARE=1
  fi
fi
if [ "${WP2CF_NO_COMPARE:-}" != 1 ]; then
  run_compare() { node "$B/compare.mjs" --out . --target "http://127.0.0.1:$PORT" --n 12 > /dev/null 2> migration/compare.err; }
  if ! run_compare; then
    # Playwright found but its browser is missing or outdated (e.g. after a Playwright upgrade): install Chromium once, retry
    if grep -q "playwright install" migration/compare.err 2>/dev/null; then
      echo "[wp2cf] Chromium for Playwright is missing - installing it once"
      ( (cd "$SKILL" && npx playwright install chromium) || npx playwright install chromium ) >> migration/compare.err 2>&1 || true
      run_compare || { echo "[wp2cf] compare failed, see $WS/migration/compare.err"; tail -5 migration/compare.err >&2; }
    else
      echo "[wp2cf] compare failed, see $WS/migration/compare.err"; tail -5 migration/compare.err >&2
    fi
  fi
fi

PREVIEW=""
if [ "${WP2CF_NO_DEPLOY:-}" != 1 ]; then
  if [ -n "${CLOUDFLARE_API_TOKEN:-}" ] || npx wrangler whoami 2>/dev/null | grep -q "associated with"; then
    bash "$B/deploy.sh" "$WS" preview > migration/deploy.log 2>&1 && PREVIEW=$(node -e "
      const s=require('$WS/migration/scaffold.json'); const log=require('fs').readFileSync('$WS/migration/deploy.log','utf8');
      console.log(s.previewUrl || (log.match(/https:\/\/[^\s]+workers\.dev/)||[''])[0])") || { echo "[wp2cf] preview deploy failed:"; tail -20 migration/deploy.log; }
  else echo "[wp2cf] no Cloudflare credentials — skipped deploy (wrangler login or CLOUDFLARE_API_TOKEN)"; fi
fi
export PREVIEW
node -e "
const r=(f)=>{try{return require('$WS/migration/'+f)}catch{return {}}};
const s=r('survey.json'),e=r('export.json'),v=r('verify.json'),c=r('compare/report.json');
const d=Array.isArray(c)?c.filter(x=>x.diffPct!=null):[];
console.log(JSON.stringify({workspace:'$WS',mode:e.sample?'sample (3 pages)':'full',preview:process.env.PREVIEW||null,origin:s.origin,isWordPress:s.isWordPress,risks:s.risks,export:e,coverage:v.coverage,missingOld:(v.missingOld||[]).length,brokenInternal:v.brokenInternal,assetsLeftOnOrigin:(v.assetsLeftOnOrigin||[]).length,pagesWithForms:v.pagesWithForms,visual:d.length?{avgDiffPct:+(d.reduce((a,x)=>a+x.diffPct,0)/d.length).toFixed(2),heightMismatches:d.filter(x=>x.heightMismatch).length,blocked:(Array.isArray(c)?c:[]).filter(x=>/^blocked/.test(x.old)||/^blocked/.test(x.new)).length,worst:d.slice(0,5).map(x=>x.viewport+' '+x.path+' '+x.diffPct+'%'+(x.heightMismatch?' Δ'+x.heightMismatch+'px':''))}:'skipped'},null,2))"
