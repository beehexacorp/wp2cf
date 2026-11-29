# Changelog

## 0.1.0 — 2026-11-29
First public release.
- Survey, export (REST API + crawl), scaffold, verify, visual compare, deploy scripts.
- Theme shells found by diffing pages of the same template; CSS/JS deduplicated into fragments.
- Astro 7 template for Cloudflare Workers static assets, with sitemap, RSS, 404, `_redirects`, `_headers`.
- Tested on wordpressfoundation.org (216 pages, 100% URL coverage, 0.45% average visual difference).
