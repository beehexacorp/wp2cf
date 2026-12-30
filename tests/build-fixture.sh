#!/usr/bin/env bash
# Scaffold + build + verify the fixture workspace (no network to any WordPress site).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export WP2CF_FORMS_TO="ci@example.com" # the fixtures have a contact form: verify fails without a recipient
WS="$(mktemp -d)"; cp -r "$ROOT/tests/fixture/." "$WS/"
node "$ROOT/skills/wp2cf/scripts/scaffold.mjs" --out "$WS"
cd "$WS" && npm install --no-audit --no-fund --loglevel=error && npx astro build
node "$ROOT/skills/wp2cf/scripts/verify.mjs" --out "$WS"
grep -q 'current-menu-item' dist/hello-world/index.html          # nav state restored
grep -q '<p class="t">Hello world!</p>' dist/hello-world/index.html # title placeholder filled
grep -q '/hello-world/' dist/sitemap.xml
grep -q '/old-hello/ /hello-world/ 301' dist/_redirects
test -f dist/404.html
test -f dist/wp2cf-search/index.html
test -f dist/pagefind/pagefind-ui.js
grep -q 'wp2cf-search/?s=' dist/index.html
# Only the three content pages belong in search, even on a preview build.
node -e "const { languages } = require('./dist/pagefind/pagefind-entry.json'); require('node:assert').equal(Object.values(languages).reduce((n,l)=>n+l.page_count,0),3)"
grep -q '<guid isPermaLink="false">https://example.com/?p=7</guid>' dist/feed.xml  # feed keeps WordPress post ids (#30)
grep -q 'rel="alternate" type="application/rss+xml"[^>]*href="/feed.xml"' dist/hello-world/index.html
grep -q '^/category/news/feed/ /category/news/ 301' dist/_redirects
grep -q '<header id="mh"><h1 class="st">Slots</h1></header><main id="mm"><p class="sb">Slot body</p></main><footer id="mf">Footer</footer>' dist/slots/index.html # multi-slot shell (#49)
npx wrangler deploy --env="" --dry-run > /dev/null
echo "fixture OK ($WS)"

# Crawled site: mock WordPress (tests/mock-wp.mjs) → export → build → verify. Query Loop pagination must be
# exported as pages, old ?query URLs must redirect, and verify must pass with 100% coverage.
WS2="$(mktemp -d)"
node "$ROOT/tests/mock-wp.mjs" --export "$WS2" > /dev/null
node "$ROOT/skills/wp2cf/scripts/scaffold.mjs" --out "$WS2" > /dev/null
cp -R "$WS/node_modules" "$WS2/" && cd "$WS2" && npx astro build > /dev/null
node "$ROOT/skills/wp2cf/scripts/verify.mjs" --out "$WS2" > /dev/null || { cat "$WS2/migration/verify.json"; exit 1; }
node -e "const v=require('$WS2/migration/verify.json'); if (v.coverage!==100||v.queryLinks||v.oldUrls<10) { console.error(v); process.exit(1) }"
grep -q 'method="get" action="/wp2cf-search/"' dist/index.html
grep -q 'post-5' dist/blogs/query-9-page/3/index.html                       # last listing page exported
grep -q '"query-9-page=2":"/blogs/query-9-page/2/"' dist/blogs/index.html  # old ?query URL redirects
grep -q '"p=12":"/hello-world/"' dist/index.html
! grep -q 'query-9-page' dist/sitemap.xml                                  # listing pages stay out of the sitemap
ls dist/_static/wp2cf-*.css dist/_static/wp2cf-*.js > /dev/null               # Jetpack concat files served statically (#5)
! grep -q '_static/??' dist/index.html
node -e "const v=require('$WS2/migration/verify.json'); if (v.brokenSample.some(b=>b.target.startsWith('/_static'))) { console.error(v.brokenSample); process.exit(1) }"
# verify must fail when a query page is missing (the 0.2.0 blind spot)
rm -r dist/blogs/query-9-page/3
! node "$ROOT/skills/wp2cf/scripts/verify.mjs" --out "$WS2" > /dev/null
echo "crawled fixture OK ($WS2)"
