---
name: wp2cf
description: Migrate a public WordPress website to a static Astro site hosted on Cloudflare Workers, end to end - survey, export (REST API + full crawl), keep every old URL, download all media and theme assets, build, verify 100% URL coverage, visually diff against the live site, fix, deploy a noindex preview on workers.dev, then go live after the owner approves. Use when the user asks to migrate, move or convert a WordPress site to Cloudflare (Workers or Pages), to a static site, or to Astro, or wants to get off WordPress hosting, or types /wp2cf <url>.
license: MIT
compatibility: Needs Node.js 22.23.4+, npm, bash and curl. Visual compare installs Playwright + Chromium on first use. Deploying needs a Cloudflare account.
metadata:
  version: "0.4.0"
  repository: https://github.com/beehexacorp/wp2cf
---

# wp2cf — WordPress → Astro → Cloudflare Workers

`wp2cf` stands for WP (WordPress) to CF (Cloudflare).

Goal: the old site served statically from Cloudflare, **looking the same and keeping every URL**, with no
WordPress left. Input is only the public URL (no admin login, no SSH, no database dump). Everything up to a
preview deploy is automatic; going live (custom domain / DNS) always waits for the site owner's explicit OK.

Only migrate sites the user owns or is authorised to migrate. Never deploy a copy of someone else's site.

All scripts are in `scripts/` next to this file (call it `$SKILL`). Their own dependency (cheerio) is installed
into `$SKILL/node_modules` on first run.

## How it works (read once)

Each URL of the old site becomes `content/pages/<path>.html`: frontmatter (title, dates, categories, tags,
author, the original SEO `<head>` tags, ids of its theme shell and CSS/JS fragments) + the page's main content HTML.
- **Shell** = theme chrome around the content (header, sidebar, footer). For each template the export diffs 3 pages
  and takes the lowest common ancestor of the differences as the content root; shells are deduplicated in
  `content/_data/shells.json`. The page title inside the chrome is the placeholder `<!--WP2CF-TITLE-->`. When what differs between pages is spread
  over the page wrapper (twentynineteen: featured image + title inside the masthead), a shell has several content slots
  (`parts`, bodies joined by `<!--WP2CF-SLOT-->` in the page file), see `docs/multi-slot-shells.md`.
- **Fragments** = every stylesheet, `<style>` and `<script>` of the old pages, deduplicated in
  `content/_data/fragments.json`. Comment, form, captcha, emoji and stats scripts are dropped (`DROP_SCRIPT` in
  `export.mjs`).
- **Assets** (uploads, theme/plugin CSS/JS/fonts, files referenced by CSS `url()`) are downloaded into `public/`
  at the **same paths**, so `/wp-content/uploads/...` keeps working. Files that JavaScript only asks for while the page
  runs (chunks, lazy modules) are found by loading the homepage and one page per template in Chromium
  (`export.json` → `runtimeAssets`; `--no-browser` skips it). Files behind a click (lightbox, popups) can be missed. Files > 25 MB (Workers limit) are skipped
  and listed.
- Astro (`src/lib/Page.astro`, `src/pages/[...path].astro`) renders shell + fragments + body, plus `sitemap.xml`,
  `feed.xml` and a 404 page. `public/_redirects` = redirects seen while crawling + `/feed/`, `/wp-sitemap.xml`,
  `/wp-admin`. `scaffold.mjs` regenerates `public/_redirects` and `public/_headers` on every run, so put manual
  lines in `public/_redirects.local` / `public/_headers.local` — they are merged in and kept across re-runs.
- Bodies stay HTML (not Markdown) on purpose: the original theme CSS styles them, so the site looks the same with
  no manual theming. The content is still plain files: edit `content/pages/*.html`, rebuild.

Workspace layout: `<workspace>/{content,public,src,migration}`; `migration/` holds survey, crawl, raw HTML,
verify and compare results.

## Steps

