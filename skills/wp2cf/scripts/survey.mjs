#!/usr/bin/env node
// Step 1 — survey a public WordPress site. Usage: survey.mjs <url> --out <workspace>
// Writes migration/survey.json: REST availability, counts, post types, permalinks, theme/plugins, sitemaps, risks.
import * as cheerio from 'cheerio';
import { args, get, getJSON, getText, log, writeJSON, workspace, siteHosts, sitePath, queryPath } from '../lib/util.mjs';

const a = args();
const input = a._[0];
if (!input || !a.out) { console.error('usage: survey.mjs <url> --out <dir>'); process.exit(2); }
const ws = workspace(a.out);

const home = await getText(input.startsWith('http') ? input : `https://${input}`);
if (home.error) { console.error(`homepage unreachable: ${home.error}`); process.exit(1); }
if (!home.ok) { console.error(`homepage HTTP ${home.status}`); process.exit(1); }
const origin = new URL(home.url).origin; // after redirects: canonical scheme + host
const hosts = siteHosts(origin);
const $ = cheerio.load(home.text);

// REST root: <link rel="https://api.w.org/"> or default paths
const apiLink = $('link[rel="https://api.w.org/"]').attr('href');
const candidates = [apiLink, `${origin}/wp-json/`, `${origin}/?rest_route=/`].filter(Boolean);
let rest = null, restRoot = null;
for (const c of candidates) {
  try { const { data } = await getJSON(c); if (data && data.namespaces) { rest = c; restRoot = data; break; } } catch {}
}
const restUrl = (route, q = '') => {
  if (!rest) return null;
  if (rest.includes('rest_route=')) return `${origin}/?rest_route=${route}${q ? '&' + q : ''}`;
  return `${rest.replace(/\/$/, '')}${route}${q ? '?' + q : ''}`;
};

async function total(route) {
  try {
    const res = await get(restUrl(route, 'per_page=1'), { accept: 'application/json' });
    if (!res.ok) return { error: res.status };
    return Number(res.headers.get('x-wp-total') ?? -1);
  } catch (e) { return { error: e.message }; }
}

const counts = {};
let types = [];
if (rest) {
  try {
    const { data } = await getJSON(restUrl('/wp/v2/types'));
    types = Object.values(data).map((t) => ({ slug: t.slug, rest_base: t.rest_base, name: t.name, hierarchical: t.hierarchical, viewable: t.viewable }))
      .filter((t) => !['attachment', 'wp_block', 'wp_template', 'wp_template_part', 'wp_navigation', 'wp_font_family', 'wp_font_face', 'wp_global_styles', 'nav_menu_item'].includes(t.slug));
  } catch { types = [{ slug: 'post', rest_base: 'posts' }, { slug: 'page', rest_base: 'pages' }]; }
  for (const t of types) counts[t.rest_base] = await total(`/wp/v2/${t.rest_base}`);
  for (const r of ['categories', 'tags', 'users', 'media', 'comments']) counts[r] = await total(`/wp/v2/${r}`);
}

