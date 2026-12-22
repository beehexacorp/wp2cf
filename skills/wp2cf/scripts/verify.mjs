#!/usr/bin/env node
// Step 5 — verify the build (dist/) against the old site. Usage: verify.mjs --out <workspace>
// Checks: every crawled URL + every old-sitemap URL is served (file or redirect), internal links/assets resolve,
// Workers static-asset limits. Writes migration/verify.json; exit 1 if any old URL would 404.
// --allow-partial: a deliberately capped crawl (--max-pages) is not an error, only a warning. For preview deploys; every URL that was
// not exported must still be served or redirected (e.g. to the old site), or the check fails as usual.
import fs from 'node:fs';
import path from 'node:path';
import { resolveFormsConfig } from '../lib/forms.mjs';
import { args, readJSON, writeJSON, workspace, queryPath, cssRefs } from '../lib/util.mjs';

const a = args();
const ws = workspace(path.resolve(a.out || '.'));
const dist = path.join(ws.root, 'dist');
if (!fs.existsSync(dist)) { console.error('no dist/ — run npm run build first'); process.exit(2); }
const survey = readJSON(ws.survey, {});
const crawl = readJSON(path.join(ws.root, 'migration/crawl.json'), { pages: {} });
const assetsJson = readJSON(path.join(ws.root, 'migration/assets.json'), { problems: [] });

// files in dist
const files = new Map(); // relative path -> size
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else files.set('/' + path.relative(dist, p).split(path.sep).join('/'), fs.statSync(p).size);
  }
})(dist);

// redirects (static + splat)
const redirects = [];
const rfile = path.join(dist, '_redirects');
if (fs.existsSync(rfile)) for (const l of fs.readFileSync(rfile, 'utf8').split('\n')) {
  const [from, to] = l.trim().split(/\s+/);
  if (from && !from.startsWith('#') && to) redirects.push([decodeURI(from), to]);
}
const redirected = (p) => redirects.some(([f]) => f === p || f === p.replace(/\/$/, '') || (f.endsWith('*') && p.startsWith(f.slice(0, -1))));

