// Shared helpers for the wp2cf pipeline (no deps except cheerio, loaded by callers).
import fs from 'node:fs';
import path from 'node:path';
import { chainErrorCode, repairChain } from './tlschain.mjs';

export const UA = 'Mozilla/5.0 (compatible; wp2cf-migrator/1.0)';

export function log(...a) { console.error('[wp2cf]', ...a); }

export function args(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

const repaired = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with retries + polite backoff. Returns Response (ok or last failure). */
export async function get(url, { tries = 4, accept, raw = false } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, ...(accept ? { accept } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(60000),
      });
      if (res.status === 429 || res.status >= 500) {
        last = res;
        await sleep(1500 * (i + 1) ** 2);
        continue;
      }
      return res;
    } catch (e) {
      last = e;
      // 301 → the same URL (a missing file on some hosts): retrying cannot help, and it is not a network error
      if (/redirect/i.test(e.cause?.message || '')) throw Object.assign(new Error(`redirect loop ${url}`), { redirectLoop: true });
      // server sends no intermediate certificate (browsers/curl cope, Node does not): repair once per host, retry at once
      if (chainErrorCode(e) && !repaired.has(new URL(url).host)) {
        repaired.add(new URL(url).host);
        try {
          const u = new URL(url);
          const n = await repairChain(u.hostname, Number(u.port) || 443);
          if (n) { log(`${u.hostname} sends an incomplete certificate chain; fetched ${n} missing intermediate certificate(s) from the certificate's AIA URL`); i--; continue; }
        } catch (err) { log(`could not repair the certificate chain of ${url}: ${err.message}`); }
      }
      await sleep(1000 * (i + 1) ** 2);
    }
  }
  if (last instanceof Error) throw new Error(`fetch failed ${url}: ${last.message}`);
  return last;
}