// Sitemaps (recursive)
const sitemapUrls = new Set();
const robots = await getText(`${origin}/robots.txt`);
const smRoots = [...robots.text.matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]);
smRoots.push(`${origin}/wp-sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/sitemap.xml`);
const seenSm = new Set();
const sitemapFiles = new Set();
const sitemapQueries = new Set(); // plain-permalink sites list /?page_id=5 etc.
let sitemapSource = null;
async function walk(u, depth = 0) {
  if (seenSm.has(u) || depth > 3) return;
  seenSm.add(u);
  const r = await getText(u);
  if (!r.ok || !/<(urlset|sitemapindex)/.test(r.text)) return;
  sitemapSource ??= u;
  sitemapFiles.add(u);
  const locs = [...r.text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  if (/<sitemapindex/.test(r.text)) for (const l of locs) await walk(l, depth + 1);
  else for (const l of locs) { const q = queryPath(l, origin, hosts); if (q) sitemapQueries.add(q.from); else { const p = sitePath(l, origin, hosts); if (p) sitemapUrls.add(p); } }
}
// every root: robots.txt may list only one sub-sitemap (e.g. pages) while wp-sitemap.xml / Yoast's index has the rest
for (const s of smRoots) await walk(s);

// ---- Sample extra pages: some plugins only load assets/forms on subpages ----
const KEY = /contact|lien-he|quiz|test|shop|cart|checkout|booking|form|survey|login|account/i;
const bodyClass = $('body').attr('class') || '';
const frontPageId = bodyClass.match(/\bpage-id-(\d+)\b/)?.[1] || null;

let samplePost = null;
if (rest) { try { const { data } = await getJSON(restUrl('/wp/v2/posts', 'per_page=1&_fields=link')); samplePost = data[0]?.link || null; } catch {} }

const sampleUrls = new Map(); // url -> why
const addSample = (u, why) => { if (u && sampleUrls.size < 8) { try { const x = new URL(u, origin); if (hosts.has(x.hostname) && x.href !== home.url) sampleUrls.set(x.href, why); } catch {} } };
addSample(samplePost, 'recent-post');
let pageLinks = [];
if (rest) { try { const { data } = await getJSON(restUrl('/wp/v2/pages', 'per_page=100&_fields=link,slug')); pageLinks = data.map((d) => d.link); } catch {} }
if (!pageLinks.length) pageLinks = [...sitemapUrls].filter((u) => u.split('/').filter(Boolean).length <= 2); // REST off → sitemap
for (const l of pageLinks.filter((l) => KEY.test(l)).slice(0, 3)) addSample(l, 'keyword-page');
if (!pageLinks.some((l) => KEY.test(l))) addSample(pageLinks[0], 'page');
// one URL per custom post type (quiz, event, course, ...) found in the sitemap
const cptSeen = new Set();
const cptBases = new Set(types.filter((t) => !['post', 'page'].includes(t.slug)).flatMap((t) => [t.slug, t.rest_base]));
for (const u of [...sitemapUrls]) { const seg = u.split('/').filter(Boolean)[0]; if (seg && cptBases.has(seg) && !cptSeen.has(seg)) { cptSeen.add(seg); addSample(u, `cpt:${seg}`); } }

const pages = [{ url: home.url, why: 'home', text: home.text }];
for (const [u, why] of sampleUrls) { const r = await getText(u); if (r.ok) pages.push({ url: r.url, why, text: r.text }); }

// ---- Fingerprints across every sampled page ----
const uniqAll = (re) => [...new Set(pages.flatMap((p) => [...p.text.matchAll(re)].map((m) => m[1].toLowerCase())))];
const theme = [...new Set(pages.flatMap((p) => [...p.text.matchAll(/\/wp-content\/themes\/([^/'"]+)\//g)].map((m) => m[1])))];
const plugins = uniqAll(/\/wp-content\/plugins\/([^/'"?]+)\//g);
const namespaces = restRoot?.namespaces || [];
const typeSlugs = types.map((t) => t.slug);
const sitemapNames = [...sitemapFiles].map((u) => u.split('/').pop().toLowerCase());
// single normalized signal list consumed by has()
const signals = [...new Set([...plugins, ...namespaces.map((n) => n.toLowerCase()), ...typeSlugs.map((t) => t.toLowerCase()), ...sitemapNames])];
const has = (...ps) => ps.some((p) => signals.some((x) => x.includes(p.toLowerCase())));
const $$ = pages.map((p) => ({ ...p, $: cheerio.load(p.text) }));

// Hidden dynamic endpoints: admin-ajax / custom REST routes referenced in scripts (not <link rel>)
const scriptText = (d) => d.$('script').map((_, el) => (d.$(el).attr('src') || '') + ' ' + d.$(el).html()).get().join('\n');
const ajaxPages = $$.filter((d) => /admin-ajax\.php/.test(scriptText(d))).map((d) => d.url);
// who references it: handle of the localized-vars script (<id>-js-extra) or script src, plus any action names near it
const ajaxSources = new Set(), ajaxActions = new Set();
for (const d of $$) d.$('script').each((_, el) => {
  const src = d.$(el).attr('src') || '', body = d.$(el).html() || '', id = d.$(el).attr('id') || '';
  if (!/admin-ajax\.php/.test(src + body)) return;
  const plug = (src + body).match(/\/wp-content\/(?:plugins|themes)\/([^/'"?\\]+)\//)?.[1];
  ajaxSources.add(plug || id.replace(/-js(-extra|-before|-after)?$/, '') || 'inline');
  for (const m of body.matchAll(/["']?action["']?\s*[:=]\s*["']([\w-]+)["']|[?&]action=([\w-]+)/g)) ajaxActions.add(m[1] || m[2]);
});
const restPostRoutes = [...new Set($$.flatMap((d) => [...scriptText(d).matchAll(/\/wp-json\/((?!wp\/v2|oembed)[\w.-]+\/v\d+[^"'\s\\)]*)/g)].map((m) => m[1].split('/').slice(0, 2).join('/'))))];

const risks = [];
const risk = (m) => { if (!risks.includes(m)) risks.push(m); };
if (!rest) risk('REST API disabled/blocked → fallback: crawl sitemap HTML (less metadata).');
if (has('woocommerce', 'wc/', 'wc-') || typeSlugs.includes('product')) risk('WooCommerce: cart/checkout/account cannot run on a static site. Catalog pages can be migrated; selling needs another platform.');
if (has('edd/', 'easy-digital-downloads') || typeSlugs.includes('download')) risk('Easy Digital Downloads: purchase/download flow cannot run on a static site.');
for (const [ps, n] of [
  [['contact-form-7', 'wpcf7'], 'Contact Form 7'], [['wpforms'], 'WPForms'], [['gravityforms', 'gf/'], 'Gravity Forms'], [['ninja-forms', 'ninja_forms'], 'Ninja Forms'],
  [['fluentform', 'fluent-form'], 'Fluent Forms'], [['elementor-pro'], 'Elementor Pro forms'], [['formidable', 'frm/'], 'Formidable Forms'], [['forminator'], 'Forminator'],
  [['everest-forms', 'everest_form'], 'Everest Forms'], [['jetform'], 'JetFormBuilder'], [['happyforms'], 'Happy Forms'],
]) if (has(...ps)) risk(`${n}: forms need a replacement endpoint (Worker / form service).`);
if (has('quiz-survey-master', 'quiz-master-next', 'qsm', 'qsm_quiz')) risk('Quiz Survey Master: quizzes submit via admin-ajax.php and will break statically → rebuild as client JS + Worker endpoint, or remove.');
if (has('learnpress', 'lp_course', 'ldlms', 'sfwd-', 'learndash', 'tutor', 'lifterlms')) risk('LMS plugin: enrolment/progress/quizzes are server-side and cannot run statically.');
if (has('tribe_events', 'the-events-calendar', 'tribe/')) risk('Events calendar: dynamic views/ticketing need a replacement; static event pages only.');
if (has('wp-rocket', 'siteground-optimizer', 'w3-total-cache', 'litespeed', 'autoptimize', 'wp-super-cache')) risk('Cache/optimizer plugin: minified/combined bundles may hide other plugins; output is already optimized — verify asset URLs resolve after rewrite.');
if (has('redirection', 'safe-redirect-manager')) risk('Redirect plugin: export its rules into Cloudflare redirects (_redirects) or they are lost.');
if ($$.some((d) => d.$('form').filter((_, f) => !/search/i.test(d.$(f).attr('role') + d.$(f).attr('class') + d.$(f).attr('action'))).length)) risk(`Non-search <form> found (${$$.filter((d) => d.$('form').filter((_, f) => !/search/i.test(d.$(f).attr('role') + d.$(f).attr('class') + d.$(f).attr('action'))).length).map((d) => new URL(d.url).pathname).join(', ')}) → needs a replacement.`);
if ($$.some((d) => d.$('form[role=search], form.search-form, input[name=s]').length)) risk('Site search (?s=) will not work statically → replaced by client-side search or removed.');
if ($$.some((d) => d.$('#respond, form#commentform, form[action*="wp-comments-post"]').length)) risk('Comment form found → new comments cannot be posted statically (existing ones kept as HTML).');
if (has('wpml', 'polylang', 'translatepress')) risk('Multilingual plugin detected → verify language URL prefixes and hreflang.');
if (has('elementor')) risk('Elementor: per-page CSS + frontend JS are carried over; check sliders/popups/animations visually.');
if (has('revslider', 'layerslider')) risk('Slider plugin: JS-driven, check visually.');
if (ajaxPages.length) risk(`admin-ajax.php referenced in scripts on ${ajaxPages.length} sampled page(s) (from: ${[...ajaxSources].join(', ') || 'unknown'}${ajaxActions.size ? `; actions: ${[...ajaxActions].join(', ')}` : ''}) → AJAX calls will fail statically; most are unused boilerplate (ajaxurl vars), but check any feature on that list (forms, search, load-more, carts).`);
if (restPostRoutes.length) risk(`Custom REST routes referenced in scripts (${restPostRoutes.join(', ')}) → dynamic calls will fail statically.`);
if (typeof counts.comments === 'number' && counts.comments > 0) risks.push(`${counts.comments} public comments: kept as static HTML; new comments disabled.`);
if (typeof counts.media === 'number' && counts.media > 15000) risks.push('Very large media library: Workers static assets max ~20k files per version — may need R2 for uploads.');

const survey = {
  input, home: home.url, origin, hosts: [...hosts], surveyedAt: new Date().toISOString(),
  name: restRoot?.name || $('meta[property="og:site_name"]').attr('content') || $('title').text().trim(),
  description: restRoot?.description || '',
  lang: $('html').attr('lang') || 'en',
  generator: $('meta[name=generator]').attr('content') || null,
  isWordPress: !!(rest || /wp-content|wp-includes/.test(home.text)),
  rest, namespaces,
  seoPlugin: (restRoot?.namespaces || []).find((n) => /yoast|rankmath|aioseo|seopress/i.test(n)) || null,
  types, counts,
  frontPage: frontPageId ? { type: 'page', id: Number(frontPageId) } : { type: 'posts' },
  samplePost, permalinkHint: samplePost ? new URL(samplePost).pathname : null,
  theme, plugins,
  pluginSignals: { assets: plugins, namespaces, postTypes: typeSlugs, sitemapFiles: sitemapNames },
  sampledPages: pages.map((p) => ({ url: p.url, why: p.why })),
  dynamicEndpoints: { adminAjaxPages: ajaxPages, adminAjaxSources: [...ajaxSources], adminAjaxActions: [...ajaxActions], restRoutes: restPostRoutes },
  sitemap: { source: sitemapSource, sources: [...sitemapFiles], count: sitemapUrls.size },
  sitemapPaths: [...sitemapUrls].sort(),
  sitemapQueries: [...sitemapQueries].sort(),
  risks,
};
writeJSON(ws.survey, survey);
log(`surveyed ${origin}: REST ${rest ? 'yes' : 'NO'}, ${JSON.stringify(counts)}, sitemap ${sitemapUrls.size} URLs, theme ${theme.join(',')}`);
console.log(JSON.stringify({ ...survey, sitemapPaths: `(${sitemapUrls.size} paths)` }, null, 2));
