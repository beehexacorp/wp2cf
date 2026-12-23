#!/usr/bin/env node
// Step 3 — scaffold the Astro project in the workspace and generate Cloudflare config.
// Usage: scaffold.mjs --out <workspace> [--name wp-example-com] [--force]
// Template files are copied only if missing (keeps the agent's later template fixes) unless --force.
// Always regenerates: wrangler.jsonc, public/_redirects, public/_headers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFormsConfig } from '../lib/forms.mjs';
import { args, log, readJSON, writeFile, workspace, slugify, siteHosts, sitemapRedirects, termFeedRedirects } from '../lib/util.mjs';

// Strip // line and /* */ block comments (respecting string literals) so JSONC parses as JSON.
function stripJsonc(s) {
  let out = '', inStr = false, q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += s[++i] ?? ''; continue; }
      if (c === q) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; q = c; out += c; continue; }
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return out;
}
const parseJsonc = (s) => JSON.parse(stripJsonc(s).replace(/,(\s*[}\]])/g, '$1'));
const readLocal = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '');

const a = args();
if (!a.out) { console.error('usage: scaffold.mjs --out <dir>'); process.exit(2); }
const ws = workspace(path.resolve(a.out));
const survey = readJSON(ws.survey);
const index = readJSON(path.join(ws.root, 'migration/index.json'), []);
const redirects = readJSON(path.join(ws.root, 'migration/redirects.json'), []);
const tpl = path.join(path.dirname(fileURLToPath(import.meta.url)), '../template');
const host = new URL(survey.origin).hostname.replace(/^www\./, '');
const name = a.name || `wp-${slugify(host)}`.slice(0, 54);

// copy template
function copy(src, dst) {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copy(s, d); }
    else if (a.force || !fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}
copy(tpl, ws.root);
const pkgPath = path.join(ws.root, 'package.json');
fs.writeFileSync(pkgPath, fs.readFileSync(pkgPath, 'utf8').replace('__NAME__', name));

// trailing-slash policy from the real permalinks
const withSlash = index.filter((i) => i.permalink.endsWith('/')).length;
const htmlHandling = withSlash >= index.length / 2 ? 'auto-trailing-slash' : 'drop-trailing-slash';

const wrangler = {
  $schema: 'node_modules/wrangler/config-schema.json',
  name,
  compatibility_date: '2026-11-01',
  workers_dev: true,
  assets: { directory: './dist', not_found_handling: '404-page', html_handling: htmlHandling },
  // Golive: add { "pattern": "<domain>", "custom_domain": true } routes once the zone is in this Cloudflare account.
  routes: [],
  env: { preview: { name: `${name}-preview`, workers_dev: true, routes: [] } },
};
// Preview on your own zone: WP2CF_PREVIEW_ZONE=example.net → <site-slug>.example.net (one label deep, so the
// zone's free Universal SSL certificate covers it). Without it the preview lives on workers.dev only.
const zone = process.env.WP2CF_PREVIEW_ZONE;
const previewHost = zone ? `${slugify(host)}.${zone}` : null;
if (previewHost) wrangler.env.preview.routes = [{ pattern: previewHost, custom_domain: true }];
// Forms: when migration/forms.json has converted forms, a Worker receives them (POST /__wp2cf/forms/<id>).
// Sites without converted forms keep the plain static-assets config.
const formsDef = readJSON(path.join(ws.root, 'migration/forms.json'), null);
const formsLocal = readJSON(path.join(ws.root, 'forms.local.json'), {});
const formsRes = resolveFormsConfig({ forms: formsDef, local: formsLocal, env: process.env, siteHost: host, extraHosts: previewHost ? [previewHost] : [] });
const workerDir = path.join(ws.root, 'worker');
if (formsRes.convertible) {
  wrangler.main = 'worker/index.mjs';
  wrangler.assets.binding = 'ASSETS';
  wrangler.assets.run_worker_first = ['/__wp2cf/*'];
  if (formsRes.usesEmail) { wrangler.send_email = [{ name: 'EMAIL' }]; wrangler.env.preview.send_email = [{ name: 'EMAIL' }]; }
  // preview has no onboarded sender domain until go-live: accept + log, do not send, unless forms.local.json says previewSend: true
  if (!formsLocal.previewSend) wrangler.env.preview.vars = { FORMS_DRY_RUN: '1' };
  writeFile(path.join(workerDir, 'forms.config.json'), JSON.stringify(formsRes.config, null, 2) + '\n');
  if (a.force || !fs.existsSync(path.join(workerDir, 'index.mjs'))) fs.copyFileSync(path.join(tpl, 'worker/index.mjs'), path.join(workerDir, 'index.mjs'));
}
const existing = path.join(ws.root, 'wrangler.jsonc');
if (fs.existsSync(existing)) {
  // keep routes the agent/owner added at go-live; fail loudly rather than silently dropping them
  let old;
  try { old = parseJsonc(fs.readFileSync(existing, 'utf8')); }
  catch (e) {
    console.error(`[wp2cf] cannot parse existing wrangler.jsonc (${e.message}).\n` +
      `Fix its JSON and re-run; refusing to regenerate it so go-live "routes" are not lost.`);
    process.exit(1);
  }
  wrangler.routes = old.routes || [];
  if (!previewHost) wrangler.env.preview.routes = old.env?.preview?.routes || [];
}
writeFile(existing, `// Generated by wp2cf (scaffold.mjs). Static assets Worker; preview: npm run deploy:preview\n${JSON.stringify(wrangler, null, 2)}\n`);

