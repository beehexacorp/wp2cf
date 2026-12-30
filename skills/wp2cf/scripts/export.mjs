#!/usr/bin/env node
// Step 2 — export. Usage: export.mjs --out <workspace> [--sample] [--max-pages 5000] [--max-paginate N] [--concurrency 6] [--no-crawl] [--no-browser]
// --sample: only 3 pages (homepage, one content page, one listing page) — a quick demo of the migrated site.
// REST metadata (posts/pages/CPTs, terms, authors, media) + crawl of every public URL. Each URL becomes
// content/<path>.html = frontmatter (metadata, SEO head, shell + fragment ids) + the page's main content HTML.
// Theme chrome (header/sidebar/footer) is deduplicated into content/_data/shells.json, CSS/JS into fragments.json.
// All same-site assets (uploads, theme CSS/JS/fonts) are downloaded into public/ at their original paths.
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { args, basePathOf, get, getJSON, log, readJSON, writeJSON, writeFile, workspace, sitePath, queryPath, relativize, denitro, frontmatter, hash, pool, kindOf, shouldDropScript, rendersInPlace, wordPressOnly, spamProtection, decodeCfEmails, spamWhy, restRecordPath, isPrivateType, sampleLinksToOrigin, isSampleRun, HEAD_KEEP_META, SLOT_MARK, lcaPath, splitSlots } from '../lib/util.mjs';
import { Assets, MAX_FILE } from '../lib/assets.mjs';
import { captureRuntimeAssets } from '../lib/runtime.mjs';
import { analyzeForm, applyConversion, FormRegistry, FORM_SCRIPT } from '../lib/forms.mjs';

const a = args();
if (!a.out) { console.error('usage: export.mjs --out <dir>'); process.exit(2); }
const ws = workspace(a.out);
const survey = readJSON(ws.survey);
if (!survey) { console.error('run survey.mjs first'); process.exit(1); }
const MAX = Number(a['max-pages'] || 5000);
const CONC = Number(a.concurrency || 6);
// --max-paginate N: do not follow /page/N/ above N (0 = off). Some themes (Houzez agency/agent pages) answer 200 for ANY page number
// with a "next" link, which makes the crawl endless; the skipped pages redirect to their base page.
const MAX_PAGINATE = Number(a['max-paginate'] || 0);
const PAGINATED = /^(.*\/)page\/(\d+)\/?$/;
const { origin } = survey;
const hosts = new Set(survey.hosts);
const basePath = basePathOf(survey.home || survey.input);
const crawlFile = path.join(ws.root, 'migration/crawl.json');
let crawl = a['no-crawl'] ? readJSON(crawlFile) : null;
const SAMPLE = isSampleRun(a, crawl);
const formRegistry = new FormRegistry();
const assets = new Assets({ origin, hosts, publicDir: ws.public, concurrency: 8, basePath });

// ---------- 1. REST metadata ----------
const restUrl = (route, q = '') => {
  if (!survey.rest) return null;
  if (survey.rest.includes('rest_route=')) return `${origin}/?rest_route=${route}${q ? '&' + q : ''}`;
  return `${survey.rest.replace(/\/$/, '')}${route}${q ? '?' + q : ''}`;
};
async function all(route, fields) {
  const out = [];
  for (let page = 1; page < 1000; page++) {
    let res;
    try { res = await getJSON(restUrl(route, `per_page=100&page=${page}${fields ? `&_fields=${fields}` : ''}`)); }
    catch (e) { if (e.status === 400 || page > 1) break; log(`REST ${route}: ${e.message}`); break; }
    out.push(...res.data);
    const pages = Number(res.headers.get('x-wp-totalpages') || 1);
    if (page >= pages || !res.data.length) break;
  }
  return out;
}

const meta = new Map(); // path -> REST record
const terms = { categories: [], tags: [], authors: [] };
const mediaById = new Map();
const itemFields = 'id,type,date,date_gmt,modified,modified_gmt,slug,status,link,title,excerpt,author,featured_media,categories,tags,parent,menu_order,template,comment_status';
const one = async (route, q) => { try { return (await getJSON(restUrl(route, q))).data; } catch { return []; } };
const addMeta = (items, rest_base) => { for (const it of items) { const p = restRecordPath(it.link, origin, hosts); if (p && !(meta.has(p) && meta.get(p).type !== it.type)) meta.set(p, { ...it, rest_base }); } };
const addMedia = (list) => { for (const m of list) { mediaById.set(m.id, { src: sitePath(m.source_url, origin, hosts) || m.source_url, alt: m.alt_text }); assets.collect(JSON.stringify(m), origin); } };
if (survey.rest && !SAMPLE) {
  const types = survey.types.filter((t) => typeof survey.counts[t.rest_base] === 'number' && survey.counts[t.rest_base] > 0 && !isPrivateType(t.slug));
  const inSitemap = new Set(survey.sitemapPaths || []);
  for (const t of types) {
    const items = await all(`/wp/v2/${t.rest_base}`, itemFields);
    // a custom type none of whose records is in the sitemap is internal (client_logos, banner_slider: their links answer 500)
    if (!['post', 'page'].includes(t.slug) && inSitemap.size && !items.some((it) => inSitemap.has(restRecordPath(it.link, origin, hosts)))) { log(`REST ${t.rest_base}: ${items.length} skipped (not in the sitemap, not a public type)`); continue; }
    log(`REST ${t.rest_base}: ${items.length}`);
    addMeta(items, t.rest_base);
  }
  terms.categories = await all('/wp/v2/categories', 'id,name,slug,description,parent,count,link');
  terms.tags = await all('/wp/v2/tags', 'id,name,slug,description,count,link');
  terms.authors = await all('/wp/v2/users', 'id,name,slug,description,link');
  addMedia(await all('/wp/v2/media', 'id,source_url,alt_text,media_details')); // every generated size, so srcset/lightbox links keep working
  log(`REST terms: ${terms.categories.length} categories, ${terms.tags.length} tags, ${terms.authors.length} authors, ${mediaById.size} media`);
} else if (survey.rest) {
  // sample: just enough metadata to pick pages and fill their frontmatter
  addMeta(await one('/wp/v2/posts', `per_page=2&_fields=${itemFields}`), 'posts');
  if (!meta.size) addMeta((await one('/wp/v2/pages', `per_page=5&_fields=${itemFields}`)).filter((x) => sitePath(x.link, origin, hosts) !== basePath).slice(0, 2), 'pages');
  terms.categories = (await one('/wp/v2/categories', 'per_page=100&orderby=count&order=desc&_fields=id,name,slug,description,parent,count,link')).filter((c) => c.count > 0);
  const ids = (k) => [...new Set([...meta.values()].flatMap((m) => [].concat(m[k] || [])))].filter(Boolean).join(',');
  if (ids('tags')) terms.tags = await one('/wp/v2/tags', `include=${ids('tags')}&_fields=id,name,slug,description,count,link`);
  if (ids('author')) terms.authors = await one('/wp/v2/users', `include=${ids('author')}&_fields=id,name,slug,description,link`);
  if (ids('featured_media')) addMedia(await one('/wp/v2/media', `include=${ids('featured_media')}&_fields=id,source_url,alt_text,media_details`));
}

