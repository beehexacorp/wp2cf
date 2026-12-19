#!/usr/bin/env bash
# Installs WordPress in the demo containers and adds sample content (12 posts, 4 pages, 3 categories).
# Run from this folder after: docker compose up -d db wordpress   (wait ~30 s)
set -euo pipefail
W="docker compose run --rm -T cli --path=/var/www/html"
$W core install --url=http://127.0.0.1:8089 --title="Harbor Coffee Roasters" --admin_user=demo \
  --admin_password=demo-only-local --admin_email=demo@example.com --skip-email
$W rewrite structure '/%postname%/' --hard
for c in Brewing Origins News; do $W term create category "$c" >/dev/null; done
POSTS=("How to dial in a pour-over|Brewing" "Grind size explained|Brewing" "Why water temperature matters|Brewing"
 "Cold brew at home|Brewing" "Meet the farm: Huila, Colombia|Origins" "Ethiopian naturals vs washed|Origins"
 "A visit to Chiapas|Origins" "Kenyan AA, explained|Origins" "We are moving to a bigger roastery|News"
 "Holiday opening hours|News" "New subscription boxes|News" "Cupping nights return|News")
for t in "${POSTS[@]}"; do
  title="${t%%|*}"; cat="${t##*|}"
  body="<!-- wp:paragraph --><p>${title}: a short article written for this demo site.</p><!-- /wp:paragraph --><!-- wp:heading --><h2>What to know</h2><!-- /wp:heading --><!-- wp:list --><ul><li>Weigh your coffee and water.</li><li>Keep the method repeatable.</li><li>Taste, adjust one thing at a time.</li></ul><!-- /wp:list -->"
  $W post create --post_title="$title" --post_status=publish --post_category="$cat" --post_content="$body" --porcelain >/dev/null
done
for p in "About us" "Visit the roastery" "Wholesale" "Contact"; do
  $W post create --post_type=page --post_title="$p" --post_status=publish --porcelain \
    --post_content="<!-- wp:paragraph --><p>$p at Harbor Coffee Roasters. Demo content for testing a static migration.</p><!-- /wp:paragraph -->" >/dev/null
done
echo "Demo site ready: http://127.0.0.1:8089"