// _redirects: crawl-observed redirects + WordPress endpoints that change on a static site
const norm = (p) => p.replace(/\/+$/, '');
const lines = [];
const seen = new Set();
for (const [from, to] of redirects) {
  if (norm(from) === norm(to) || seen.has(from)) continue; // trailing-slash only: Worker html_handling does it
  if (/[\s?#]/.test(from)) continue;
  seen.add(from);
  lines.push(`${encodeURI(from)} ${to.startsWith('http') ? to : encodeURI(to)} 301`);
}
const base = survey.origin && readJSON(path.join(ws.data, 'site.json'))?.basePath || '/';
const fixed = [
  [`${base}feed`, '/feed.xml'], [`${base}feed/`, '/feed.xml'], [`${base}rss`, '/feed.xml'],
  ['/wp-sitemap.xml', '/sitemap.xml'], ['/sitemap_index.xml', '/sitemap.xml'], ['/post-sitemap.xml', '/sitemap.xml'], ['/page-sitemap.xml', '/sitemap.xml'],
  ...(survey.origin ? termFeedRedirects(Object.values(readJSON(path.join(ws.data, 'taxonomies.json'), {})).flat(), survey.origin, siteHosts(survey.origin)) : []),
  ...(survey.origin ? sitemapRedirects(survey.sitemap?.sources, survey.origin, siteHosts(survey.origin)) : []),
  ['/wp-admin', base], ['/wp-login.php', base], ['/wp-admin/*', base], // exact rules before the splat (wrangler warns otherwise)
].filter(([f]) => !seen.has(f)).map(([f, t]) => `${f} ${t} ${f.startsWith('/wp-') && !f.includes('sitemap') ? 302 : 301}`);
// one rule per source path: the Cloudflare API rejects duplicates (the site's sitemap sources repeat the fixed ones)
const sources = new Set();
const all = [...fixed, ...lines].filter((l) => { const f = l.split(' ')[0]; return !sources.has(f) && sources.add(f); });
if (all.length > 2000) log(`WARNING: ${all.length} redirects > 2000 static limit; truncating (see migration/redirects.json)`);
// Hand-added redirects live in public/_redirects.local and are kept across re-runs; they go first (first match wins).
const localRedirects = readLocal(path.join(ws.public, '_redirects.local'));
writeFile(path.join(ws.public, '_redirects'),
  `# Generated by wp2cf. Add manual redirects to public/_redirects.local (merged here, kept across re-runs).\n` +
  (localRedirects ? `${localRedirects}\n` : '') +
  `${all.slice(0, 2000).join('\n')}\n`);

// Hand-added headers live in public/_headers.local and are kept across re-runs.
const localHeaders = readLocal(path.join(ws.public, '_headers.local'));
writeFile(path.join(ws.public, '_headers'), `# Generated by wp2cf. Add manual headers to public/_headers.local (merged here, kept across re-runs).
/wp-content/uploads/*
  Cache-Control: public, max-age=31536000, immutable
/wp-content/themes/*
  Cache-Control: public, max-age=604800
/wp-content/plugins/*
  Cache-Control: public, max-age=604800
/wp-includes/*
  Cache-Control: public, max-age=604800
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
${localHeaders ? `${localHeaders}\n` : ''}`);

log(`scaffolded ${name} (html_handling ${htmlHandling}, ${all.length} redirects${formsRes.convertible ? `, forms Worker: ${formsRes.convertible} form(s)` : ''})`);
for (const f of formsRes.problems.noSink) log(`WARNING form ${f} has no recipient: set "to" in forms.local.json (or WP2CF_FORMS_TO); verify will fail`);
if (formsRes.convertible && formsRes.usesEmail && !formsLocal.previewSend) log('NOTE forms: preview runs in dry-run (no mail sent) until the sender domain is onboarded to Cloudflare Email Sending; set "previewSend": true in forms.local.json to send from preview');
console.log(JSON.stringify({ name, htmlHandling, redirects: all.length, previewUrl: previewHost ? `https://${previewHost}` : null }));
