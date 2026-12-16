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

// Theme + plugin fingerprints
const html = home.text;
const uniq = (re) => [...new Set([...html.matchAll(re)].map((m) => m[1]))];
const theme = uniq(/\/wp-content\/themes\/([^/'"]+)\//g);
const plugins = uniq(/\/wp-content\/plugins\/([^/'"]+)\//g);
const bodyClass = $('body').attr('class') || '';
const frontPageId = bodyClass.match(/\bpage-id-(\d+)\b/)?.[1] || null;

let samplePost = null;
if (rest) { try { const { data } = await getJSON(restUrl('/wp/v2/posts', 'per_page=1&_fields=link')); samplePost = data[0]?.link || null; } catch {} }

const risks = [];
if (!rest) risks.push('REST API disabled/blocked → fallback: crawl sitemap HTML (less metadata).');
const has = (p) => plugins.some((x) => x.includes(p));
if (has('woocommerce') || types.some((t) => t.slug === 'product')) risks.push('WooCommerce: cart/checkout/account cannot run on a static site. Catalog pages can be migrated; selling needs another platform.');
for (const [p, n] of [['contact-form-7', 'Contact Form 7'], ['wpforms', 'WPForms'], ['gravityforms', 'Gravity Forms'], ['ninja-forms', 'Ninja Forms'], ['fluentform', 'Fluent Forms'], ['elementor-pro', 'Elementor Pro forms']])
  if (has(p)) risks.push(`${n}: forms need a replacement endpoint (Worker / form service).`);
if ($('form').filter((_, f) => !/search/i.test($(f).attr('role') + $(f).attr('class') + $(f).attr('action'))).length) risks.push('Homepage has a non-search <form> → needs a replacement.');
if ($('form[role=search], form.search-form, input[name=s]').length) risks.push('Site search (?s=) will not work statically → replaced by client-side search or removed.');
if (has('wpml') || has('polylang') || has('translatepress')) risks.push('Multilingual plugin detected → verify language URL prefixes and hreflang.');
if (has('elementor')) risks.push('Elementor: per-page CSS + frontend JS are carried over; check sliders/popups/animations visually.');
if (has('revslider') || has('LayerSlider')) risks.push('Slider plugin: JS-driven, check visually.');
if (typeof counts.comments === 'number' && counts.comments > 0) risks.push(`${counts.comments} public comments: kept as static HTML; new comments disabled.`);
if (typeof counts.media === 'number' && counts.media > 15000) risks.push('Very large media library: Workers static assets max ~20k files per version — may need R2 for uploads.');

const survey = {
  input, origin, hosts: [...hosts], surveyedAt: new Date().toISOString(),
  name: restRoot?.name || $('meta[property="og:site_name"]').attr('content') || $('title').text().trim(),
  description: restRoot?.description || '',
  lang: $('html').attr('lang') || 'en',
  generator: $('meta[name=generator]').attr('content') || null,
  isWordPress: !!(rest || /wp-content|wp-includes/.test(html)),
  rest, namespaces: restRoot?.namespaces || [],
  seoPlugin: (restRoot?.namespaces || []).find((n) => /yoast|rankmath|aioseo|seopress/i.test(n)) || null,
  types, counts,
  frontPage: frontPageId ? { type: 'page', id: Number(frontPageId) } : { type: 'posts' },
  samplePost, permalinkHint: samplePost ? new URL(samplePost).pathname : null,
  theme, plugins,
  sitemap: { source: sitemapSource, sources: [...sitemapFiles], count: sitemapUrls.size },
  sitemapPaths: [...sitemapUrls].sort(),
  sitemapQueries: [...sitemapQueries].sort(),
  risks,
};
writeJSON(ws.survey, survey);
if (!survey.isWordPress && !a['allow-non-wp']) {
  console.error(`[wp2cf] ${origin} does not look like WordPress: no REST API and no wp-content/wp-includes in the homepage.\n` +
    `wp2cf only migrates WordPress sites. If you are sure this is WordPress, re-run with --allow-non-wp.`);
  process.exit(1);
}
log(`surveyed ${origin}: REST ${rest ? 'yes' : 'NO'}, ${JSON.stringify(counts)}, sitemap ${sitemapUrls.size} URLs, theme ${theme.join(',')}`);
console.log(JSON.stringify({ ...survey, sitemapPaths: `(${sitemapUrls.size} paths)` }, null, 2));
