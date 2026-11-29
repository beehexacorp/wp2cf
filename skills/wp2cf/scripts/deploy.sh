#!/usr/bin/env bash
# Deploy a wp2cf workspace. Usage: deploy.sh <workspace> preview|production [extra wrangler args, e.g. --dry-run]
#   preview    → Worker <name>-preview on <name>-preview.<your-subdomain>.workers.dev, noindex (no DNS change)
#   production → Worker <name>; only after the site owner approves. Add custom-domain routes to wrangler.jsonc first.
# Auth: CLOUDFLARE_API_TOKEN (+ CLOUDFLARE_ACCOUNT_ID if the token sees several accounts), or `npx wrangler login`.
set -euo pipefail
[ -f "${WP2CF_CONFIG:-$HOME/.config/wp2cf/env}" ] && set -a && . "${WP2CF_CONFIG:-$HOME/.config/wp2cf/env}" && set +a
WS="${1:?workspace}"; TARGET="${2:?preview|production}"; shift 2
B="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$WS"
node "$B/scaffold.mjs" --out . > migration/scaffold.json   # refresh wrangler.jsonc (preview domain from config)
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"
[ -x node_modules/.bin/astro ] || npm install --no-audit --no-fund
npx astro build > /dev/null
node "$B/verify.mjs" --out . > /dev/null || { echo "verify failed — fix before deploying (see migration/verify.json)"; exit 1; }
if [ "$TARGET" = preview ]; then
  PUBLIC_PREVIEW=1 npx astro build > /dev/null
  printf '/*\n  X-Robots-Tag: noindex, nofollow\n' >> dist/_headers
  npx wrangler deploy --env preview "$@"
elif [ "$TARGET" = production ]; then
  npx wrangler deploy --env="" "$@"
else
  echo "target must be preview or production"; exit 2
fi
