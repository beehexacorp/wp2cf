#!/usr/bin/env bash
# Scaffold + build + verify the fixture workspace (no network to any WordPress site).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WS="$(mktemp -d)"; cp -r "$ROOT/tests/fixture/." "$WS/"
node "$ROOT/skills/wp2cf/scripts/scaffold.mjs" --out "$WS"
cd "$WS" && npm install --no-audit --no-fund --loglevel=error && npx astro build
node "$ROOT/skills/wp2cf/scripts/verify.mjs" --out "$WS"
grep -q 'current-menu-item' dist/hello-world/index.html          # nav state restored
grep -q '<p class="t">Hello world!</p>' dist/hello-world/index.html # title placeholder filled
grep -q '/hello-world/' dist/sitemap.xml
grep -q '/old-hello/ /hello-world/ 301' dist/_redirects
test -f dist/404.html
npx wrangler deploy --env="" --dry-run > /dev/null
echo "fixture OK ($WS)"
