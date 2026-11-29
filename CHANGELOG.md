# Changelog

## 0.2.0 — 2026-11-29
- Sample mode is the default: homepage + one content page + one listing page, then a preview deploy.
  `--full` migrates the whole site. Links to non-migrated pages point to the live site.
- Preview on your own zone: `WP2CF_PREVIEW_ZONE` → `https://<site-slug>.<zone>` (custom domain on the preview Worker).
- Config file `~/.config/wp2cf/env`; `run.sh` deploys the preview automatically when credentials exist.
- Fix: inline theme config scripts (e.g. Bricks `bricksData`) were dropped when their JSON mentioned a blocked word
  such as "recaptcha" — scripts are now matched by src, id and opening code only.
- Fix: survey no longer crashes when robots.txt lists a sitemap on a dead host.

## 0.1.0 — 2026-11-29
First public release.
- Survey, export (REST API + crawl), scaffold, verify, visual compare, deploy scripts.
- Theme shells found by diffing pages of the same template; CSS/JS deduplicated into fragments.
- Astro 7 template for Cloudflare Workers static assets, with sitemap, RSS, 404, `_redirects`, `_headers`.
- Tested on wordpressfoundation.org (216 pages, 100% URL coverage, 0.45% average visual difference).
