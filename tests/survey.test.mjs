// Survey plugin/risk detection against a local fake WordPress with REST namespaces and plugin assets only on subpages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const survey = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts/survey.mjs');
const page = (body, head = '') => `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body class="home">${body}</body></html>`;

function startSite({ rest = true } = {}) {
  let origin;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, origin);
    const send = (body, type = 'text/html') => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    const json = (o, h = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
    const wp = u.pathname.startsWith('/wp-json/') || u.searchParams.get('rest_route');
    const route = u.pathname.startsWith('/wp-json/') ? u.pathname.slice(8) || '/' : u.searchParams.get('rest_route');
    if (rest && wp) {
      if (route === '/') return json({ name: 'Mock', namespaces: ['wp/v2', 'oembed/1.0', 'quiz-survey-master/v1', 'wp-rocket/v1', 'redirection/v1', 'forminator/v1', 'wc/v3'] });
      if (route === '/wp/v2/types') return json({ post: { slug: 'post', rest_base: 'posts' }, page: { slug: 'page', rest_base: 'pages' }, qsm_quiz: { slug: 'qsm_quiz', rest_base: 'qsm_quiz' } });
      if (route === '/wp/v2/posts') return json([{ link: `${origin}/hello/` }], { 'x-wp-total': '1' });
      if (route === '/wp/v2/pages') return json([{ link: `${origin}/about/` }, { link: `${origin}/contact/` }], { 'x-wp-total': '2' });
      return json([], { 'x-wp-total': '0' });
    }
    switch (u.pathname) {
      case '/': return send(page('<p>home</p>', `<link rel="https://api.w.org/" href="${origin}/wp-json/"><link rel="stylesheet" href="/wp-content/themes/t/style.css"><script src="https://cdn-4.convertexperiments.com/v1/js/1-2.js"></script>`));
      case '/hello/': return send(page('<div id="respond"><form id="commentform"></form></div><iframe src="https://forms.newvendor.io/f/1"></iframe><form action="https://other.example/submit"><input name="e"></form><form action="/search" role="search"><input name="s"></form>',
        '<script src="https://js.hsforms.net/forms/embed/v2.js"></script><script>hbspt.forms.create({portalId:"1",formId:"2"});</script><script src="https://www.googletagmanager.com/gtm.js"></script><script src="/wp-content/plugins/js_composer/assets/js/x.js"></script><script src="https://kit.fontawesome.com/20892a2a5e.js" crossorigin="anonymous"></script>'));
      case '/about/': return send(page('<p>about</p>'));
      case '/contact/': return send(page('<form action="/x"><input name="a"></form>',
        '<script src="/wp-content/plugins/fluent-form/x.js"></script><script>var c={ajax:"/wp-admin/admin-ajax.php",r:"/wp-json/custom/v1/submit"};</script>'));
      case '/wp-sitemap.xml': return send(`<sitemapindex><sitemap><loc>${origin}/qsm_quiz-sitemap.xml</loc></sitemap></sitemapindex>`, 'application/xml');
      case '/qsm_quiz-sitemap.xml': return send(`<urlset><url><loc>${origin}/qsm_quiz/q1/</loc></url></urlset>`, 'application/xml');
      default: res.writeHead(404); res.end('nf');
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => { origin = `http://127.0.0.1:${server.address().port}`; r({ origin, close: () => server.close() }); }));
}

async function surveyOf(opts) {
  const site = await startSite(opts);
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-survey-'));
  try {
    await run('node', [survey, site.origin, '--out', ws], { maxBuffer: 1 << 24 });
    return JSON.parse(fs.readFileSync(path.join(ws, 'migration/survey.json'), 'utf8'));
  } finally { site.close(); }
}

test('detects plugins from subpage assets, REST namespaces and sitemap names', async () => {
  const s = await surveyOf();
  const r = s.risks.join('\n');
  assert.ok(s.plugins.includes('fluent-form'), 'plugin only loaded on /contact/ found');
  assert.match(r, /Fluent Forms/);
  assert.match(r, /Quiz Survey Master/);
  assert.equal(s.fontAwesomeKit, true, 'compare needs to know about the kit');
  assert.match(r, /Forminator/);
  assert.match(r, /WooCommerce/);
  assert.match(r, /Cache\/optimizer/);
  assert.match(r, /Redirect plugin/);
  assert.match(r, /Comment form/);
  assert.match(r, /\/contact\//);
  assert.ok(s.sampledPages.some((p) => p.url.endsWith('/hello/')) && s.sampledPages.some((p) => p.url.endsWith('/contact/')));
  assert.deepEqual(s.pluginSignals.postTypes.includes('qsm_quiz'), true);
});

test('flags admin-ajax and custom REST routes found in scripts', async () => {
  const s = await surveyOf();
  assert.equal(s.dynamicEndpoints.adminAjaxPages.length, 1);
  assert.deepEqual(s.dynamicEndpoints.restRoutes, ['custom/v1']);
  assert.match(s.risks.join('\n'), /admin-ajax\.php/);
});

test('REST disabled: falls back to sitemap and keeps risks without duplicates', async () => {
  const s = await surveyOf({ rest: false });
  assert.equal(s.rest, null);
  assert.match(s.risks[0], /REST API disabled/);
  assert.equal(new Set(s.risks).size, s.risks.length);
  assert.ok(s.pluginSignals && s.sampledPages && s.dynamicEndpoints, 'backward-compatible shape');
});

test('reports external embeds generically: named providers, unclassified hosts, ignored noise', async () => {
  const s = await surveyOf();
  const r = s.risks.join('\n');
  assert.match(r, /External embeds \(HubSpot, unclassified: forms\.newvendor\.io, unclassified: other\.example\)/);
  assert.ok(s.externalEmbeds.some((e) => e.provider === 'HubSpot' && e.via === 'inline'));
  assert.ok(s.externalEmbeds.some((e) => e.provider === 'HubSpot' && e.via === 'script' && e.hosts.includes('js.hsforms.net')));
  assert.ok(s.externalEmbeds.some((e) => e.provider === null && e.via === 'form-action' && e.hosts.includes('other.example')));
  assert.ok(!s.externalEmbeds.some((e) => e.hosts.some((h) => h.includes('googletagmanager'))), 'analytics ignored');
});

test('WPBakery gets a visual-check note including vc_grid / admin-ajax', async () => {
  const s = await surveyOf();
  assert.match(s.risks.join('\n'), /WPBakery.*vc_grid.*admin-ajax/);
});

test('#40 A/B-testing script is listed and flagged as expected compare noise', async () => {
  const s = await surveyOf();
  assert.deepEqual(s.abTesting, ['cdn-4.convertexperiments.com']);
  assert.match(s.risks.join('\n'), /A\/B-testing.*convertexperiments.*--keep-ab/);
});

test('a Font Awesome Kit is reported as possibly locked to the live domain (#95)', async () => {
  const s = await surveyOf();
  assert.ok(s.risks.some((r) => /Font Awesome Kit/.test(r) && /preview/.test(r)), JSON.stringify(s.risks));
});
