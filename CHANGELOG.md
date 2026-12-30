# Changelog

## Unreleased

- Upgrade to `domutils` 4.1.2. A local adapter restores `isTag` for Cheerio selectors. Run `npm ci` in `skills/wp2cf` to update existing installs.
- Improve form labels for empty labels, ARIA references and choice groups. Re-export and check form IDs in local settings because labels contribute to the form signature.

## 0.5.1 — 2026-12-25
- Security: `parse5` 8.1.1 and `css-what` 8.1.0 through npm `overrides` (denial of service on malformed HTML or selectors during export; cheerio 1.2.0 still asks for the old majors).
  `parse5` 8 escapes `<` and `>` inside attributes, so asset collection and link rewriting now also end a URL at `&lt;` / `&gt;`.
  The `domutils` alerts stay open: cheerio-select needs functions that `domutils` 4 removed. Existing installs: run `npm install` in the skill folder.

## 0.5.0 — 2026-12-25
- Forms: values of hidden fields that have no label (Gravity `input_N`, mostly tracking) were mixed in with what the visitor typed. Email and Telegram messages now list them last, under "Hidden values"; webhooks get every field, flagged `unlabelled`. Existing workspaces: copy the new `worker/index.mjs`.
- Fix (#92): LiteSpeed renames minified scripts to a hash (or inlines them as `data:` URIs), so reCAPTCHA/Contact Form 7 modules were not dropped and threw `grecaptcha is not defined`. They are now recognised by their `id`.
- Fix (#101): absolute URLs of the old site inside downloaded JS/JSON config files (Borlabs `pluginUrl`) are made relative, so the new site no longer loads scripts from the old one.
- Fix (#95): a Font Awesome Kit locked to the live domain made every icon "missing" in compare. compare.mjs now requests the kit as the original domain, and the
  survey reports that the preview may show no icons until its host is added to the kit's allowed domains.
- Fix (#88): compare did not hide a modal backdrop that is translucent through `opacity` (CookieYes `.cky-overlay`).
- Fix (#93): a page whose own CSS/JS/images answer 429 is shot again after `--retry-429` seconds (20), then reported as not compared instead of as a big diff.
- Scripts that only work with a WordPress back end (#90 Akismet `ak_js`, #91 ClickCease `front-end.js` and LiteSpeed `guest.vary.php`, #39 RUM beacon) are removed
  from the export and listed in `migration/export.json` → `warnings`. An inline snippet that also changes the page is kept and only listed.
- `warnings` also names the spam protection a form loses (reCAPTCHA, hCaptcha, Turnstile, Akismet).
- Fix: Gravity Forms and Akismet spam traps were converted into real form fields (actuate.agency: 26 of 26 forms), so bots got through and their text landed in the message. Traps are now recognised through their wrappers, and the Worker checks all of them, not only the first. Existing workspaces: re-run the export and copy the new `worker/index.mjs`.
- Fix (#19, #89, #94): files that JavaScript asks for while the page runs (Elementor/webpack chunks, ES module imports, consent scripts) were never
  downloaded. export.mjs now loads the homepage and one page per template in Chromium, scrolls, and downloads what they request (`--no-browser` skips it). Requests other than GET are blocked during these visits.
- Fix (#87): embeds that render next to their own `<script>` (HubSpot forms without `target` and their `hsforms.net` loader, `document.write`) are no longer moved to the end of `<body>`, so the form stays in its column instead of appearing under the footer (silkcommerce.com, swankyagency.com: all 6 compare heights now equal).
- Fix: a consent checkbox whose value contains a link was rejected ("invalid choice") because the export had rewritten the link.
- Fix: a filter dropdown without a submit button is no longer converted as a contact form; Gravity inline `onclick`/`onkeypress` handlers that call dropped scripts are removed.
- Fix: a converted form was sent twice when the theme's own submit script was copied too (Houzez on oliversuites.com: two requests per click, spinner never stopped). The client script now takes the submit at window capture and stops other handlers. Existing workspaces keep their old `worker/index.mjs`: copy the new one over.
- Forms: `telegram` sink (`{ "type": "telegram", "chatId" }`, secret `TELEGRAM_BOT_TOKEN`), no sender domain needed.
- Fix: duplicate `_redirects` sources (site sitemap list repeating a fixed rule) made the preview deploy fail.
- Forms: `admin-ajax.php` is a contact-form endpoint, no longer "WordPress login/admin form" (Houzez footer form on oliversuites.com was ignored); forms with no editable input (tel:/wa.me widgets) are `ignored` instead of `unsupported`; Elementor submit wrapper is not an unsupported field; recipient/sender come from `WP2CF_FORMS_TO`/`WP2CF_FORMS_FROM` first.
- Feature: native WordPress forms (Gravity Forms, Contact Form 7, WPForms, Elementor Forms, plain HTML forms) are converted to a Cloudflare Worker endpoint.
  `lib/forms.mjs` adapters read the form's public HTML (before hidden inputs are stripped) and write `migration/forms.json`; each form ends as `converted`, `partial`
  (captcha/Turnstile widget replaced), `unsupported` (conditional logic, multi-step, file upload, payments, plugin without adapter, JS-rendered: left as exported) or `ignored`
  (login, WooCommerce, GET, posts to another host). `scaffold.mjs` adds `worker/` (+ `forms.config.json`, `send_email` binding, `run_worker_first`) only when forms were converted.
  Default delivery is Cloudflare Email Service; recipients and options live in `forms.local.json` (kept across re-runs). `verify.mjs` fails on a converted form without a recipient and
  on an unsupported form that is not acknowledged (with a reason) — never silent. Preview runs in dry-run (no mail) unless `previewSend: true`. Design: `docs/superpowers/specs/2026-12-22-contact-forms-design.md`.
- Fix: addresses behind Cloudflare email protection showed as "[email protected]" on the new site. They are decoded at export (listed in `warnings`).
- Fix (#79): images that theme JS builds by string concatenation (`AV2.img + "/warehouse.jpg"`, folder set from PHP) were never downloaded and 404ed on the
  new site (actuate.agency: 2 images). `"/name.ext"` literals in theme/plugin scripts are now tried in the image folders that already hold downloaded images of the same
  theme/plugin (plus `assets/img`, `assets/images`, `img`, `images`). Unresolved guesses are dropped silently, not listed in `assets.json` problems.
- Fix (#80): compare measured different page heights for the same page depending on timing (actuate.agency home: 7792 vs 5045 px on desktop, 6189 vs 14429 on mobile,
  although both sides end at the same height once settled). Reveal-on-scroll sections make the page grow while it is scrolled; the scroll loop stopped at the height it saw
  first. It now keeps scrolling until the height has been stable for 3 checks at the bottom. Also `scroll-behavior:auto` before scrolling back to the top, so a smooth-scrolling theme
  is not still animating when the screenshot is taken (fixed/sticky headers ended up mid-page). Actuate sample: all 6 page heights now equal.
  Scroll step is now a third of the viewport with 250 ms per step (was 600 px / 150 ms): on actuate.agency the fast scroll revealed 4 of 24 reveal-on-scroll sections, the slow one all 24, so
  which cards showed depended on timing. Fixed elements whose text is about cookies/consent (banners, modals) are hidden on both sides before the screenshot: their dimming backdrop turned a
  whole hero red in the diff (outerboxdesign.com).
  The empty dimming backdrop of a cookie modal (fixed, near full-viewport, translucent, no text) is hidden too. `content-visibility:auto`
  sections (actuate.agency) are forced visible before the screenshot: off-screen sections were not painted in a fullPage capture from
  scrollY 0, so the old site's mobile screenshot was blank below ~2.6k px and the page counted ~10% different.
- Fix (#78): NitroPack-optimised sites (oom.com.sg) migrated with truncated pages, a mobile menu that never collapsed and 28% visual diff. Three causes:
  (1) NitroPack rewrites the HTML the crawler sees (CDN asset URLs, lazy-load attrs, scripts hidden behind `<template>` markers, desktop-only CSS) — the crawl
  now refetches such pages with `?nonitro=1` (the original WordPress HTML), and `denitro()` in `lib/util.mjs` cleans up what still comes through;
  (2) Elementor 4 lazy-loads handlers from unhashed `js/chunks/<name>.js` files that were never downloaded (404s) — `collectChunks` now follows `__elementorLoadChunk("name")`;
  (3) a template with a single sample page has nothing to diff, its body is the whole `<body>`, and the default shell was wrapped around it again (header and announcement
  bar twice, +822px) — such pages now get `shell: "-"` and render without a shell. oom.com.sg sample: avg visual diff 28.43% → 3.41%, all page heights equal.
- Fix (#76): Bricks headers/footers lost all styling on the new site (nav links default blue, hidden search/contact panels showing, logo over the
  hero). The shell dedup renumbered `id="brxe-xxxxxx"` to `brxe-0, brxe-1…` and stored the renumbered HTML, but Bricks' saved CSS targets those exact
  ids. Ids are now renumbered only to compute the shell hash; the stored shell keeps the real ids of its sample page. outerboxdesign.com sample: avg
  visual diff 12.6% → 8.0%, header identical. Also: an old installed copy of the skill (`~/.claude/skills/wp2cf`) lacked the `bricksData` fix and
  threw `splideInstances` errors — keep the installed skill in sync with the repo.
- Multi-slot shells (#49): when what differs between pages of a template is spread over the page wrapper (twentynineteen single posts: featured image + title
  inside `header#masthead`), the shell now has several content slots instead of a content root of `#page` that put header, menu and footer into every page.
  Only used when the single root would leave a shell under 10% of the page; other templates export exactly as before. Design: `docs/multi-slot-shells.md`.
- New `export.mjs --max-paginate N`: does not follow `/page/N/` above N and 301s those URLs to their base page. Houzez (oliversuites.com)
  answers 200 for any page number and always links to the next, so the crawl never ended (650 pages for 133 sitemap URLs). Opt-in: a site with a real page 7 would lose it.
- With a small `--max-pages`, the full-mode crawl queue is now round-robin across content types (pages, properties, agencies, tags, …), so a
  partial export still covers every template instead of only `page`.
- New `verify.mjs --allow-partial` and `WP2CF_ALLOW_PARTIAL=1` for `deploy.sh`: a deliberately capped crawl (`crawl.truncated`) is a warning
  (`partial: true` in the result), for **preview deploys only**. Every other check still fails the gate; production ignores the variable.
- Fix: Elementor Pro "background slideshow" (home hero of oliversuites.com) was missing on the new site, for two reasons the pixel diff
  could not see on a page whose JS is delayed. (1) The slideshow images exist only inside the JSON `data-settings` attribute, where quotes are
  `&quot;`: the asset collector read `….jpeg&quot;}` as the URL and skipped it, so 5 images were never downloaded. (2) Elementor loads its
  handlers (slideshow, nav menu, carousel, text editor, …) as webpack chunks (`<name>.<hash>.bundle.min.js`) named only inside
  `webpack.runtime.min.js` / `webpack-pro.runtime.min.js`: never downloaded, 404, handlers never ran. Both are now collected
  (chunks also on `--no-crawl` reruns). oliversuites.com home: 13.9% → 0% visual difference, 326 → 471 assets.
- Fix: sites whose server sends only the leaf certificate (no intermediate; oliversuites.com) failed with "homepage unreachable: fetch failed"
  (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) although browsers and curl load them: they fetch the missing certificate from the certificate's AIA
  URL, Node does not. `lib/tlschain.mjs` now does the same on that error, once per host (Node 22.19+). It only adds non-self-signed
  intermediates that still chain to a root Node already trusts, so verification stays on and no trust anchor is ever added.
- Compare: counts images still stuck on a lazy-load placeholder (or broken) after the scroll, per side. A pixel diff cannot see an image that
  is missing on BOTH sides, or a lost lazy-load script that hits only the new site; `report.json` now has `imagesOld`, `imagesNew` and
  `imagesNotLoaded` (URLs stuck on the new site that load on the old one), and the summary has `imageProblems`. Images in inactive swiper slides and hidden elements are ignored.
- Fix: if Playwright is installed but its Chromium is missing or outdated (for example after a Playwright upgrade), `run.sh` now installs
  Chromium once and retries the visual compare, instead of reporting only "compare failed". The error output is kept in `migration/compare.err`.
- New `examples/demo-wordpress/`: a local Docker WordPress with sample content, for trying wp2cf on a throw-away site.
- README: before/after image and a try-it section with measured numbers; issue template for sites that do not migrate well;
  `docs/demo-script.md` (storyboard for a 60-90 s demo video); `docs/images/social-preview.png`.
- Fix: a sample run had no listing page when the REST API was blocked and the sitemaps listed no category/tag URLs
  (syde.com: only `/` and one post). The listing now comes from the links of the homepage and the content page:
  a category/tag/author archive first, else the posts page under a usual name (`/blog/`, `/news/`, …). The
  `page/2/` last resort now also runs without REST (#6).
- Fix: behind a proxy every run failed with "fetch failed": Node's fetch ignores `HTTPS_PROXY` / `HTTP_PROXY`.
  `run.sh` and `deploy.sh` now source `scripts/node-env.sh`, which sets `NODE_USE_ENV_PROXY=1` when a proxy is
  set (Node 22.21+; older Node gets a warning). `survey.mjs` run on its own says what to set (#12).
- Fix: sites using Jetpack / Page Optimize CSS/JS concatenation (`/_static/??/a.css,b.css` or `/_static/??-eJz…`)
  lost all that CSS/JS, because the file list is in the query string that a static host drops (saucal.com: pages
  almost unstyled, 27.5% average visual difference). Each concatenated URL is now downloaded once to
  `/_static/wp2cf-<hash>.css|js` and the `<link>` / `<script>` points there, `<noscript>` copies included
  (saucal.com: 1.2%) (#5).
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
- Fix: `compare.mjs` no longer diffs a page whose height ran away on one side (>10× the other and >32000 px, e.g. Salient
  masonry on the live mobile page: 7,139,205 px). It is reported as `unreliable` and left out of the average.
- Fix: `compare.mjs` waits (max 16 s) until Perfmatters-delayed stylesheets (`link[data-pmdelayedstyle]`) have their `href` before
  screenshotting (`--css-wait <seconds>`, default 16, 0 = off), so a not-yet-styled page is no longer diffed as a real regression (cudedesign.co.uk: 18.9 % on `/`).
- Fix: one theme shell per page when header/footer carried page-specific noise (outerboxdesign.com: 3 pages → 3 shells).
  `normalize()` now drops WP Rocket `data-rocket-location-hash`, folds Gravity Forms `gf_browser_*` to one value, turns a
  `<form action>` equal to the page's own path (or `""`) into a placeholder that `Page.astro` fills with the current
  permalink, and undoes WP Rocket LazyLoad (`data-lazy-src` + `<noscript>` twin → plain `<img>`) before hashing.
  Also normalized for the shell: Bricks random `brxe-xxxxxx` ids, `aria-current` classes, per-page `<noscript>` blocks that
  only hold stylesheet links, whitespace left by removed nodes, and a menu link to the page itself whose text equals the
  page title. Search forms keep their `action`.
- Feature: survey reports third-party embeds that have no `<form>` in the raw HTML (HubSpot `hbspt.forms.create`,
  Typeform, Jotform, Marketo, Pardot, Calendly, Mailchimp, …). Detection is generic: every off-origin `<script src>`,
  `<iframe src>` and `<form action>` is a candidate; `scripts/providers.json` only names known providers and lists
  hosts to ignore (analytics, fonts, CDNs). Unknown iframe / form-action hosts are reported as `unclassified`; unknown
  script hosts stay in `survey.json` only. New `externalEmbeds` field and one risk line ("still work statically,
  re-test after go-live"). Forms posting to an off-origin `action` are no longer reported as "needs a replacement".
- Feature: survey adds a WPBakery (`js_composer`) risk: check stretched rows, waypoints and tabs visually; `vc_grid`
  loads through `admin-ajax.php` and cannot work statically.
- Fix: export kept only `lang` and the body `class`, so `<html dir="rtl">`, `<html class="no-js">` and `<body data-*>`
  were lost (RTL sites changed layout). Every `<html>` and `<body>` attribute is now stored in the page frontmatter
  (`htmlAttrs`, `bodyAttrs`) and spread in `Page.astro`. Test: `tests/attrs.test.mjs`.
- Feature: survey detects plugins beyond the homepage. It now samples a recent post, up to 3 keyword pages
  (contact/quiz/shop/cart…) and one URL per custom post type, and runs asset, `<form>`, comment-form and
  `admin-ajax.php` / custom `/wp-json/` route detection on every sampled page. `has()` reads one signal list built from
  asset slugs, REST `namespaces`, post-type slugs and sitemap file names. New risks: Quiz Survey Master, Formidable,
  Forminator, Everest Forms, JetFormBuilder, Happy Forms, EDD, LMS plugins, Events Calendar, cache/optimizer plugins,
  Redirection, comment forms and AJAX endpoints. `survey.json` keeps all old fields and adds `pluginSignals`,
  `sampledPages` and `dynamicEndpoints`.
- Fix: shell extraction `normalize()` rewrote `post-<n>`, `term-<n>`, `postid-<n>`, `page-id-<n>` etc. to `…-0` anywhere in
  header/footer HTML, corrupting hrefs and image URLs (`/tag/post-2024/` -> `/tag/post-0/`). The zeroing now applies
  only inside `class="…"` values. WordPress class handling is now token-based (`normClass`): page-id tokens
  (`postid-`, `page-id-`, `parent-pageid-`, `post-`, `term-`, `category-`, `tag-`, `author-`, `attachmentid-`) are zeroed in the
  shell; when comparing pages, item ids (`menu-item-`, `page-item-`, `cat-item-`, `wp-image-`…) and page-state classes
  (`logged-in`, `hentry`, `status-*`, `paged-*`…) are also ignored. `current-menu-*`/`current_page_*`/`current-cat*`
  state classes are dropped only from class values, no longer from text or URLs.
- Fix: documented minimum Node (22.12) was below what the pinned Astro 7.4.12 requires (>=22.23.4), so `run.sh`
  crawled and exported, then died at `astro build`. README, SKILL.md and both `engines` fields now say 22.23.4,
  and `run.sh` checks the running Node against the template's `engines` before the survey starts.

## 0.4.0 — 2026-12-16
- Fix: asset URLs were cut at a U+202F narrow no-break space (and other Unicode spaces) because the collector and
  verify used `\s`, which matches them. macOS screenshot uploads ("… at 5.30.58<U+202F>PM.png") were never
  downloaded and showed as a broken favicon/icon on every page. Both now terminate URLs on ASCII whitespace only.
  Broken-link reports also de-duplicate the page list (one entry per page, not per occurrence). (#21)
- Fix: root files are migrated. `export.mjs` now copies `/robots.txt` (keeping the crawl rules, repointing any
  `Sitemap:` line at the new `/sitemap.xml`), `/favicon.ico`, `/ads.txt`, `/app-ads.txt` and
  `/.well-known/security.txt` when the old site serves them, into `public/`, and lists them in `export.json`
  (`rootFiles`). Previously `robots.txt` was only read for its `Sitemap:` lines, so the owner's `Disallow` rules
  and the favicon 404'd after go-live. (#22)
- Fix: `ASSET_EXT` now includes `.webmanifest`, `.lottie`, `.mov`, `.m4v`, `.ogv`, `.flac`, `.vtt`, `.glb`,
  `.gltf`, so these are downloaded instead of 404ing. (#35)
- Fix: HTML comments are stripped before scanning for assets and links, so a commented-out `<script src>` /
  `<link>` is no longer downloaded as a (missing) asset or reported as a broken link on every page. (#45)
- Fix: compare diffed only the top 5000 px and ignored height differences, so a page whose break sat below the
  fold (silkcommerce.com: HubSpot forms under the footer, pages 500–670 px taller) scored 0%. The whole page is
  now captured and diffed in chunks (the composite PNG still shows the top 5000 px), and a `heightMismatch` (px)
  is flagged on every pair whose heights differ by more than max(50 px, 1%); `run.sh`'s summary prints
  `heightMismatches` and the per-page Δ. (#48)
- Fix: compare never triggered "delay JS until interaction" plugins (WP Rocket Delay JS, Perfmatters, …), so both
  sides were screenshotted before any JS ran and sliders/heroes were never actually compared. `shot()` now fires
  mouse-move, wheel, touchstart and keydown, then waits for network idle. (#43)
- Fix: a Cloudflare bot-challenge page (or any HTTP ≥ 400) on either side was screenshotted and diffed as if it
  were the real page, producing 33–79% phantom diffs. The `goto` response is now checked (status,
  `cf-mitigated: challenge` header, challenge title/markup via the new `challengePage()` in `lib/util.mjs`);
  such pairs are reported as `blocked: …`, left out of the average and counted in the summary. (#33)
- Fix: lazy-loaded images (Smush, lazysizes) were often still blank in the screenshots, inflating diffs at
  random; compare now waits until every `img` is complete (bounded at 8 s) after the scroll pass. (#13)
- Fix: a subdirectory URL without a trailing slash (`https://example.com/blog`) was treated as the site root, so
  `basePath` was `/` and the export was not limited to `/blog/`. `survey.mjs` now records the final (redirected)
  homepage URL as `home`, and `export.mjs` derives `basePath` from it via the new `basePathOf()` in `lib/util.mjs`
  (strips only a file-like last segment, always ends with `/`). Re-run `survey.mjs` on old workspaces. (#29, #32)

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