function served(p) {
  const clean = path.posix.normalize(p.split(/[?#]/)[0]);
  if (files.has(clean)) return 'file';
  const noSlash = clean.replace(/\/+$/, '');
  if (files.has(`${noSlash}/index.html`) || files.has(`${noSlash}.html`) || (clean === '/' && files.has('/index.html'))) return 'page';
  if (redirected(clean)) return 'redirect';
  return null;
}

const missingOld = [];
const basePath = readJSON(path.join(ws.data, 'site.json'), {}).basePath || '/';
const hosts = new Set(survey.hosts || []);
const origin = survey.origin || 'https://example.invalid';
// pages that were already gone on the old site (listed in its sitemap, but 404/410 when crawled)
const goneOnOld = new Set((crawl.failures || []).filter(([, s]) => s === 404 || s === 410 || s === 'redirect-loop').map(([p]) => p));
// sample runs only promise their 3 target pages
const oldPaths = new Set(crawl.sample ? crawl.sample.targets.filter((p) => crawl.pages[p])
  : [...Object.keys(crawl.pages).filter((p) => !crawl.queries?.[p]), ...(survey.sitemapPaths || []).filter((p) => !goneOnOld.has(p))].filter((p) => p.startsWith(basePath)));
for (const p of oldPaths) if (!served(p)) missingOld.push(p);

// old query URLs (/blogs/?query-9-page=2, /?p=12): a static host serves the base page for them, so they are
// covered only if the base page carries the alias script and the target exists
const htmlOf = (p) => { const n = p.replace(/\/+$/, ''); for (const f of [`${n}/index.html`, `${n}.html`, p === '/' ? '/index.html' : null]) if (f && files.has(f)) return fs.readFileSync(path.join(dist, f), 'utf8'); return ''; };
const aliasesOf = new Map(); // base path -> {key: target}
const aliases = (b) => {
  if (!aliasesOf.has(b)) { const m = htmlOf(b).match(/<script id="wp2cf-query-alias">[\s\S]*?\}\)\((\{[\s\S]*?\})\)<\/script>/); let o = {}; try { o = m ? JSON.parse(m[1]) : {}; } catch {} aliasesOf.set(b, o); }
  return aliasesOf.get(b);
};
const oldQueries = crawl.sample ? [] : [
  ...Object.values(crawl.queries || {}),
  ...(crawl.redirects || []).map(([f]) => f).filter((f) => f.includes('?')),
];
for (const from of new Set(oldQueries)) {
  oldPaths.add(from);
  const [b, key] = from.split('?');
  const t = aliases(b)[key];
  if (!t || !served(t)) missingOld.push(from);
}

// internal links / assets in built HTML
const broken = new Map(); // target -> [pages]
const htmlFiles = [...files.keys()].filter((f) => f.endsWith('.html'));
const queryLinks = new Map(); // links whose ?query selects content that a static host cannot serve
const qre = /<a\s[^>]*?href=["']([^"']*\?[^"']*)["']/g;
const re = /(?:href|src|data-src|poster)=["'](\/(?!\/)[^"'#? \t\n\r\f\v]*)|srcset=["']([^"']+)["']|url\((?:['"]?)(\/(?!\/)[^'")?#]+)/g;
for (const f of htmlFiles) {
  // Drop HTML comments: a commented-out <script src>/<link> is not a live link, so it is not a broken one.
  const html = fs.readFileSync(path.join(dist, f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const pageUrl = new URL(f.replace(/index\.html$/, ''), origin).href;
  for (const m of html.matchAll(qre)) {
    const q = queryPath(m[1].replace(/&amp;/g, '&'), pageUrl, hosts);
    if (!q || (aliases(q.base)[q.key] && served(aliases(q.base)[q.key]))) continue;
    if (!queryLinks.has(q.from)) queryLinks.set(q.from, []);
    if (!queryLinks.get(q.from).includes(f) && queryLinks.get(q.from).length < 3) queryLinks.get(q.from).push(f);
  }
  for (const m of html.matchAll(re)) {
    const targets = m[2] ? m[2].split(',').map((s) => s.trim().split(/\s+/)[0]).filter((s) => s.startsWith('/') && !s.startsWith('//')) : [m[1] || m[3]];
    for (let t of targets) {
      try { t = decodeURI(t.replace(/&amp;/g, '&')); } catch {}
      if (!t || served(t) || t.startsWith('/__wp2cf/')) continue; // /__wp2cf/*: answered by the forms Worker, not a file
      if (!broken.has(t)) broken.set(t, []);
      if (!broken.get(t).includes(f) && broken.get(t).length < 3) broken.get(t).push(f);
    }
  }
}
// CSS url() references
for (const f of [...files.keys()].filter((f) => f.endsWith('.css'))) {
  const css = fs.readFileSync(path.join(dist, f), 'utf8');
  for (const u of cssRefs(css)) {
    if (/^(https?:)?\/\//.test(u)) continue;
    const t = path.posix.normalize(u.startsWith('/') ? u : path.posix.join(path.posix.dirname(f), u)).split(/[?#]/)[0];
    if (!served(t)) { if (!broken.has(t)) broken.set(t, []); if (!broken.get(t).includes(f) && broken.get(t).length < 3) broken.get(t).push(f); }
  }
}

const big = [...files].filter(([, s]) => s > 25 * 1024 * 1024).map(([f]) => f);
const formsPages = readJSON(path.join(ws.root, 'migration/index.json'), []).filter((i) => i.forms).map((i) => i.permalink);
// Forms: converted forms need a recipient; unsupported ones must be acknowledged (with a reason) in forms.local.json. Never silent.
const formsDef = readJSON(path.join(ws.root, 'migration/forms.json'), null);
const formsRes = resolveFormsConfig({ forms: formsDef, local: readJSON(path.join(ws.root, 'forms.local.json'), {}), env: process.env, siteHost: new URL(origin).hostname.replace(/^www\./, '') });
const formsWorkerOk = !formsRes.convertible || fs.existsSync(path.join(ws.root, 'worker/forms.config.json'));
const formsFail = formsRes.problems.noSink.length + formsRes.problems.unacknowledged.length + formsRes.problems.badAck.length + (formsWorkerOk ? 0 : 1);
const formsReport = { converted: formsRes.convertible, ...(formsDef?.counts || {}), noRecipient: formsRes.problems.noSink, unsupportedUnacknowledged: formsRes.problems.unacknowledged, acknowledgementWithoutReason: formsRes.problems.badAck, partial: formsRes.problems.partial, ignored: formsRes.problems.ignored.length, workerConfigMissing: !formsWorkerOk };
for (const f of formsRes.problems.unacknowledged) console.error(`verify: form NOT converted (${f.plugin}): ${f.reasons.join('; ')} — on ${f.pages.slice(0, 3).join(', ')}. Fix, or acknowledge in forms.local.json: "acknowledged": { "${f.id}": "<reason>" }`);
for (const f of formsRes.problems.noSink) console.error(`verify: form ${f} has no recipient: set "to" in forms.local.json (or WP2CF_FORMS_TO) and re-run scaffold`);
if (!formsWorkerOk) console.error('verify: forms were converted but worker/forms.config.json is missing: run scaffold.mjs');
for (const f of formsRes.problems.partial) console.error(`verify: warning, form ${f.id} converted with losses: ${f.reasons.join('; ')}`);
const result = {
  forms: formsReport,
  oldUrls: oldPaths.size,
  oldUrlsServed: oldPaths.size - missingOld.length,
  coverage: oldPaths.size ? +(100 * (oldPaths.size - missingOld.length) / oldPaths.size).toFixed(2) : 0,
  missingOld: missingOld.slice(0, 200),
  goneOnOld: [...goneOnOld].slice(0, 100),
  crawlTruncated: crawl.truncated || 0,
  brokenInternal: broken.size,
  queryLinks: queryLinks.size, // links like ?query-9-page=2 that would show the base page's content
  queryLinksSample: [...queryLinks].slice(0, 50).map(([t, pages]) => ({ target: t, on: pages })),
  brokenSample: [...broken].slice(0, 100).map(([t, pages]) => ({ target: t, on: pages })),
  distFiles: files.size,
  fileLimitOk: files.size <= 20000,
  filesOver25MB: big,
  assetsLeftOnOrigin: assetsJson.problems.filter((p) => p.status === 'too-large').map((p) => p.path),
  pagesWithForms: formsPages.length,
  redirects: redirects.length,
  partial: !!(a['allow-partial'] && crawl.truncated),
};
writeJSON(path.join(ws.root, 'migration/verify.json'), result);
console.log(JSON.stringify({ ...result, missingOld: result.missingOld.slice(0, 20), brokenSample: result.brokenSample.slice(0, 20) }, null, 2));
if (result.partial) console.error(`verify: partial export allowed: ${crawl.truncated} URLs were not crawled; they must redirect before go-live (not a production-ready result)`);
process.exit(formsFail || missingOld.length || (!crawl.sample && queryLinks.size) || (crawl.truncated && !a['allow-partial']) || big.length || !result.fileLimitOk ? 1 : 0);