export async function getJSON(url, { tries } = {}) {
  const res = await get(url, { accept: 'application/json', ...(tries ? { tries } : {}) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} ${url}`), { status: res.status });
  const text = await res.text();
  // Some hosts prepend garbage (BOM, PHP notices) before JSON.
  const i = text.search(/[\[{]/);
  return { data: JSON.parse(i > 0 ? text.slice(i) : text), headers: res.headers };
}

export async function getText(url) {
  let res;
  try { res = await get(url, { tries: 2 }); } catch (e) { return { ok: false, status: 0, url, text: '', error: e.message }; }
  return { ok: res.ok, status: res.status, url: res.url, text: res.ok ? await res.text() : '' };
}

/** Why a fetched page is a bot-challenge interstitial (Cloudflare Turnstile & co.), else null. */
export function challengePage({ headers = {}, title = '', html = '' } = {}) {
  if (String(headers['cf-mitigated'] || '').toLowerCase() === 'challenge') return 'cf-mitigated=challenge';
  if (/just a moment|performing security verification|attention required/i.test(title)) return `challenge page "${String(title).slice(0, 60)}"`;
  if (/challenges\.cloudflare\.com\/turnstile|_cf_chl_opt|cdn-cgi\/challenge-platform/i.test(html)) return 'challenge markup';
  return null;
}

/** Run fn over items with a concurrency limit. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); }
      catch (e) { out[idx] = { error: e.message }; log('error', e.message); }
    }
  });
  await Promise.all(workers);
  return out;
}

export function readJSON(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
export function writeJSON(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
}
export function writeFile(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
}

/** Frontmatter as YAML where every value is JSON (JSON ⊂ YAML) — trivially parseable, still human-editable. */
export function frontmatter(obj, body) {
  const lines = Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n${body}\n`;
}

/** Hosts considered "the site" (apex + www, http + https). */
export function siteHosts(origin) {
  const h = new URL(origin).hostname.replace(/^www\./, '');
  return new Set([h, `www.${h}`]);
}

/** Path of a URL if it belongs to the site, else null. Keeps trailing slash, drops query/hash. */
export function sitePath(u, base, hosts) {
  try {
    const url = new URL(u, base);
    if (!/^https?:$/.test(url.protocol) || !hosts.has(url.hostname)) return null;
    return decodeURI(url.pathname);
  } catch { return null; }
}

/** Query parameters that select different WordPress content (pagination, plain permalinks, archives).
 *  Anything else (utm_*, replytocom, s, fbclid, ver, …) is dropped: it does not change the page. */
export const CONTENT_QUERY = /^(query-\d+-page|paged|page|page_id|p|cat|tag|author|m|year|monthnum|day|cpage|e-page-[\w-]+|product-page)$/;
const PAGING = /^(paged|page)$/;

/** Static path for a same-site URL whose query string selects content, else null.
 *  /blogs/?query-9-page=2 → { from: '/blogs/?query-9-page=2', to: '/blogs/query-9-page/2/', base: '/blogs/', key: 'query-9-page=2' }
 *  /?paged=3 → to '/page/3/' (WordPress' own pretty form). `from` keeps only content params, sorted. */
export function queryPath(u, base, hosts) {
  let url;
  try { url = new URL(u, base); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !hosts.has(url.hostname) || !url.search) return null;
  const kept = [...url.searchParams].filter(([k, v]) => CONTENT_QUERY.test(k) && /^[\w-]+$/.test(v))
    .sort(([a], [b]) => a.localeCompare(b));
  if (!kept.length) return null;
  let basePath;
  try { basePath = decodeURI(url.pathname); } catch { return null; }
  const key = kept.map(([k, v]) => `${k}=${v}`).join('&');
  const dir = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const to = dir + kept.map(([k, v]) => (PAGING.test(k) ? `page/${v}/` : `${k}/${v}/`)).join('');
  return { from: `${basePath}?${key}`, to, base: basePath, key };
}

/** Rewrite absolute same-site URLs in an HTML/CSS/JSON string to root-relative ones.
 *  https://site.com/a -> /a ; https://site.com -> / ; https:\/\/site.com\/a -> \/a */
export function relativize(str, hosts) {
  let out = str;
  for (const h of hosts) {
    const esc = h.replace(/\./g, '\\.');
    out = out
      .replace(new RegExp(`https?:\\\\/\\\\/${esc}(?:\\\\/|(?=["'\\s?#)<,]|&[lg]t;|$))`, 'g'), '\\/')
      .replace(new RegExp(`(?<![\\w.-])(?:https?:)?//${esc}(?:/|(?=["'\\s?#)<,]|&[lg]t;|$))`, 'g'), '/');
  }
  return out;
}

export function slugify(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}

export function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Base path for a site or subdirectory URL (e.g. https://example.com/blog -> /blog/). */
export function basePathOf(input) {
  const { pathname } = new URL(input.startsWith('http') ? input : `https://${input}`);
  const clean = pathname.replace(/\/[^/]*\.[^/]+$/, '/');
  return (clean.endsWith('/') ? clean : `${clean}/`) || '/';
}

/** Workspace layout for one migration. */
export function workspace(dir) {
  return {
    root: dir,
    survey: path.join(dir, 'migration/survey.json'),
    raw: path.join(dir, 'migration/raw'),
    report: path.join(dir, 'migration/report.md'),
    content: path.join(dir, 'content'),
    data: path.join(dir, 'content/_data'),
    public: path.join(dir, 'public'),
  };
}

// File references in CSS: url(...) and @import. Skips data: URIs (including any url(#id)
// nested inside inline SVG) and fragment-only refs (#id / %23id), which are never files.
export function cssRefs(css) {
  const out = [];
  const stripped = css.replace(/url\(\s*(['"]?)data:[\s\S]*?\1\s*\)/gi, 'url()');
  for (const m of stripped.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/gi)) {
    const u = (m[2] || m[4] || '').trim();
    if (!u || /^data:/i.test(u) || u.startsWith('#') || /^%23/i.test(u)) continue;
    out.push(u);
  }
  return out;
}

// Page kind from <body class>: whole class tokens only ('group-blog' is not 'blog', 'page-template-x' is not 'page').
export function kindOf(cls) {
  const c = new Set(String(cls || '').split(/\s+/).filter(Boolean));
  const has = (...n) => n.some((x) => c.has(x));
  return c.has('single-post') ? 'post'
    : c.has('page') && !has('archive', 'blog') ? 'page'
    : c.has('category') ? 'category' : c.has('tag') ? 'tag' : c.has('author') ? 'author'
    : c.has('date') ? 'date' : has('home', 'blog') ? 'home' : c.has('archive') ? 'archive' : c.has('single') ? 'single' : 'other';
}

// Scripts that must not reach the static site (forms, captcha, stats, WP REST nonces).
export const DROP_SCRIPT = /wpr-beacon|rocket_beacon_data|wp-emoji|emoji-release|comment-reply|contact-form-7|wpcf7|recaptcha|grecaptcha|hcaptcha|turnstile|admin-bar|stats\.wp\.com|akismet|wpforms|gravityforms|gform|ninja-forms|fluentform|wp-api-fetch|wp\.apiFetch\.nonce|wpApiSettings|speculationrules|jetpack-stats|_stq\b/i;

// Scripts that only work with a WordPress back end: on a static host they can only fail, so export.mjs removes them and lists
// them as warnings. `removed: false` = also touches the page (a theme snippet with a beacon in it): kept, only reported.
// Inline snippets are matched only when small, so a theme bundle is not flagged.
const TOUCHES_PAGE = /querySelector|getElementById|getElementsBy|classList|innerHTML|\bjQuery\b|\$\(/;
export function wordPressOnly({ src, delayedSrc, code = '' }) {
  src ||= delayedSrc; // delay-JS plugins move the URL out of src (WP Rocket: data-rocket-src)
  if (/^data:[^,]*;base64,/.test(src)) { code = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64').toString('utf8'); src = ''; }
  if (src) return /clickcease-click-fraud-protection\/includes\/assets\/js\/front-end/.test(src)
    ? { name: 'ClickCease front-end.js', why: 'calls admin-ajax.php, which a static host does not have (console SyntaxError)', removed: true } : null;
  if (code.length > 5000) return null;
  const bare = code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  // matched whole (nothing but these calls), so it is safe to remove although it uses getElementById
  if (/^\s*(?:document\.getElementById\(\s*["']ak_js_\d+["']\s*\)\.setAttribute\([^;]*\);?\s*)+$/.test(bare)) return { name: 'Akismet ak_js snippet', why: 'fills a hidden form field that the export removes (console TypeError)', removed: true };
  const removed = !TOUCHES_PAGE.test(bare);
  if (/litespeed-cache\\?\/guest\.vary\.php/.test(bare)) return { name: 'LiteSpeed guest.vary.php ping', why: 'PHP endpoint is gone (failed request on every visit)', removed };
  if (/sendBeacon\(\s*["'][^"']*(?:\\?\/wp-json\\?\/|admin-ajax\.php)/.test(bare)) return { name: 'RUM beacon to the WordPress API', why: 'endpoint is gone (failed request, data is lost)', removed };
  return null;
}

// Spam protection of a form needs the WordPress back end to verify it, so it is lost on a static host. Returns the names found
// in the form's markup or the page's script URLs.
const SPAM_PROTECTION = [
  ['reCAPTCHA', /g-recaptcha|wpcf7-recaptcha/i, /recaptcha/i],
  ['hCaptcha', /h-captcha/i, /hcaptcha\.com/i],
  ['Turnstile', /cf-turnstile/i, /challenges\.cloudflare\.com\/turnstile/i],
  ['Akismet', /ak_js|akismet/i, /akismet/i],
];
export const spamProtection = (formHtml, scripts = []) =>
  SPAM_PROTECTION.filter(([, inForm, inSrc]) => inForm.test(formHtml) || scripts.some((s) => inSrc.test(s))).map(([name]) => name);

// The old filter never comes along; what to do about it depends on whether the form now posts to the Worker (lib/forms.mjs status).
export const spamWhy = (status) => (status === 'converted' || status === 'partial'
  ? 'not carried over to the Worker form: turn Turnstile on or spam gets through'
  : 'lost on a static host: the form needs a server endpoint that checks for spam (e.g. a Worker with Turnstile)');

// Cloudflare email protection: the old zone serves addresses encoded and a script of that zone decodes them in the browser. A
// static copy has no decoder, so do its job here. Format: hex bytes, the first one is the XOR key for the rest.
const cfDecode = (hex = '') => {
  if (!/^([0-9a-f]{2}){2,}$/i.test(hex)) return '';
  const [key, ...bytes] = hex.match(/../g).map((h) => parseInt(h, 16));
  return Buffer.from(bytes.map((b) => b ^ key)).toString('utf8');
};
/** Decodes in place; returns how many addresses (text or link) were restored. */
export function decodeCfEmails($) {
  let n = 0;
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const to = cfDecode($(el).attr('href').split('#')[1]);
    if (to) { $(el).attr('href', `mailto:${to}`); n++; }
  });
  $('.__cf_email__[data-cfemail]').each((_, el) => {
    const text = cfDecode($(el).attr('data-cfemail'));
    if (!text) return;
    if (!$(el).closest('a[href^="mailto:"]').length) n++; // text of a link just restored is the same address
    $(el).replaceWith($('<b>').text(text).contents());
  });
  if (n && !$('[data-cfemail], a[href*="/cdn-cgi/l/email-protection#"]').length) $('script[src*="/cloudflare-static/email-decode"]').remove();
  return n;
}

// Font Awesome Kits can be locked to the live domain: they answer 403 on localhost and preview hosts.
export function isFontAwesomeKitHost(url) {
  try { return /^(kit|ka-[a-z])\.fontawesome\.com$/.test(new URL(url).hostname); } catch { return false; }
}
/** Playwright route handler: request the kit as the original domain, and let the page that asked (another origin) read the answer. */
export const serveFontAwesomeAs = (origin) => async (route) => {
  const response = await route.fetch({ headers: { ...route.request().headers(), origin, referer: `${origin}/` } });
  await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
};

// Decide by src (external) or by id + opening code (inline), never by a word buried in a config object.
// WordPress localize/inline data (id ends -js-extra/-js-before/-js-after): id + the variable name it starts with only,
// so a 300-char window cannot catch a key like Bricks' "recaptchaIds" inside bricksData.
export function shouldDropScript({ src, id = '', code = '' }) {
  if (src) {
    // LiteSpeed renames minified files to a hash and inlines as data: URIs (#92): the URL says nothing, the id still does
    if (/^data:[^,]*;base64,/.test(src)) return shouldDropScript({ id, code: Buffer.from(src.slice(src.indexOf(',') + 1), 'base64').toString('utf8') });
    if (/\/litespeed\/js\/[0-9a-f]{32}\.js/.test(src)) return DROP_SCRIPT.test(id);
    return DROP_SCRIPT.test(src);
  }
  if (/-js-(extra|before|after)$/.test(id)) return DROP_SCRIPT.test(`${id} ${(code.match(/^\s*(?:var\s+|let\s+|const\s+|window\.)?[\w.$]+/) || [''])[0]}`);
  return DROP_SCRIPT.test(`${id} ${code.slice(0, 300)}`);
}

// Embeds that write next to their own <script> tag break when it is moved to the end of <body> (#87): HubSpot without
// `target` (plus its loader, which must run first) and document.write.
export function rendersInPlace({ src, code = '' }) {
  if (src) return /(^|\.|\/\/)hsforms\.net\/forms\//i.test(src);
  return /document\.write(ln)?\s*\(/.test(code) || (/hbspt\.forms\.create\s*\(/.test(code) && !/\btarget\s*:/.test(code));
}

// REST records keyed by site path. A record whose link has a query string (`/?post_type=wpcf7_contact_form&p=7`)
// would collapse to '/' and overwrite the home page, so it has no path.
export function restRecordPath(link, base, hosts) {
  try { if (new URL(link, base).search) return null; } catch { return null; }
  return sitePath(link, base, hosts);
}

// Post types that are WordPress/plugin internals, never public pages.
const PRIVATE_TYPES = new Set(['wpcf7_contact_form', 'wp_block', 'wp_template', 'wp_template_part', 'wp_navigation', 'wp_font_family', 'wp_font_face',
  'wp_global_styles', 'nav_menu_item', 'acf-field-group', 'acf-field', 'acf-post-type', 'acf-taxonomy', 'acf-ui-options-page', 'shop_order', 'shop_coupon',
  'shop_order_refund', 'revision', 'customize_changeset', 'oembed_cache', 'user_request', 'scheduled-action', 'elementor_library']);
export const isPrivateType = (slug) => PRIVATE_TYPES.has(slug);

// The SEO plugin's own REST namespace; add-ons like aioseoTableOfContents/v1 must not win.
export function pickSeoPlugin(namespaces) {
  const ns = namespaces || [];
  return ['yoast/v1', 'rankmath/v1', 'aioseo/v1', 'seopress/v1'].find((n) => ns.includes(n)) || null;
}

// Compare screenshot file name; the hash keeps long paths sharing an 80-char prefix apart.
export function compareFileName(p, viewport) {
  const trimmed = p.replace(/^\/+|\/+$/g, '');
  return `${trimmed ? `${slugify(p)}-${hash(p)}` : 'home'}-${viewport}.png`;
}

// Redirects for every sitemap file the old site had (Yoast sub-sitemaps, numbered ones, wp-sitemap-*) → the new /sitemap.xml.
export function sitemapRedirects(sources, origin, hosts) {
  const out = [];
  for (const u of sources || []) {
    const p = sitePath(u, origin, hosts);
    if (p && /\.xml$/i.test(p) && p !== '/sitemap.xml' && !out.some(([f]) => f === p)) out.push([p, '/sitemap.xml']);
  }
  return out;
}

// Sample runs: links to pages that were not migrated go to the live site. A link whose query selects content
// (/?p=12, ?cat=3) cannot be served by a static host (it ignores the query), so it is never "migrated".
export function sampleLinksToOrigin(html, { origin, hosts, keep }) {
  return html.replace(/(href=["'])(\/(?!\/)[^"'#]*)/g, (m, pre, p) => {
    const [pth, qs] = [p.split('?')[0], p.includes('?')];
    if (qs && queryPath(p.replace(/&amp;/g, '&'), origin, hosts)) return `${pre}${origin}${p}`;
    let d = pth; try { d = decodeURI(pth); } catch {}
    return keep(d) ? m : `${pre}${origin}${p}`;
  });
}

// --no-crawl reruns the REST/media step too, so it must keep the sample mode of the crawl it reuses (#20).
export const isSampleRun = (a, crawl) => !!a.sample || (!!a['no-crawl'] && !!crawl?.sample);

// <head> metas kept verbatim: site-verification of any webmaster tool (Google, Bing, Yandex, Pinterest, Norton…), author, Windows tile (#30).
export const HEAD_KEEP_META = 'meta[name$="-verification"], meta[name="msvalidate.01"], meta[name="p:domain_verify"], meta[name="author"], meta[name^="msapplication-"]';

/** WordPress serves a feed under every term archive (/category/x/feed/); the static site has none, so send readers to the term page (#30). */
export function termFeedRedirects(terms, origin, hosts) {
  const out = [];
  for (const t of terms || []) {
    const p = t?.link && sitePath(t.link, origin, hosts);
    if (!p || p === '/' || !p.endsWith('/')) continue;
    out.push([`${p}feed`, p], [`${p}feed/`, p]);
  }
  return out;
}

// A/B-testing / personalization services. Their script rewrites the page on the live domain only (never on a preview or
// localhost host), so old-vs-new screenshots differ by design (#40). Not data loss: it runs again after go-live.
const AB_TEST_HOST = /(^|\.)(convertexperiments\.com|convert\.com|visualwebsiteoptimizer\.com|vwo\.com|optimizely\.com|abtasty\.com|kameleoon\.(com|eu)|dynamicyield\.com|googleoptimize\.com|growthbook\.io)$/i;
/** Hosts of A/B-testing scripts loaded via <script src> in the given HTML documents (sorted, unique). */
export function abTestHosts(htmls) {
  const hosts = new Set();
  for (const html of htmls || []) for (const m of String(html || '').matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    try { const h = new URL(m[1], 'https://x.invalid/').hostname; if (AB_TEST_HOST.test(h)) hosts.add(h.toLowerCase()); } catch {}
  }
  return [...hosts].sort();
}
/** True when `url` is on one of `hosts` or a subdomain of it. */
export function hostBlockedBy(url, hosts) {
  try { const h = new URL(url).hostname.toLowerCase(); return (hosts || []).some((b) => h === b || h.endsWith('.' + b)); } catch { return false; }
}

// ---- multi-slot shells (#49) ----
/** Joins a page's slot bodies inside one content file (a shell with `parts` has parts.length - 1 slots). */
export const SLOT_MARK = '<!--WP2CF-SLOT-->';
/** Path step = {s: signature, n: nth child with that signature}. */
export const sameStep = (x, y) => x.s === y.s && x.n === y.n;
/** Longest common prefix of element paths = the lowest common ancestor. */
export const lcaPath = (paths) => paths.reduce((acc, p) => { let i = 0; while (i < acc.length && i < p.length && sameStep(acc[i], p[i])) i++; return acc.slice(0, i); });
/** When what differs between pages is spread over a wrapper (path `base` deep), return one slot path per branch under it
 *  (document order of first diff), instead of the wrapper itself. null when a difference sits on the wrapper. */
export function splitSlots(paths, base) {
  const groups = new Map();
  for (const p of paths) {
    if (p.length <= base) return null;
    const k = `${p[base].s}\0${p[base].n}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  return [...groups.values()].map(lcaPath);
}

/** Undo NitroPack's page rewriting so the export sees the plain WordPress page: its CDN URLs point back at the origin,
 *  lazy-loaded media get their real src/srcset, deferred styles (inside <noscript id="nitro-deferred-styles">) and delayed
 *  scripts (<template data-nitro-marker-id> placeholders + NPRL.registerScript/registerInlineScript) are put back where they were
 *  and run normally, and its own runtime (loader, web worker, lazy-loader) is removed. */
export function denitro(html) {
  if (!/nitro-?pack|nitrocdn|\bnprl\b/i.test(html)) return html;
  const meta = (b) => { try { return JSON.parse(Buffer.from(b, 'base64').toString('utf8')); } catch { return {}; } };
  const unCdn = (u) => u
    // https://cdn-x.nitrocdn.com/<key>/assets/<images|static|desktop|mobile>/<optimized|source>/rev-<hash>/<origin-host>/<path>
    .replace(/https?:\/\/[a-z0-9-]+\.nitrocdn\.com\/[A-Za-z0-9]+\/assets\/[a-z]+\/[a-z]+\/rev-[0-9a-f]+\/([^/"'\s)]+\.[^/"'\s)]+)\//gi, 'https://$1/')
    .replace(/\/nitro-min-[0-9a-f]{32}\./gi, '/');                                   // minified copies exist only on the CDN
  // 1. external scripts live in a list inside the loader; a <template data-nitro-marker-id> marks where each one was
  const ext = new Map();
  for (const m of html.matchAll(/NPRL\.registerScript\("([^"]*)",\s*"([^"]*)",\s*"([^"]*)"\)/g)) ext.set(m[2], { url: m[1], ...meta(m[3]) });
  const inline = new Map();
  let out = html.replace(/<script\b([^>]*\btype="nitropack\/inlinescript"[^>]*)>([\s\S]*?)<\/script>/gi, (m, a, body) => {
    const id = a.match(/\bid="([^"]*)"/)?.[1];
    if (id) inline.set(id, `<script id="${id}">${body}</script>`);
    return '';
  });
  out = out.replace(/<template\b[^>]*\bdata-nitro-marker-id="([^"]*)"[^>]*>\s*<\/template>/gi, (m, id) => {
    const e = ext.get(id);
    if (e) {
      const at = Object.entries(e.attributes || {}).filter(([k, v]) => /^[\w:-]+$/.test(k) && typeof v === 'string' && k !== 'id').map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`).join('');
      return `<script src="${unCdn(e.canonicalLink || e.url)}" id="${id}"${at}></script>`;
    }
    return inline.get(id) || '';
  });
  out = unCdn(out)
    // the loader / lazy-loader / web worker (own <script> tags)
    .replace(/<script\b[^>]*\b(?:id="nprl"|nitro-exclude|id="nitro-web-worker"|id="nitro-boot-resource-loader")[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, a, body) => !/\bsrc=|type="application\/(?:ld\+)?json"/.test(a) && /\bNPRL\b|NitroScrollHelper|nitroScrollPos|[?&]nonitro\b|nitro[-_]?(?:lazy|og-src|cover)/i.test(body) ? '' : m)
    .replace(/<style\b[^>]*>\s*\.nitro-cover\{[^}]*\}\s*<\/style>/gi, '')
    .replace(/<link\b[^>]*rel="preconnect"[^>]*nitrocdn[^>]*>/gi, '')
    .replace(/\snitro-exclude(?:="[^"]*")?/gi, '')
    // deferred styles are parked in a <noscript> and re-inserted by the loader: put them back in place
    .replace(/<noscript\b[^>]*\bid="nitro-deferred-styles"[^>]*>([\s\S]*?)<\/noscript>/gi, '$1')
    .replace(/<[a-z]+\b[^>]*\bid="nitro-deferred-styles-marker"[^>]*>(?:<\/[a-z]+>)?/gi, '')
    .replace(/\s(?:onload|onerror)="NPRL\.[^"]*"/g, '');
  // lazy media: nitro-lazy-src/srcset/poster → real attributes
  out = out.replace(/<(img|source|video|iframe)\b[^>]*\bnitro-lazy[^>]*>/gi, (tag) => {
    const get = (n) => { const m = tag.match(new RegExp(`\\snitro-lazy-${n}="([^"]*)"`, 'i')); return m && m[1]; };
    let t = tag;
    for (const n of ['src', 'srcset', 'poster']) {
      const v = get(n);
      if (v == null) continue;
      t = t.replace(new RegExp(`\\s${n}="[^"]*"`, 'i'), '').replace(/<([a-z]+)/i, `<$1 ${n}="${v}"`);   // drop the placeholder first
    }
    return t;
  });
  return out.replace(/\snitro-(?:lazy-(?:srcset|src|poster|empty|bg|render)|og-src)(?![\w-])(?:="[^"]*")?/gi, '')
    .replace(/\sdata-nitro-[a-z-]+(?:="[^"]*")?/gi, '')
    .replace(/\sclass="([^"]*)"/g, (m, c) => (/\bnitro-lazy\b/.test(c) ? ` class="${c.replace(/\s*\bnitro-lazy\b/g, '').trim()}"` : m));
}