// ---------- 2. Crawl (raw HTML kept in migration/raw → rerun later steps with --no-crawl) ----------
if (!crawl) {
  const SKIP = /^\/(wp-admin|wp-login\.php|wp-json|xmlrpc\.php|wp-cron\.php|wp-signup\.php|wp-activate\.php|cgi-bin)|\/(feed|trackback)\/?$|\/amp\/?$/;
  const queue = [];
  const seen = new Set();
  let truncated = 0;
  const skippedPaginate = [];
  const enqueue = (p) => {
    if (!p || seen.has(p)) return;
    if (!p.startsWith(basePath) || SKIP.test(p) || assets.isAsset(p)) return;
    if (MAX_PAGINATE) {
      const m = PAGINATED.exec(p);
      if (m && Number(m[2]) > MAX_PAGINATE) { seen.add(p); skippedPaginate.push([p, m[1]]); return; }
    }
    if (seen.size >= MAX) { truncated++; return; }
    seen.add(p); queue.push(p);
  };
  // query-string URLs that select content (Query Loop pagination ?query-9-page=2, ?paged=2, ?page_id=5 …):
  // crawled at their original URL, stored under a static path (crawl.queries: static path -> old URL)
  const queries = {};
  const enqueueQuery = (q) => {
    if (!q || seen.has(q.to) || !q.base.startsWith(basePath) || SKIP.test(q.base)) return;
    queries[q.to] = q.from;
    enqueue(q.to);
  };
  crawl = { pages: {}, queries, aliases: {}, redirects: [], failures: [] };
  if (SAMPLE) {
    // targets = homepage + one content page + one listing page; references = one more page of the same
    // templates, fetched only so the theme shell can be found by diffing (they are not exported)
    const isListing = (p) => /\/(category|tag|author)\/|\/page\/\d+\/?$/.test(p);
    const content = [...meta.keys()].filter((p) => p !== basePath);
    const fromSitemap = (survey.sitemapPaths || []).filter((p) => p !== basePath && p.startsWith(basePath));
    const contentPicks = (content.length ? content : fromSitemap.filter((p) => !isListing(p))).slice(0, 2);
    const catLinks = terms.categories.map((c) => sitePath(c.link, origin, hosts)).filter(Boolean);
    let listingPicks = (catLinks.length ? catLinks : fromSitemap.filter(isListing)).slice(0, 2);
    if (!listingPicks.length) {
      // no REST terms and no taxonomy sitemap (syde.com: REST blocked, Yoast sitemaps for posts/pages only):
      // take a listing linked from the homepage or the content page — a category/tag/author archive first,
      // else the posts page under a usual name (/blog/, /news/, …)
      const POSTS_PAGE = /^\/(blogs?|news|articles|insights|journal|posts|stories|updates|magazine)\/?$/i;
      const linked = [];
      for (const p of [basePath, contentPicks[0]].filter(Boolean)) {
        let html = '';
        try { const res = await get(new URL(encodeURI(p), origin).href, { tries: 2 }); if (res.ok) html = await res.text(); } catch {}
        for (const m of html.matchAll(/href=["']([^"'#?]+)["']/g)) {
          const l = sitePath(m[1].replace(/&amp;/g, '&'), origin, hosts);
          if (l && l.startsWith(basePath) && l !== basePath && !assets.isAsset(l) && !SKIP.test(l)) linked.push(l.endsWith('/') || /\.\w+$/.test(l) ? l : `${l}/`);
        }
      }
      const found = [...new Set(linked)].filter((l) => !contentPicks.includes(l));
      listingPicks = [...found.filter(isListing), ...found.filter((l) => POSTS_PAGE.test(l.slice(basePath.length - 1)))].slice(0, 2);
    }
    if (!listingPicks.length && contentPicks.length) listingPicks.push(`${basePath}page/2/`);
    crawl.sample = { targets: [basePath, contentPicks[0], listingPicks[0]].filter(Boolean), references: [contentPicks[1], listingPicks[1]].filter(Boolean) };
    log(`sample: ${crawl.sample.targets.join(' , ')} (refs: ${crawl.sample.references.join(' , ') || 'none'})`);
    for (const p of [...crawl.sample.targets, ...crawl.sample.references]) enqueue(p);
  } else {
    enqueue(basePath);
    // With a small --max-pages the first URLs queued are the ones exported, so take them round-robin across content types
    // (pages, properties, agencies, categories, …) instead of all pages first: a capped run then still covers every template.
    const groups = {};
    for (const [p, m] of meta) (groups[m.rest_base] ||= []).push(p);
    const termGroups = { categories: terms.categories, tags: terms.tags, authors: terms.authors };
    for (const [k, list] of Object.entries(termGroups)) groups[`term:${k}`] = list.map((t) => sitePath(t.link, origin, hosts));
    const lists = Object.values(groups);
    for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) enqueue(l[i]);
    for (const p of survey.sitemapPaths || []) enqueue(p);
    for (const u of survey.sitemapQueries || []) enqueueQuery(queryPath(u, origin, hosts));
  }
  fs.mkdirSync(ws.raw, { recursive: true });
  let done = 0, nitroBypassed = 0;
  const work = async (p) => {
    const old = queries[p] || p; // the URL as the old site knows it
    const url = new URL(encodeURI(old), origin).href;
    let res;
    try { res = await get(url, { tries: 3 }); } catch (e) { crawl.failures.push([old, e.redirectLoop ? 'redirect-loop' : 'error']); return; }
    const finalPath = sitePath(res.url, origin, hosts);
    const finalQ = queryPath(res.url, origin, hosts);
    const finalOld = finalQ ? finalQ.from : finalPath;
    if (finalOld !== old) { // e.g. ?p=12 → /hello-world/ on a site with pretty permalinks
      crawl.redirects.push([old, finalOld || res.url, 301]);
      if (finalQ) enqueueQuery(finalQ); else enqueue(finalPath);
      return;
    }
    if (!res.ok) { crawl.failures.push([old, res.status]); return; }
    if (!/text\/html/.test(res.headers.get('content-type') || '')) return;
    let html = await res.text();
    // NitroPack serves a rewritten page (lazy media, delayed scripts, device-specific CSS); ?nonitro=1 returns the original WordPress page
    if (/\bNPRL\b|nitrocdn\.com/.test(html)) {
      try {
        const u = new URL(res.url); u.searchParams.set('nonitro', '1');
        const plain = await get(u.href, { tries: 2 });
        const ph = plain.ok && /text\/html/.test(plain.headers.get('content-type') || '') ? await plain.text() : '';
        if (ph && !/\bNPRL\b/.test(ph)) { html = ph; nitroBypassed++; }
      } catch { /* keep the optimized page; denitro() cleans it up */ }
    }
    const file = `${hash(p)}.html`;
    fs.writeFileSync(path.join(ws.raw, file), html);
    crawl.pages[p] = file;
    if (!SAMPLE) for (const m of html.matchAll(/(?:href|src)=["']([^"'#]+)[^"']*["']/g)) { // links + iframes (WP post embeds)
      const raw = m[1].replace(/&amp;/g, '&');
      if (!raw.includes('?')) enqueue(sitePath(raw, url, hosts));
      else { const q = queryPath(raw, url, hosts); if (q) enqueueQuery(q); else enqueue(sitePath(raw, url, hosts)); }
    }
    if (++done % 50 === 0) log(`crawled ${done}, queued ${queue.length}, seen ${seen.size}`);
  };
  while (queue.length) await pool(queue.splice(0, queue.length), CONC, work);
  if (nitroBypassed) log(`NitroPack detected: fetched ${nitroBypassed} page(s) with ?nonitro=1 (original WordPress HTML, no lazy-load/delayed-script rewriting)`);
  // a query the old site ignored (same main content as its base page) is not a page of its own:
  // keep it as an alias of the base page — a static host serves the base page for it anyway
  const mainText = (file) => { const $ = cheerio.load(fs.readFileSync(path.join(ws.raw, file), 'utf8')); $('script, style, noscript, form').remove(); return $('body').text().replace(/\s+/g, ' ').trim(); };
  for (const [to, from] of Object.entries(queries)) {
    const b = from.split('?')[0];
    if (!crawl.pages[to]) continue;
    if (crawl.pages[b] && mainText(crawl.pages[to]) === mainText(crawl.pages[b])) {
      crawl.aliases[from] = b; delete crawl.pages[to]; delete queries[to];
    }
  }
  for (const to of Object.keys(queries)) if (!crawl.pages[to]) delete queries[to];
  crawl.truncated = truncated;
  if (skippedPaginate.length) {
    for (const [p, base] of skippedPaginate) crawl.redirects.push([p, base, 301]);
    log(`--max-paginate ${MAX_PAGINATE}: ${skippedPaginate.length} deeper /page/N/ URLs not crawled, redirected to their base page`);
  }
  if (truncated) log(`WARNING: crawl stopped at --max-pages ${MAX}: ${truncated} more URLs were found and NOT exported — rerun with a higher --max-pages`);
  writeJSON(crawlFile, crawl);
}
const pagePaths = Object.keys(crawl.pages);
log(`crawl: ${pagePaths.length} pages (${Object.keys(crawl.queries || {}).length} from query URLs), ${crawl.redirects.length} redirects, ${crawl.failures.length} failures`);

// ---------- 3. Split every page into: head/foot fragments, theme shell, editable content ----------
const shells = {};     // id -> {before, after, sample}
const fragments = {};  // id -> html
// WordPress "where am I" state classes (menus, page lists, category lists) — differ per page, never part of the shell
const NAV_STATE_CLASS = /^(current[-_](menu|page|post|cat|category|tag)[-_a-z]*|aria-current)$/;
const SEO_SEL = 'head title, head meta[name=description], head meta[name=robots], head meta[name^="twitter:"], head meta[property^="og:"], head meta[property^="article:"], head link[rel=canonical], head link[rel=alternate][hreflang], head link[rel=prev], head link[rel=next], script[type="application/ld+json"]';
const HEAD_KEEP = 'link[rel=stylesheet], link[rel=preload], link[rel=preconnect], link[rel=dns-prefetch], link[rel=icon], link[rel="shortcut icon"], link[rel=apple-touch-icon], link[rel=modulepreload], style, script, noscript, meta[name=viewport], meta[name=theme-color], ' + HEAD_KEEP_META;
// query-string URLs → where they live on the static site (own page, base page, or redirect target)
const queryOld = crawl.queries || {}; // static path -> old URL
const queryTarget = new Map();
for (const [to, from] of Object.entries(queryOld)) queryTarget.set(from, to);
for (const [from, b] of Object.entries(crawl.aliases || {})) queryTarget.set(from, b);
for (const [from, to] of crawl.redirects) if (from.includes('?') && to.startsWith('/')) queryTarget.set(from, to);
const resolveQuery = (from) => { let t = queryTarget.get(from); if (t && t.includes('?')) t = queryTarget.get(t); return t && !t.includes('?') ? t : null; };
const readRaw = (p) => assets.rewriteConcat(denitro(fs.readFileSync(path.join(ws.raw, crawl.pages[p]), 'utf8')), new URL(encodeURI(queryOld[p] || p), origin).href);
const textOf = (h) => cheerio.load(h || '').text().replace(/\s+/g, ' ').trim();
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function frag(html) {
  const h = relativize(html, hosts).trim();
  if (!h) return null;
  const id = hash(h);
  fragments[id] ??= h;
  assets.collect(h);
  return id;
}

/** Parse + clean one page; pull SEO tags and CSS/JS out of the DOM. Deterministic (same input → same DOM). */
const wpOnly = new Map(); // things that need WordPress, reported as warnings
const warn = (w, p) => { const k = `${w.name}: ${w.why}: ${w.removed}`; if (!wpOnly.has(k)) wpOnly.set(k, { ...w, pages: new Set() }); wpOnly.get(k).pages.add(p); };
function prepare(p) {
  const $ = cheerio.load(readRaw(p));
  $('#wpadminbar, link[rel=EditURI], link[rel=wlwmanifest], link[rel=pingback], link[rel=shortlink], link[rel="https://api.w.org/"], link[rel=profile], meta[name=generator], link[type="application/json+oembed"], link[type="text/xml+oembed"], link[rel=alternate][type="application/rss+xml"], link[rel=alternate][type="application/atom+xml"]').remove();
  if (decodeCfEmails($)) warn({ name: 'Cloudflare email protection', why: 'addresses decoded into plain HTML (bots can read them unless email obfuscation is on for the new zone)' }, p);
  const forms = [];
  const scriptSrcs = $('script').toArray().map((el) => $(el).attr('src') || $(el).attr('data-rocket-src') || '');
  let convertedHere = false;
  const scriptText = $('script').toArray().map((x) => $(x).html() || '').join('\n');
  $('form').each((_, f) => {
    const $f = $(f);
    const kind = $f.is('.search-form, [role=search]') || $f.find('input[name=s]').length ? 'search' : $f.is('.comment-form, #commentform') ? 'comment' : 'form';
    if (kind === 'search') {
      const input = $f.find('input[name=s]').first();
      if (input.length && (!$f.attr('action') || sitePath($f.attr('action'), origin, hosts) !== null)) {
        $f.attr({ method: 'get', action: '/wp2cf-search/' });
      }
    }
    if (kind === 'comment') { const r = $f.closest('#respond, .comment-respond'); (r.length ? r : $f).remove(); return; }
    let res;
    if (kind === 'form') { // before the hidden inputs go: adapters read form ids from them, and Akismet's marker is one of them
      const spam = spamProtection($.html(f), scriptSrcs);
      res = analyzeForm($, $f, { hosts, scriptText });
      formRegistry.add(res, p);
      for (const name of spam) warn({ name: `${name} spam protection`, why: spamWhy(res.status) }, p);
      if (res.status === 'converted' || res.status === 'partial') { applyConversion($, $f, res); convertedHere = true; }
    }
    if (kind !== 'search') $f.find('input[type=hidden]:not([data-wp2cf-keep])').remove(); // nonces/post ids: useless statically, break dedupe
    forms.push(`${kind}:${($f.attr('id') || $f.attr('class') || $f.attr('action') || '').slice(0, 60)}`);
    $f.attr('data-wp2cf-form', kind);
  });
  if (convertedHere) $('body').append(`<script src="${FORM_SCRIPT}" defer></script>`);
  // links like ?query-9-page=2 would serve the base page on a static host → point them at the exported page
  const pageUrl = new URL(encodeURI(queryOld[p] || p), origin).href;
  $('a[href*="?"]').each((_, el) => {
    const href = $(el).attr('href');
    const q = queryPath(href.replace(/&amp;/g, '&'), pageUrl, hosts);
    const t = q && resolveQuery(q.from);
    if (t) $(el).attr('href', t + new URL(href, pageUrl).hash);
  });
  $('[data-nonce], [data-wp-nonce]').removeAttr('data-nonce').removeAttr('data-wp-nonce');
  const seo = $(SEO_SEL).toArray().map((el) => $.html(el)).join('\n');
  const title = $('head title').text().trim();
  $(SEO_SEL).remove();
  // drop by src (external) or by id + opening code (inline) — never by a word buried in a config object
  // (e.g. a theme's settings JSON mentioning "recaptcha" must survive, the theme JS needs it)
  const dropScript = (el) => {
    const $e = $(el); const script = { src: $e.attr('src'), id: $e.attr('id') || '', code: $e.html() || '' };
    if (shouldDropScript(script)) return true;
    const w = wordPressOnly({ ...script, delayedSrc: $e.attr('data-rocket-src') });
    if (w) warn(w, p);
    return !!w?.removed;
  };
  const keep = (el) => ($(el).is('script') && dropScript(el) ? null : frag($.html(el)));
  const head = $('head').children(HEAD_KEEP).toArray().map(keep).filter(Boolean);
  // scripts/styles in <body> become foot fragments (order kept); removed from the DOM so shells stay clean.
  // Exception: scripts that render at their own position stay where they are.
  const foot = [];
  $('body script, body style, body link[rel=stylesheet]').each((_, el) => {
    if ($(el).is('script[type="application/ld+json"]')) return;
    if ($(el).is('script') && !dropScript(el) && rendersInPlace({ src: $(el).attr('src'), code: $(el).html() || '' })) return;
    const id = keep(el); if (id) foot.push(id);
    $(el).remove();
  });
  // <noscript> that only holds stylesheet links (WP Rocket/Bricks async-CSS fallback): the same sheets are already foot
  // fragments, and the list differs per page, so it would split the shell
  $('body noscript').each((_, el) => { if (/^\s*(<link\b[^>]*>\s*)+$/i.test($(el).text() || $(el).html() || '')) $(el).remove(); });
  const m = meta.get(p);
  const pageTitle = (m ? textOf(m.title?.rendered) : '') || $('h1').first().text().trim() || '';
  return { $, seo, title, head, foot, forms, pageTitle, pagePath: [p, queryOld[p]], bodyClass: ($('body').attr('class') || '').replace(/\s+/g, ' ').trim(), lang: $('html').attr('lang'), htmlAttrs: attrsOf($, 'html'), bodyAttrs: attrsOf($, 'body', ['class']) };
}

/** All attributes of <html>/<body> (dir="rtl", class="no-js", data-theme…) as an object; undefined when none. */
function attrsOf($, sel, skip = []) {
  const a = { ...($(sel).attr() || {}) };
  for (const k of skip) delete a[k];
  if (a.class) a.class = a.class.replace(/\s+/g, ' ').trim();
  return Object.keys(a).length ? a : undefined;
}

// Class tokens naming the page being rendered (body_class/post_class/term/author archives): zeroed in the shell.
const PAGE_ID_CLASS = /^(postid|page-id|parent-pageid|post|term|category|tag|author|attachmentid|attachment-id|cat|taxonomy-id|archive-id)-\d+$/;
// Stable numeric ids of theme/menu/widget items: identical on every page, only ignored when comparing pages.
const ITEM_ID_CLASS = /^(menu-item|page-item|cat-item|tag-item|comment|wp-image|wp-att|widget|elementor-element|elementor|elementor-column)-\d+$/;
// Page-state classes that only exist on some pages (never in the shell, nor in comparisons)
const STATE_CLASS = /^(logged-in|admin-bar|customize-support|no-customize-support|wp-singular|paged|paged-\d+|single-paged-\d+|page-paged-\d+|archive-paged-\d+|search-results|search-no-results|error404|hentry|status-[a-z]+|sticky)$/;

/** Normalize one class="…" value. mode 'shell': only page-specific tokens zeroed. mode 'compare': also item ids and state. */
function normClass(c, mode = 'shell') {
  const out = [];
  for (const t of c.split(/\s+/).filter(Boolean)) {
    if (NAV_STATE_CLASS.test(t)) continue;
    if (mode === 'compare' && STATE_CLASS.test(t)) continue;
    if (PAGE_ID_CLASS.test(t)) out.push(t.replace(/\d+$/, '0'));
    else if (mode === 'compare' && ITEM_ID_CLASS.test(t)) out.push(t.replace(/\d+$/, '0'));
    else out.push(t);
  }
  return out.join(' ');
}

// Placeholder for "this page's own path" in a form action; Page.astro swaps in the current permalink.
const SELF_ACTION = '/__wp2cf-self__';
// pagePath: the exported path, or [path, original ?query URL] for pages that came from a query alias
const isOwnPath = (v, pagePath) => v === '' || [].concat(pagePath).some((x) => { x = x && x.replace(/^https?:\/\/[^/]+/, ''); return x && (v === x || v === x.replace(/\/$/, '') || (/^[?#&]/.test(v.slice(x.length)) && v.startsWith(x))); });

/** Undo WP Rocket LazyLoad: <img src="data:image/svg+xml…" data-lazy-src="X"><noscript><img src="X"></noscript> → <img src="X">.
 *  Pages WP Rocket has not optimized yet carry the plain <img>, so both must hash the same. */
function unlazy(html) {
  return html.replace(/<img\b[^>]*\sdata-lazy-src\s*=[^>]*>(\s*<noscript>[\s\S]*?<\/noscript>)?/gi, (whole) => {
    const tag = whole.slice(0, whole.indexOf('>') + 1); // the placeholder <img>; its <noscript> twin is dropped
    const val = (n) => { const m = tag.match(new RegExp(`\\sdata-lazy-${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')); return m && (m[1] ?? m[2]); };
    const src = val('src');
    if (!src) return whole;
    // swap values in place so the attribute order matches a page WP Rocket never touched
    let t = tag.replace(/\ssrc\s*=\s*("[^"]*"|'[^']*')/i, ` src="${src}"`);
    for (const n of ['srcset', 'sizes']) { const v = val(n); if (v) t = t.replace(new RegExp(`\\s${n}\\s*=\\s*("[^"]*"|'[^']*')`, 'i'), ` ${n}="${v}"`); }
    return t.replace(/\sdata-lazy-(src|srcset|sizes)\s*=\s*("[^"]*"|'[^']*')/gi, '');
  });
}

/** Remove page-specific noise so the same theme chrome hashes the same on every page. */
function normalize(html, title, mode = 'shell', pagePath = '', keepIds = false) {
  let n = 0;
  let out = unlazy(relativize(html, hosts)).replace(/\s+aria-current="page"/g, '')
    .replace(/\s+data-rocket-location-hash="[^"]*"/g, '')                  // WP Rocket: only on pages it has processed
    .replace(/\bid="brxe-[0-9a-f]{6}"/g, (m) => keepIds ? m : `id="brxe-${n++}"`)   // Bricks element ids: renumbered only to HASH shells; stored shells keep them (saved per-id CSS targets #brxe-xxxxxx)
    .replace(/\bgf_browser_\w+/g, 'gf_browser_chrome')                      // Gravity Forms: class follows the crawler's UA/page
    .replace(/class="([^"]*)"/g, (_, c) => `class="${normClass(c, mode)}"`);
  if (pagePath) // <form action> pointing at the page itself (Gravity Forms in header/footer): same chrome on every page
    out = out.replace(/<form\b[^>]*>/gi, (tag) => /data-wp2cf-form="search"/.test(tag) ? tag // a search form's action is the search endpoint, not the page
      : tag.replace(/(\saction=)"([^"]*)"/i, (m, a, v) => isOwnPath(v, pagePath) ? `${a}"${SELF_ACTION}"` : m));
  if (mode === 'shell') out = out.replace(/>\s+</g, (w) => (w.includes('\n') ? '>\n<' : '> <')).trimEnd(); // whitespace left where per-page nodes were removed
  if (title && title.length > 3) {
    // a menu link to this very page often has the page title as its text: that is chrome, not the title slot
    const kept = [];
    if (pagePath) out = out.replace(/(<a\b[^>]*?\shref=")([^"#?]*)("[^>]*>)([^<>]+)(?=<\/a>)/gi, (m, a, h, b, t) => (t === title || t === escHtml(title)) && isOwnPath(h, pagePath) ? `${a}${h}${b}@@WP2CF-KEEP${kept.push(t) - 1}@@` : m);
    for (const v of new Set([title, escHtml(title), escHtml(title).replace(/"/g, '&quot;'), title.replace(/'/g, '&#8217;').replace(/–/g, '&#8211;'), escHtml(title).replace(/'/g, '&#8217;').replace(/–/g, '&#8211;')]))
      out = out.split(`>${v}<`).join('><!--WP2CF-TITLE--><');
    out = out.replace(/@@WP2CF-KEEP(\d+)@@/g, (_, i) => kept[i]);
  }
  return out;
}

const elKids = ($, el) => $(el).children().toArray();
const ownText = ($, el) => $(el).contents().toArray().filter((n) => n.type === 'text').map((n) => n.data).join('').replace(/\s+/g, ' ').trim();
const attrs = (el, title, pagePath = '') => {
  const a = { ...(el.attribs || {}) };
  if (typeof a.class === 'string') a.class = normClass(a.class, 'compare');
  if (el.name === 'form' && a['data-wp2cf-form'] !== 'search' && typeof a.action === 'string' && isOwnPath(a.action, pagePath)) a.action = SELF_ACTION;
  return normalize(JSON.stringify(a), title, 'compare');
};

/** Element signature used to align children across pages: tag#id.firstClass (ids/numbers normalized). */
const sig = (el) => `${el.tagName}#${(el.attribs?.id || '').replace(/\d+/g, '0')}.${(el.attribs?.class || '').trim().split(/\s+/)[0].replace(/\d+/g, '0')}`;
/** Path step = {s: signature, n: nth child with that signature} — robust to extra/missing siblings. */
const step = ($, el) => { const s = sig(el); return { s, n: elKids($, el.parent).filter((x) => sig(x) === s).indexOf(el) }; };

/** LCS alignment of two child lists by signature → matched index pairs. */
function align(ca, cb) {
  const A = ca.map(sig), B = cb.map(sig);
  const L = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
    L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < A.length && j < B.length;) {
    if (A[i] === B[j]) { pairs.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  return pairs;
}

/** Paths (from <body>, in signature steps) where two pages differ. Unmatched extra siblings are ignored
 *  (they just produce a shell variant); a node with no alignable children counts as one difference. */
function diffPaths(A, a, B, b, pth, out) {
  const html = (S, el) => (el.tagName === 'body' ? S.$(el).html() : S.$.html(el)) || '';
  if (normalize(html(A, a), A.pageTitle, 'compare', A.pagePath) === normalize(html(B, b), B.pageTitle, 'compare', B.pagePath)) return;
  const top = pth.length === 0; // <body>: its class is stored per page, so don't let it count as a difference
  if (!top && (ownText(A.$, a) !== ownText(B.$, b) || attrs(a, A.pageTitle, A.pagePath) !== attrs(b, B.pageTitle, B.pagePath))) { out.push(pth); return; }
  const ca = elKids(A.$, a), cb = elKids(B.$, b);
  const pairs = align(ca, cb);
  if (!pairs.length) { out.push(pth); return; }
  // if most children are unmatched this node's content is page-specific
  if (!top && pairs.length < Math.max(ca.length, cb.length) / 2) { out.push(pth); return; }
  for (const [i, j] of pairs) diffPaths(A, ca[i], B, cb[j], [...pth, step(A.$, ca[i])], out);
}
const lca = lcaPath;

function mainFallback($) {
  for (const sel of ['main', '[role=main]', '#main', '#primary', '.site-main', '#content', '.content-area']) {
    const el = $(sel).first();
    if (el.length && !el.closest('header, footer, nav').length) return el[0];
  }
  return $('body')[0];
}
function nodeAt($, pth) {
  let cur = $('body')[0];
  for (const st of pth) { cur = elKids($, cur).filter((x) => sig(x) === st.s)[st.n]; if (!cur) return null; }
  return cur;
}

// group pages by template, find the content root of each template by diffing 3 spread-out samples
const TEMPLATE_CLASS = /^(home|blog|archive|category|tag|author|date|search|single|page|attachment|error404|single-[a-z-]+|page-template[\w-]*|post-type-archive[\w-]*|[\w-]*sidebar[\w-]*|elementor-template[\w-]*|elementor-page|wp-custom-logo|wp-embed-responsive)$/;
const templateKey = (cls) => cls.split(' ').filter((c) => TEMPLATE_CLASS.test(c)).sort().join(' ');
const groups = new Map();
for (const p of pagePaths) {
  const cls = (readRaw(p).match(/<body[^>]*class=["']([^"']*)["']/) || [])[1] || '';
  const k = templateKey(cls.replace(/\s+/g, ' ').trim());
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(p);
}
const rootPath = new Map(); // template key -> path or null (use fallback)
const slotPaths = new Map(); // template key -> [paths] when the content is spread over the page wrapper (multi-slot shell, #49)
const MAX_SLOTS = 4;
for (const [k, ps] of groups) {
  if (ps.length < 2) { rootPath.set(k, null); continue; }
  const picks = [...new Set([ps[0], ps[Math.floor(ps.length / 2)], ps[ps.length - 1]])];
  const S = picks.map(prepare);
  const diffs = [];
  for (let i = 1; i < S.length; i++) diffPaths(S[0], S[0].$('body')[0], S[i], S[i].$('body')[0], [], diffs);
  const single = diffs.length ? lca(diffs) : null;
  rootPath.set(k, single);
  // The differing part sits in several places under one wrapper (twentynineteen: featured image + title inside header#masthead,
  // article in #content → LCA = #page): one content root would swallow header, menu and footer into every page. Only when
  // that single root leaves a shell under 10% of the page, and splitting gives one 4x bigger (and over 20%), use one slot per branch instead.
  if (single?.length) {
    const $0 = S[0].$, len = (n) => $0.html(n).length, total = ($0('body').html() || '').length;
    const node = nodeAt($0, single), singleShell = node ? total - len(node) : total;
    const cand = singleShell < total * 0.1 && splitSlots(diffs, single.length);
    const nodes = cand && cand.map((x) => nodeAt($0, x));
    if (nodes && nodes.length > 1 && nodes.length <= MAX_SLOTS && nodes.every((n) => n && n.type === 'tag')) {
      const multiShell = total - nodes.reduce((t, n) => t + len(n), 0);
      if (multiShell > 4 * singleShell && multiShell > total * 0.2) slotPaths.set(k, cand);
    }
  }
}

const refs = new Set(crawl.sample?.references || []);
const pages = new Map();
for (const [k, ps] of groups) {
  for (const p of ps) {
    if (refs.has(p)) continue; // sample references only helped find the shell
    const P = prepare(p);
    const { $ } = P;
    const rp = rootPath.get(k);
    const sp = slotPaths.get(k);
    let slotNodes = sp && sp.map((x) => nodeAt($, x));
    if (slotNodes && !slotNodes.every((n) => n && n.type === 'tag')) slotNodes = null; // this page lacks a slot: single-root fallback
    if (slotNodes) {
      const all = $('body *').toArray();
      slotNodes.sort((x, y) => all.indexOf(x) - all.indexOf(y));
      const slots = slotNodes.map((n) => $.html(n));
      for (const n of slotNodes) $(n).replaceWith('<!--WP2CF-CONTENT-->');
      const parts = normalize($('body').html() || '', P.pageTitle, 'shell', P.pagePath).split('<!--WP2CF-CONTENT-->');
      const shellId = hash(parts.join(SLOT_MARK));
      if (!shells[shellId]) {
        const keep = normalize($('body').html() || '', P.pageTitle, 'shell', P.pagePath, true).split('<!--WP2CF-CONTENT-->'); // original element ids
        // before/after stay empty: a template that predates slots renders no chrome rather than a wrong page. main = slot that gets a body without slots (404)
        shells[shellId] = { before: '', after: '', parts: keep.length === parts.length ? keep : parts, main: slots.reduce((b, s, i) => (s.length > slots[b].length ? i : b), 0), sample: p };
        assets.collect(parts.join(''));
      }
      const body = relativize(slots.join(SLOT_MARK), hosts);
      assets.collect(body);
      pages.set(p, { ...P, body, shellId, $: undefined });
      continue;
    }
    let node = rp && rp.length ? nodeAt($, rp) : null;
    if (!node || node.type !== 'tag') node = mainFallback($);
    let body, shellId = null;
    let fullBody = false;
    if (node === $('body')[0]) {
      body = $('body').html() || '';
      fullBody = true;
    } else {
      body = $.html(node);
      $(node).replaceWith('<!--WP2CF-CONTENT-->');
      const [before, after = ''] = normalize($('body').html() || '', P.pageTitle, 'shell', P.pagePath).split('<!--WP2CF-CONTENT-->');
      shellId = hash(before + after);
      if (!shells[shellId]) {
        const [kb, ka = ''] = normalize($('body').html() || '', P.pageTitle, 'shell', P.pagePath, true).split('<!--WP2CF-CONTENT-->'); // original element ids
        shells[shellId] = { before: kb, after: ka, sample: p }; assets.collect(kb + ka);
      }
    }
    body = relativize(body, hosts);
    assets.collect(body);
    pages.set(p, { ...P, body, shellId, fullBody, $: undefined });
  }
}

// ---------- 4. Write content ----------
fs.rmSync(path.join(ws.content, 'pages'), { recursive: true, force: true });
// sample: links to pages that were not migrated go to the live site, so the demo has no dead links
const migrated = new Set([...pages.keys()].map((p) => p.replace(/\/+$/, '') || '/'));
const toOrigin = (html) => !crawl.sample ? html : sampleLinksToOrigin(html, { origin, hosts, keep: (d) => assets.isAsset(d) || migrated.has(d.replace(/\/+$/, '') || '/') });
for (const sh of Object.values(shells)) { sh.before = toOrigin(sh.before); sh.after = toOrigin(sh.after); if (sh.parts) sh.parts = sh.parts.map(toOrigin); }
for (const c of pages.values()) c.body = toOrigin(c.body);
const catById = new Map(terms.categories.map((t) => [t.id, t.slug]));
const tagById = new Map(terms.tags.map((t) => [t.id, t.slug]));
const userById = new Map(terms.authors.map((t) => [t.id, t.slug]));
const fileFor = (p) => path.join(ws.content, 'pages', (p.replace(/^\/+|\/+$/g, '') || 'index') + '.html');

// per base page: old query string -> new location (Page.astro sends visitors of the old URL there)
const aliasesByBase = {};
for (const from of queryTarget.keys()) {
  const [b, key] = from.split('?'); const t = resolveQuery(from);
  if (t && t !== b) (aliasesByBase[b] ??= {})[key] = t;
}
const index = [];
for (const [p, c] of pages) {
  const m = meta.get(p);
  const fm = {
    permalink: p,
    kind: m ? m.type : kindOf(c.bodyClass),
    title: c.pageTitle || c.title,
    id: m?.id,
    date: m?.date_gmt ? m.date_gmt + 'Z' : undefined,
    modified: m?.modified_gmt ? m.modified_gmt + 'Z' : undefined,
    author: m?.author ? userById.get(m.author) : undefined,
    categories: m?.categories?.map((i) => catById.get(i)).filter(Boolean),
    tags: m?.tags?.map((i) => tagById.get(i)).filter(Boolean),
    excerpt: m?.excerpt ? textOf(m.excerpt.rendered).slice(0, 400) : undefined,
    featuredImage: m?.featured_media ? mediaById.get(m.featured_media)?.src : undefined,
    parent: m?.parent || undefined,
    menuOrder: m?.menu_order || undefined,
    forms: c.forms.length ? c.forms : undefined,
    queryOf: queryOld[p], // this page was /base/?query on the old site
    queryAliases: aliasesByBase[p],
    lang: c.lang,
    bodyClass: c.bodyClass,
    htmlAttrs: c.htmlAttrs,
    bodyAttrs: c.bodyAttrs,
    shell: c.shellId ?? (c.fullBody ? '-' : undefined), // '-' = body is the whole <body>: render without a shell (a default shell would repeat the header)
    head: c.head,
    foot: c.foot,
    seo: relativize(c.seo, new Set()) || undefined, // raw: absolute URLs stay valid after DNS cutover
  };
  writeFile(fileFor(p), frontmatter(fm, c.body));
  index.push({ permalink: p, kind: fm.kind, title: fm.title, date: fm.date, forms: c.forms.length, shell: fm.shell });
}
writeJSON(path.join(ws.data, 'shells.json'), shells);
writeJSON(path.join(ws.data, 'fragments.json'), fragments);
writeJSON(path.join(ws.data, 'taxonomies.json'), terms);
writeJSON(path.join(ws.data, 'site.json'), { name: survey.name, description: survey.description, origin, lang: survey.lang, basePath, exportedAt: new Date().toISOString() });
writeJSON(path.join(ws.root, 'migration/forms.json'), formRegistry.toJSON());
writeJSON(path.join(ws.root, 'migration/index.json'), index.sort((x, y) => x.permalink.localeCompare(y.permalink)));
writeJSON(path.join(ws.root, 'migration/redirects.json'), crawl.redirects);
writeJSON(path.join(ws.root, 'migration/failures.json'), crawl.failures);

// ---------- 5. Assets ----------
log(`downloading assets (${assets.queue.size} queued)…`);
await assets.flush();
// files only a running page asks for (chunks, lazy modules): open the homepage and one page per template in a real browser
let runtimeAssets = { skipped: '--no-browser' };
if (!a['no-browser']) {
  const sample = [pages.has(basePath) ? basePath : null, ...[...groups.values()].map((ps) => ps.find((p) => pages.has(p)))];
  const urls = [...new Set(sample.filter(Boolean))].slice(0, 20).map((p) => new URL(encodeURI(queryOld[p] || p), origin).href);
  log(`loading ${urls.length} page(s) in a browser to find files requested at run time…`);
  runtimeAssets = await captureRuntimeAssets({ assets, urls });
  if (runtimeAssets.skipped) log('warning: run-time files not collected (chunks may 404 on the new site):', runtimeAssets.skipped);
  await assets.flush();
}
writeJSON(path.join(ws.root, 'migration/assets.json'), { summary: assets.summary(), problems: assets.problems() });

// ---------- 5b. Root files (robots.txt, favicon, ads.txt, …) ----------
// These live at the site root and are usually not linked from any page, so the asset collector never sees them.
// Losing robots.txt at go-live drops the owner's crawl rules; /favicon.ico is requested directly by browsers.
const rootFiles = [];
async function copyRoot(p, transform) {
  const dest = path.join(ws.public, p.replace(/^\//, ''));
  if (fs.existsSync(dest)) { rootFiles.push(p); return; } // keep a file the agent added by hand
  try {
    const res = await get(new URL(p, origin).href, { tries: 2 });
    if (!res.ok) return;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_FILE) return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, transform ? transform(buf.toString('utf8')) : buf);
    rootFiles.push(p);
  } catch { /* leave it out if the old site does not serve it */ }
}
// robots.txt: keep the crawl rules, repoint any Sitemap: lines at the new single sitemap on the same host.
await copyRoot('/robots.txt', (txt) =>
  `${txt.replace(/^sitemap:\s*\S+\s*$/gim, '').replace(/\n{3,}/g, '\n\n').trimEnd()}\nSitemap: ${origin}/sitemap.xml\n`);
for (const p of ['/favicon.ico', '/ads.txt', '/app-ads.txt', '/.well-known/security.txt']) await copyRoot(p);

const count = (f) => index.reduce((o, i) => ((o[f(i)] = (o[f(i)] || 0) + 1), o), {});
const result = {
  pages: pages.size, kinds: count((i) => i.kind), templates: groups.size,
  shells: Object.keys(shells).length, fragments: Object.keys(fragments).length,
  redirects: crawl.redirects.length, failures: crawl.failures.length,
  queryPages: Object.keys(queryOld).filter((p) => pages.has(p)).length,
  crawlTruncated: crawl.truncated || 0,
  restItemsNotCrawled: crawl.sample ? 0 : [...meta.keys()].filter((p) => !pages.has(p)).length,
  sample: crawl.sample ? crawl.sample.targets : undefined,
  assets: assets.summary(), pagesWithForms: index.filter((i) => i.forms).length, forms: formRegistry.toJSON().counts,
  rootFiles,
  // for the owner to decide: scripts that need WordPress stay in the export; spam protection cannot come along
  warnings: [...wpOnly.values()].map((w) => ({ script: w.name, why: w.why, removed: w.removed, pages: w.pages.size })),
  runtimeAssets,
};
for (const w of result.warnings) log(`warning: ${w.script}${w.removed ? ' (removed)' : ''} on ${w.pages} page(s): ${w.why}`);
writeJSON(path.join(ws.root, 'migration/export.json'), result);
console.log(JSON.stringify(result, null, 2));
