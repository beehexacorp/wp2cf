#!/usr/bin/env node
// Step 5 — verify the build (dist/) against the old site. Usage: verify.mjs --out <workspace>
// Checks: every crawled URL + every old-sitemap URL is served (file or redirect), internal links/assets resolve,
// Workers static-asset limits. Writes migration/verify.json; exit 1 if any old URL would 404.
import fs from 'node:fs';
import path from 'node:path';
import { args, readJSON, writeJSON, workspace } from '../lib/util.mjs';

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
// sample runs only promise their 3 target pages
const oldPaths = new Set(crawl.sample ? crawl.sample.targets.filter((p) => crawl.pages[p])
  : [...Object.keys(crawl.pages), ...(survey.sitemapPaths || [])].filter((p) => p.startsWith(basePath)));
for (const p of oldPaths) if (!served(p)) missingOld.push(p);

// internal links / assets in built HTML
const broken = new Map(); // target -> [pages]
const htmlFiles = [...files.keys()].filter((f) => f.endsWith('.html'));
const re = /(?:href|src|data-src|poster)=["'](\/(?!\/)[^"'#?\s]*)|srcset=["']([^"']+)["']|url\((?:['"]?)(\/(?!\/)[^'")?#]+)/g;
for (const f of htmlFiles) {
  const html = fs.readFileSync(path.join(dist, f), 'utf8');
  for (const m of html.matchAll(re)) {
    const targets = m[2] ? m[2].split(',').map((s) => s.trim().split(/\s+/)[0]).filter((s) => s.startsWith('/') && !s.startsWith('//')) : [m[1] || m[3]];
    for (let t of targets) {
      try { t = decodeURI(t.replace(/&amp;/g, '&')); } catch {}
      if (!t || served(t)) continue;
      if (!broken.has(t)) broken.set(t, []);
      if (broken.get(t).length < 3) broken.get(t).push(f);
    }
  }
}
// CSS url() references
for (const f of [...files.keys()].filter((f) => f.endsWith('.css'))) {
  const css = fs.readFileSync(path.join(dist, f), 'utf8');
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    const u = m[1].trim();
    if (u.startsWith('data:') || /^(https?:)?\/\//.test(u) || u.startsWith('#')) continue;
    const t = path.posix.normalize(u.startsWith('/') ? u : path.posix.join(path.posix.dirname(f), u)).split(/[?#]/)[0];
    if (!served(t)) { if (!broken.has(t)) broken.set(t, []); if (broken.get(t).length < 3) broken.get(t).push(f); }
  }
}

const big = [...files].filter(([, s]) => s > 25 * 1024 * 1024).map(([f]) => f);
const formsPages = readJSON(path.join(ws.root, 'migration/index.json'), []).filter((i) => i.forms).map((i) => i.permalink);
const result = {
  oldUrls: oldPaths.size,
  oldUrlsServed: oldPaths.size - missingOld.length,
  coverage: oldPaths.size ? +(100 * (oldPaths.size - missingOld.length) / oldPaths.size).toFixed(2) : 0,
  missingOld: missingOld.slice(0, 200),
  brokenInternal: broken.size,
  brokenSample: [...broken].slice(0, 100).map(([t, pages]) => ({ target: t, on: pages })),
  distFiles: files.size,
  fileLimitOk: files.size <= 20000,
  filesOver25MB: big,
  assetsLeftOnOrigin: assetsJson.problems.filter((p) => p.status === 'too-large').map((p) => p.path),
  pagesWithForms: formsPages.length,
  redirects: redirects.length,
};
writeJSON(path.join(ws.root, 'migration/verify.json'), result);
console.log(JSON.stringify({ ...result, missingOld: result.missingOld.slice(0, 20), brokenSample: result.brokenSample.slice(0, 20) }, null, 2));
process.exit(missingOld.length || big.length || !result.fileLimitOk ? 1 : 0);