1. **Run the pipeline.** By default a run is a **sample**: only 3 pages — the homepage, one content page (post or
   page) and one listing page (category/tag/blog page) — exported, built, compared and **deployed as a preview**.
   Links to pages that were not migrated point to the live site, so the demo has no dead links. Use it to show
   the owner the result before migrating everything:
   ```bash
   bash $SKILL/scripts/run.sh <url> [workspace]           # sample: 3 pages + preview deploy
   bash $SKILL/scripts/run.sh <url> [workspace] --full    # the whole site
   ```
   Config (optional) `~/.config/wp2cf/env`, sourced by the scripts: `CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID`, `WP2CF_PREVIEW_ZONE` (preview at `https://<site-slug>.<zone>`; one label deep so the
   zone's Universal SSL covers it), `WP2CF_WORKSPACE` (default `$PWD/wp2cf-sites`), `WP2CF_NO_DEPLOY=1`,
   `WP2CF_NO_COMPARE=1`.
   Full runs: sites with > 5000 URLs need `--max-pages 20000`; be gentle with small hosts: `--concurrency 2`.
   After template fixes, rerun the export without crawling: `node $SKILL/scripts/export.mjs --out <ws> --no-crawl`
   (reuses `migration/raw/`; keeps sample/full mode).
   Read the JSON summary (it includes `preview` and `isWordPress`). `survey.mjs` now stops the run with a clear
   message when the site is not WordPress (no REST API and no `wp-content`/`wp-includes`); pass `--allow-non-wp`
   to override only if you are sure. For a sample run, do steps 3 and 6 (visual check, short report with the preview URL) and stop;
   steps 2, 4, 5, 7 are for `--full`.
2. **Coverage must be 100%.** `migration/verify.json` → `missingOld` = old URLs that would 404 or show the wrong
   content (old `?query` URLs count too). `crawlTruncated` > 0 = the crawl hit `--max-pages`: rerun higher. For a deliberate partial export, `verify --allow-partial` (preview deploys: `WP2CF_ALLOW_PARTIAL=1`) turns it into a warning. `export --max-paginate N` stops endless `/page/N/` chains.
   `queryLinks` = links like `?query-9-page=2` / `?paged=2` that a static host would answer with the base page.
   Content query strings (Query Loop `query-N-page`, `paged`, `page_id`, `p`, `cat`, …) are crawled and exported
   as static pages (`/blogs/?query-9-page=2` → `/blogs/query-9-page/2/`, links rewritten, the old URL redirects
   via a small script on the base page); `migration/crawl.json` → `queries`, `aliases`. Usual remaining causes:
   pages reachable only via JS (load-more / infinite scroll via admin-ajax) or forms. Fix (enqueue them, or add a redirect),
   rebuild with `npx astro build`, rerun `node $SKILL/scripts/verify.mjs --out <ws>`. For each `brokenInternal`
   target, check the old site (`curl -sI <origin><path>`): links that were already broken there are fine — list
   them in the report.
   **100% is not proof the crawl was complete** — it only covers URLs the crawler found. On every new site,
   check against the live WordPress before calling a full run done: REST counts (`survey.json` → `counts`) vs
   exported kinds (`export.json` → `kinds`); every listing (blog, category, archive) reaches its last page and
   lists every post; pagination by Query Loop (`?query-N-page=`), `?paged=`, or load-more/infinite scroll; all
   sitemaps (`survey.json` → `sitemap.sources`). Put the result in the report.
   **A new kind of gap = a new test:** add the case to `tests/mock-wp.mjs` + `tests/crawl.test.mjs`, fix,
   add a CHANGELOG entry and bump the version (the variux.com Query Loop case is the first one).
3. **Visual check — look at the images yourself.** `migration/compare/report.json` (worst first) and the PNGs
   (old | new | red diff). Target: average < 2% and no page > 10%, desktop and mobile. The diff % covers the
   whole page (the PNG shows the top 5000 px); a `heightMismatch` (px) on a pair means content was added or lost
   even where the overlapping pixels match — treat it as a failure and find the region. Pairs with `blocked:` in
   `old`/`new` (bot challenge, HTTP ≥ 400) were not compared and are left out of the average: rerun those paths
   or check them by hand. A/B-testing scripts (Convert, VWO, Optimizely… listed in `survey.json` → `abTesting`) rewrite
   the live page only on the real domain, so compare blocks their hosts on both sides (`--keep-ab` to allow); a diff
   left from one is noise, not data loss. Typical fixes:
   - missing JS behaviour (menu toggle, slider, embeds) → a script was dropped by `DROP_SCRIPT`; relax it and
     re-export with `--no-crawl`;
   - layout differences on one template only → that template's shell (see the `sample` page in `shells.json`);
   - missing fonts/icons → asset not downloaded (`migration/assets.json` → problems) or a blocked external CDN;
   - blank lazy-loaded images → keep the plugin's lazy-load JS or rewrite `data-src` → `src` in bodies. `report.json` →
     `imagesNotLoaded` flags pages where more images stay on their placeholder than on the old site. If old also has them
     (e.g. an Elementor slide using `elementor/assets/images/placeholder.png`), the image is missing in the old WordPress: tell the owner.
   Rebuild, rerun `node $SKILL/scripts/compare.mjs --out <ws> --target http://127.0.0.1:<port>` (start
   `npx wrangler dev --port <port>` in the workspace). Ignore cookie banners, rotating widgets, live counters.
4. **Things a static site cannot do** — handle each one, never drop silently:
   - `export.json` → `warnings`: scripts that need a WordPress back end (`removed: true` = dropped from the export;
     `false` = it also changes the page, so it is kept), form spam protection that is lost, and Cloudflare-protected email
     addresses that were decoded. Put each one in the report;
   - external embeds (`externalEmbeds` in survey.json: HubSpot, Typeform, Calendly, …) keep working statically: add
     them to the go-live re-test list, no replacement needed;
   - forms: `export.mjs` already converts what it can (Gravity, CF7, WPForms, Elementor, plain HTML) to the Worker in `worker/`
     and writes `migration/forms.json` (status per form: converted / partial / unsupported / ignored, with reasons). Never leave
     this silent: read `forms.json`, then
     1. recipient / sender come from the environment, not from questions: `WP2CF_FORMS_TO` (comma list) and `WP2CF_FORMS_FROM`
        (default `forms@<domain>`), set in the shell or in `~/.config/wp2cf/env` (sourced by `run.sh`). Never delete or overwrite them. A
        value in `forms.local.json` (`to`, `from`, per form `forms.<id>.to`) wins over the env. Ask the user ONLY when no recipient is
        configured anywhere (env empty and no `to`), and then write the answer to `<ws>/forms.local.json`, never into the repo.
        Everything else you decide yourself and report: confirmation text (keep the site's wording or a neutral default), no Turnstile unless
        asked, `previewSend: false`, widgets without inputs are already `ignored`. Schema: `{ "to": "…", "from": "…", "confirmation": "…",
        "forms": { "<id>": { "to": "…" } }, "previewSend": false, "acknowledged": { "<unsupported id>": "reason" },
        "sinks": [{ "type": "webhook", "url": "…" }] }`. Telegram: `{ "type": "telegram", "chatId": "…" }` plus
        `npx wrangler secret put TELEGRAM_BOT_TOKEN [--env preview]` (never write the token to a file; no sender domain needed, no dry-run);
     2. default delivery is Cloudflare Email Service (`send_email` binding): the `from` domain must be onboarded
        (`npx wrangler email sending list` / `enable <domain>`; its zone must be in the account); on the Workers Free plan mail only reaches
        verified destination addresses. Preview runs dry-run (accepts + logs, no mail) until then; tell the user;
     Then submit every converted form **in a browser** with POSTs stubbed (nothing reaches the site or your inbox): exactly one request per
        click, to `/__wp2cf/forms/…`, no stuck spinner, readable message, no JS error. Calling the Worker with `curl` does not test this.
     3. Turnstile: `wrangler secret put TURNSTILE_SECRET` and set var `TURNSTILE_SITEKEY` (the Worker serves the widget);
     4. every `unsupported` form: tell the user what is lost and why, then fix it by hand or acknowledge it in `forms.local.json` with a reason;
        `verify.mjs` fails until each one is handled. `partial` forms: report what was replaced. Re-run `scaffold.mjs` after editing `forms.local.json`;
   - site search (`?s=`) → test Pagefind on the built preview with a known title and a missing term; comments →
     existing ones stay as static HTML, new comments are off;
   - WooCommerce cart/checkout, memberships, logins → cannot be migrated; tell the user before going further;
   - files > 25 MB (`assetsLeftOnOrigin`) → an R2 bucket + redirect, or another host;
   - `?p=123` / `?page_id=` shortlinks are not covered by `_redirects` (path-only matching).
   Ask the user only for real choices (e.g. where form submissions should go); decide the rest.
5. **Preview deploy** (safe: noindex; `run.sh` already does it unless `WP2CF_NO_DEPLOY=1`):
   ```bash
   bash $SKILL/scripts/deploy.sh <workspace> preview
   ```
   → `https://<site-slug>.<WP2CF_PREVIEW_ZONE>` if set (wrangler refuses if that hostname already has a DNS
   record — never delete records to make room), plus `https://<name>-preview.<account-subdomain>.workers.dev`. Auth: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit;
   plus `CLOUDFLARE_ACCOUNT_ID` if the token sees several accounts) or `npx wrangler login`. Rerun `compare.mjs`
   against the preview URL once.
6. **Report** — write `migration/report.md` in the user's language: pages migrated by kind, coverage, visual diff
   numbers and worst pages, what cannot work statically and what was done about it, links already broken on the
   old site, the preview URL, the go-live checklist below. Show the user the preview URL and a short summary.
7. **Go live — only after the owner explicitly says so** (it changes the live site):
   - the domain's zone must be in the Cloudflare account; add `{ "pattern": "<domain>", "custom_domain": true }`
     (and `www.<domain>`) to `routes` in `wrangler.jsonc`, then `bash $SKILL/scripts/deploy.sh <ws> production`.
     `deploy.sh` re-runs `scaffold.mjs`, which keeps your `routes` (it parses the JSONC and **stops** if the file
     is malformed rather than dropping them); manual redirects/headers belong in `_redirects.local`/`_headers.local`;
   - before: lower the DNS TTL; keep the old hosting running ≥ 7 days for rollback;
   - after: `curl -sI` a sample of old URLs, submit `/sitemap.xml` in Google Search Console, re-test forms.
   - Optional: put the workspace in a git repo with a CI deploy on push (wrangler-action).

## Limits

- Pages are found through links, sitemaps and the REST API; orphan pages with none of these are missed.
- Listing pages (blog home, category, tag, author, pagination) are snapshots. New posts added later need a listing
  generator in Astro (posts are available as `items` with dates and categories).
- Subdirectory installs (example.com/blog/) export fine, but serving under a sub-path needs a Worker route like
  `example.com/blog/*` instead of a custom domain.
- If the REST API is blocked, only the crawl is used (less metadata: no dates/categories in frontmatter).
