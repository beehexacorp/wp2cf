# wp2cf — WordPress → Cloudflare, by your AI agent

`wp2cf` stands for WP (WordPress) to CF (Cloudflare).

An [Agent Skill](https://agentskills.io) that moves a WordPress website to a **static Astro site on Cloudflare
Workers**. It keeps every URL and the same look, and checks both before anything goes live.

Give your agent a URL. It surveys the site, exports everything, builds the static site, checks that every old URL
still works, compares screenshots of the old and new site, fixes what differs, and deploys a private preview.
Going live waits for your OK.

```
/wp2cf https://your-wordpress-site.com          # sample: 3 pages + preview, in ~2 minutes
/wp2cf https://your-wordpress-site.com --full   # the whole site
```

Every run starts as a **sample**: the homepage, one content page and one listing page are migrated and deployed
to a preview URL, so the owner can see the result in a couple of minutes. Links to pages that were not migrated
go to the live site. Run `--full` when the owner is happy.

No WordPress admin login, SSH or database dump needed: only the public site.

![Original WordPress site next to its static copy on Cloudflare Workers](docs/images/before-after.png)

*A demo WordPress site and the static copy wp2cf made from it: 3 sample pages, 100% URL coverage, 0 broken internal links.*

[Watch the 100-second demo](docs/demo-video/wp2cf-demo.mp4): a screen recording of a real run on the local demo site, with the WordPress site before and the static copy after.

## Try it on a site you can throw away

No WordPress site at hand, or not ready to point a tool at a real one? [`examples/demo-wordpress/`](examples/demo-wordpress/)
starts a local demo WordPress in Docker (12 posts, 4 pages) so you can see the whole run, offline and with no Cloudflare account:

```bash
cd examples/demo-wordpress && docker compose up -d db wordpress && sleep 30 && ./seed.sh && cd ../..
WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089
```

Open `wp2cf-sites/127.0.0.1/migration/compare/` for the old, new and diff screenshots, and `migration/verify.json` for URL coverage.
On our demo (wp2cf 0.4.0) the visual difference was 2-3% on desktop and 7-11% on mobile for the 3 sample pages, 5.7% on average,
with 100% URL coverage and 0 broken internal links. Most of the difference is small vertical offsets of text blocks, visible in the diff image;
the 0.45% average in the table below is the larger 216-page benchmark.

## Why

- **No more WordPress hosting, updates, plugin patches or hacked installs.** What is left is static files on
  Cloudflare's edge, which is free for most sites.
- **SEO stays where it was.** Every page, image and file keeps its exact URL. Redirects seen while crawling are kept,
  and so are the original `<title>`, meta description, canonical, Open Graph and JSON-LD tags. A new
  `sitemap.xml` is generated.
- **Same look with no redesign.** The original theme CSS is reused and theme chrome is extracted automatically.
  The visual diff shows what still differs.
- **The agent proves its work.** It reports URL coverage (target 100%), broken links and pixel differences per
  page, and the preview is noindex.

## Results

| Test site | Pages | URL coverage | Avg visual difference |
|---|---|---|---|
| wordpressfoundation.org (block theme, Jetpack) | 216 | 100% | 0.45% (24 screenshots, desktop + mobile) |

## Install

**Claude Code** (plugin):

```
/plugin marketplace add beehexacorp/wp2cf
/plugin install wp2cf@wp2cf
```

**Any agent that supports Agent Skills** (Claude Code, Claude.ai with code execution, others): copy
`skills/wp2cf/` into your skills folder, e.g.

```bash
git clone https://github.com/beehexacorp/wp2cf
cp -r wp2cf/skills/wp2cf ~/.claude/skills/wp2cf
```

**Without an agent**, the scripts run on their own:

```bash
bash skills/wp2cf/scripts/run.sh https://your-wordpress-site.com
```

Optional config `~/.config/wp2cf/env` (sourced by the scripts):

```bash
CLOUDFLARE_API_TOKEN=<token>             # Workers Scripts Edit (+ Workers Routes / DNS Edit on the preview zone)
CLOUDFLARE_ACCOUNT_ID=<account id>
WP2CF_PREVIEW_ZONE=previews.example.net  # previews at https://<site-slug>.previews.example.net
WP2CF_WORKSPACE=$HOME/wp2cf-sites
```

Requirements: Node.js 22.23.4+, npm, bash, curl. Playwright + Chromium are installed on first use for screenshots
(skip with `WP2CF_NO_COMPARE=1`). To deploy you need a Cloudflare account: run `npx wrangler login`, or set
`CLOUDFLARE_API_TOKEN` (plus `CLOUDFLARE_ACCOUNT_ID` if the token can see several accounts).

Behind a proxy: `run.sh` and `deploy.sh` follow `HTTPS_PROXY` / `HTTP_PROXY` (they set `NODE_USE_ENV_PROXY=1`, which
needs Node.js 22.21+). When you run a script on its own, set `NODE_USE_ENV_PROXY=1` yourself.

## What happens

| Step | Script | Output |
|---|---|---|
| 1. Survey | `survey.mjs` | REST API, post types and counts, theme/plugins, sitemaps, risks (forms, WooCommerce, search…) |
| 2. Export | `export.mjs` | every URL crawled; content files with metadata + SEO tags; theme shells; CSS/JS fragments; all assets at the same paths |
| 3. Scaffold | `scaffold.mjs` | Astro project, `wrangler.jsonc`, `_redirects`, `_headers` |
| 4. Build + verify | `verify.mjs` | URL coverage, broken internal links, Workers limits (20k files, 25 MB/file) |
| 5. Visual compare | `compare.mjs` | old vs new screenshots (desktop + mobile), diff %, side-by-side images |
| 6. Fix | your agent | it looks at the worst screenshots and fixes templates, scripts or assets |
| 7. Preview | `deploy.sh … preview` | `<name>-preview.<you>.workers.dev`, noindex |
| 8. Go live | `deploy.sh … production` | only after you approve; custom domain on your Cloudflare zone |

### How pages are split

Each old URL becomes `content/pages/<path>.html`: frontmatter (title, dates, categories, tags, author, SEO tags,
references to its shell and fragments) + the page's main content HTML.

- **Shell**: the theme chrome around the content (header, sidebar, footer). For each template, wp2cf diffs three
  pages and takes the smallest element that contains all the differences as the content area. Shells are shared
  by all pages that use them.
- **Fragments**: stylesheets and scripts, deduplicated. Scripts that cannot work on a static site are dropped
  (comment forms, captchas, contact-form plugins, emoji, stats).
- **Assets**: uploads, theme and plugin files, fonts and anything referenced from CSS, downloaded to the same paths.

Content stays editable: change a file in `content/pages/` and rebuild.

## Known Limits

wp2cf exports the public HTML it can fetch. It does not copy the WordPress database, PHP, admin area or
private content. Check the crawl report against your sitemap before switching domains. A sample export
covers only the selected pages.

- **Dynamic content.** Blog, category and tag pages are snapshots. Update them when adding posts.
  Test menus, filters, galleries and “load more” buttons on the preview. Features that call WordPress
  AJAX or REST endpoints need a replacement before you turn off the origin.
- **Search and comments.** Each Astro build generates a Pagefind index. Local WordPress search forms
  and homepage links like `/?s=hello` open `/wp2cf-search/`. Test with `npm run build && npx astro preview`.
  Search covers exported content only. WordPress filters and AJAX suggestions need separate work.
  For existing workspaces, merge the template changes to `package.json`, `astro.config.mjs`,
  `src/lib/Page.astro` and `src/pages/wp2cf-search.astro` before re-exporting. Scaffold preserves existing files.
  Comments in the exported HTML remain visible. Accepting new comments
  requires a separate service.
- **Accounts and commerce.** Logins, memberships, carts and checkout need a live backend.
- **Query URLs.** The export can map discovered content queries to static paths. Browser redirects
  for known aliases require JavaScript. Test old shortlinks such as `?p=123` separately.
  Unresolved content queries fail verification on a full export.
- **Asset limits.** `verify.mjs` fails above 20,000 files or if any file exceeds 25 MiB.
  Move large assets to R2 or another host and update their URLs before rebuilding.

### Contact forms

Simple Gravity Forms, Contact Form 7, WPForms, Elementor and plain HTML forms can submit to a Worker.
Choose Cloudflare Email Service (default), a webhook or Telegram. For email, set `WP2CF_FORMS_TO` and
`WP2CF_FORMS_FROM` (for example in `~/.config/wp2cf/env`). Settings in `forms.local.json` take precedence.

Review `migration/forms.json` for partial or unsupported conversions, including conditional logic,
multi-step forms, file uploads and payments. Fix each issue or acknowledge it with a reason to pass
verification. Acknowledging an issue leaves the limitation in place. Test delivery and spam protection
on the preview before going live.

## Use responsibly

Only migrate sites you own or are authorised to migrate. The crawler identifies itself as `wp2cf-migrator`. Use
`--concurrency 2` on small hosts.

## Roadmap

- Listing generator for blog home, category and tag pages, so new posts appear automatically
- Optional Markdown bodies for simple post content
- R2 offload for large media libraries

Contributions are welcome. Open an issue with the URL of a public WordPress site that does not migrate well.

## Read more on beehexa.com

- [We Moved a 216-Page WordPress Site to Static: Full Results](https://www.beehexa.com/blog/wordpress-to-static-benchmark/), the benchmark behind the numbers
- [Convert WordPress to a Static Site: 4 Methods Compared](https://www.beehexa.com/blog/wordpress-to-static-site/)
- [How to Migrate a WordPress Site to a New Host, or to a Static Site](https://www.beehexa.com/blog/migrate-wordpress-site/)
- [About this edition and the other wp2cf editions](https://www.beehexa.com/resources/open-source/wp2cf-skill/)

## License

MIT © Beehexa Corp
