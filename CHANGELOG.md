# Changelog

## 0.4.0 — 2026-12-16
- Fix: a site that is not WordPress no longer runs the whole pipeline. `survey.mjs` computed `isWordPress` but
  nothing read it, so a plain static site was surveyed, exported, built and (with credentials) deployed as a
  preview, exiting 0. Survey now stops with a clear message when there is no REST API and no `wp-content`/
  `wp-includes`; pass `--allow-non-wp` to override. `run.sh`'s summary JSON now includes `isWordPress`. (#28)
- Fix: deploying no longer discards the owner's manual redirects, headers and go-live routes. `deploy.sh` re-runs
  `scaffold.mjs`, which regenerated `public/_redirects`/`public/_headers` from scratch and reset `wrangler.jsonc`
  `routes` to `[]` whenever the file had an inline comment or trailing comma (the old parser stripped only
  full-line `//` comments and swallowed the error). Manual redirects/headers now live in
  `public/_redirects.local` / `public/_headers.local` and are merged in on every run; `wrangler.jsonc` is parsed
  as real JSONC (string-aware comment stripping + trailing commas) and scaffold **stops** instead of dropping
  `routes` when it cannot be parsed. (#23)
- SKILL.md version aligned with the package version (was `0.2.0`).

## 0.3.0 — 2026-12-01
- Fix: full runs missed pages behind query strings. Every link with `?` was skipped, so Query Loop pagination
  (`/blogs/?query-9-page=2`) was never exported and the static site showed page 1 for every page (variux.com:
  17 of 29 posts missing from the blog listing). Content queries (`query-N-page`, `paged`, `page`, `page_id`, `p`,
  `cat`, `tag`, `author`, date archives, `cpage`, Elementor/Woo paging) are now crawled, exported as static pages,
  links rewritten, old URLs sent to the new page by a small script on the base page. Tracking/search params are
  ignored; a query WordPress ignores (same content as the base page) becomes an alias, not a duplicate.
- Fix: survey read only the first sitemap root (often the one robots.txt lists, e.g. pages only); now all roots.
  Query URLs in sitemaps (plain permalinks) are crawled too.
- Fix: verify reported 100% coverage for `?query` URLs because it dropped the query. It now checks each old query
  URL, reports `queryLinks`, `crawlTruncated` and `goneOnOld` (sitemap URLs already 404 on the old site).
- SKILL.md: completeness check against the live site on every new migration; each new gap becomes a mock-wp test.
- Hitting `--max-pages` is reported (`crawlTruncated`, warning) instead of silently cutting the crawl.
- Query pages stay out of `sitemap.xml`.
- Tests: `tests/mock-wp.mjs` (local fake WordPress with the variux.com pagination case), `tests/crawl.test.mjs`,
  crawled-site build + verify in `tests/build-fixture.sh`.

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
