// Compare-step accuracy:
//  #33 a bot-challenge / HTTP>=400 page is marked blocked, not diffed as the real page
//  #43 "delay JS until interaction" content is loaded before the screenshot
//  #48 the diff covers the whole page (not only the top 5000 px) and height mismatches are flagged
//  #13 images are awaited before the screenshot (covered by the same integration run)
// The integration test needs Playwright + Chromium next to the skill (run.sh installs them on first use)
// and skips itself when they are absent, so plain CI runs stay green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { challengePage } from '../skills/wp2cf/lib/util.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');

test('challengePage recognises Cloudflare interstitials and nothing else', () => {
  assert.equal(challengePage({ headers: { 'cf-mitigated': 'challenge' } }), 'cf-mitigated=challenge');
  assert.match(challengePage({ title: 'Just a moment...' }), /challenge page/);
  assert.match(challengePage({ title: 'coalitiontechnologies.com — Performing security verification' }), /challenge page/);
  assert.match(challengePage({ html: '<script>window._cf_chl_opt={}</script>' }), /challenge markup/);
  assert.equal(challengePage({ title: 'Hello world – Mock', html: '<p>regular page</p>' }), null);
  assert.equal(challengePage({}), null);
});

// ---- integration: two tiny sites, three paths ----
let hasBrowser = false;
try {
  const { chromium } = createRequire(path.join(scripts, 'x.mjs'))('playwright');
  hasBrowser = fs.existsSync(chromium.executablePath());
} catch {}

const page = (body, title = 'Page') =>
  `<!doctype html><html><head><title>${title}</title><style>body{margin:0}</style></head><body>${body}</body></html>`;
const tall = (h, blockColor) =>
  page(`<div style="height:5600px;background:#eee"></div><div style="height:300px;background:${blockColor}"></div><div style="height:${h - 5900}px;background:#eee"></div>`);
const serve = (routes) => new Promise((r) => {
  const s = http.createServer((req, res) => {
    const [status, body] = routes[req.url] || [404, page('nope')];
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  s.listen(0, '127.0.0.1', () => r({ origin: `http://127.0.0.1:${s.address().port}`, close: () => s.close() }));
});

test('compare: blocked challenge, below-5000px breaks and delay-JS are all handled', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const delayOld = page(`<div style="height:600px;background:#eee"></div><div id="hero" style="height:400px"></div>
<script>const f=()=>{document.getElementById('hero').style.background='#00f'};addEventListener('mousemove',f,{once:true});addEventListener('wheel',f,{once:true});</script>`);
  const delayNew = page('<div style="height:600px;background:#eee"></div><div id="hero" style="height:400px;background:#00f"></div>');
  const oldSite = await serve({
    '/below/': [200, tall(6200, '#f00')],
    '/blocked/': [403, page('Verifying…', 'Just a moment...')],
    '/delay/': [200, delayOld],
  });
  const newSite = await serve({
    '/below/': [200, tall(6800, '#0f0')], // different block below 5000px + 600px taller
    '/blocked/': [200, page('fine')],
    '/delay/': [200, delayNew],
  });
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-compare-'));
  fs.mkdirSync(path.join(ws, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: oldSite.origin }));
  try {
    await new Promise((resolve, reject) => execFile('node',
      [path.join(scripts, 'compare.mjs'), '--out', ws, '--target', newSite.origin, '--paths', '/below/,/blocked/,/delay/'],
      { maxBuffer: 1 << 26 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: err })) : resolve(out))));
    const report = JSON.parse(fs.readFileSync(path.join(ws, 'migration/compare/report.json'), 'utf8'));
    const d = (p) => report.find((r) => r.path === p && r.viewport === 'desktop');

    const blocked = d('/blocked/');
    assert.match(blocked.old, /^blocked: HTTP 403/, 'challenge page is not diffed'); // #33
    assert.equal(blocked.diffPct, undefined);

    const below = d('/below/');
    assert.ok(below.diffPct > 0.5, `break below 5000px is seen (diffPct ${below.diffPct})`); // #48
    assert.ok(below.heightMismatch > 400, `height delta flagged (${below.heightMismatch})`);  // #48

    const delay = d('/delay/');
    assert.ok(delay.diffPct < 0.5, `delay-JS content loaded on the old side (diffPct ${delay.diffPct})`); // #43
  } finally { oldSite.close(); newSite.close(); }
});

test('compare: an image stuck on its lazy-load placeholder on the new site only is reported', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const SVG = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%20200%20100'%3E%3C/svg%3E";
  const img = (extra) => `<img data-lazy-src="${PNG}" ${extra} style="display:block;width:200px;height:100px">`;
  // old: an IntersectionObserver lazy-loader swaps data-lazy-src into src; new: that script was lost, the placeholder stays
  const oldPage = page(`<div style="height:300px"></div>${img(`src="${SVG}"`)}<script>const io=new IntersectionObserver((es)=>es.forEach((e)=>{if(e.isIntersecting){e.target.src=e.target.dataset.lazySrc;io.unobserve(e.target)}}));document.querySelectorAll('img[data-lazy-src]').forEach((i)=>io.observe(i));</script>`);
  const newPage = page(`<div style="height:300px"></div>${img(`src="${SVG}"`)}`);
  const oldSite = await serve({ '/': [200, oldPage] });
  const newSite = await serve({ '/': [200, newPage] });
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-compare-img-'));
  fs.mkdirSync(path.join(ws, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: oldSite.origin }));
  try {
    await new Promise((resolve, reject) => execFile('node',
      [path.join(scripts, 'compare.mjs'), '--out', ws, '--target', newSite.origin, '--paths', '/'],
      { maxBuffer: 1 << 26 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: err })) : resolve(out))));
    const report = JSON.parse(fs.readFileSync(path.join(ws, 'migration/compare/report.json'), 'utf8'));
    const r = report.find((x) => x.viewport === 'desktop');
    assert.equal(r.imagesOld, 0, 'lazy image loaded on the old site');
    assert.equal(r.imagesNew, 1);
    assert.equal(r.imagesNotLoaded.extra, 1);
  } finally { oldSite.close(); newSite.close(); }
});

async function compareSites(oldHandler, newHandler, paths, extra = [], survey = {}) {
  const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r({ origin: `http://127.0.0.1:${s.address().port}`, close: () => s.close() })); });
  const oldSite = await listen(oldHandler), newSite = await listen(newHandler);
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-compare-x-'));
  fs.mkdirSync(path.join(ws, 'migration'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: oldSite.origin, ...survey }));
  try {
    await new Promise((resolve, reject) => execFile('node',
      [path.join(scripts, 'compare.mjs'), '--out', ws, '--target', newSite.origin, '--paths', paths, ...extra],
      { maxBuffer: 1 << 26 }, (e, out, err) => (e ? reject(Object.assign(e, { stderr: err })) : resolve(out))));
    return JSON.parse(fs.readFileSync(path.join(ws, 'migration/compare/report.json'), 'utf8'));
  } finally { oldSite.close(); newSite.close(); }
}
const html = (res, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };

test('compare: a modal backdrop made translucent with opacity is hidden (#88)', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const content = '<div style="height:600px;background:#eee"></div>';
  const overlay = '<div class="cky-overlay" style="position:fixed;inset:0;background:#000;opacity:.4"></div>';
  const report = await compareSites((q, s) => html(s, page(content + overlay)), (q, s) => html(s, page(content)), '/');
  const d = report.find((r) => r.viewport === 'desktop');
  assert.ok(d.diffPct < 0.5, `backdrop hidden (diffPct ${d.diffPct})`);
});

test('compare: a page whose stylesheet answers 429 is not compared, one that recovers on retry is (#93)', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const body = (css) => `<!doctype html><html><head><title>P</title><link rel="stylesheet" href="${css}"></head><body><div class="b"></div></body></html>`;
  const style = '.b{height:600px;background:#00f}';
  let hits = 0;
  const handler = (limit) => (req, res) => {
    if (req.url.endsWith('.css')) {
      if (limit && (req.url === '/limited.css' || hits++ === 0)) { res.writeHead(429); return res.end('slow down'); }
      res.writeHead(200, { 'content-type': 'text/css' }); return res.end(style);
    }
    html(res, body(req.url === '/limited/' ? '/limited.css' : '/once.css'));
  };
  const report = await compareSites(handler(true), handler(false), '/limited/,/once/', ['--retry-429', '0']);
  const d = (p) => report.find((r) => r.path === p && r.viewport === 'desktop');
  assert.match(d('/limited/').old, /^blocked: HTTP 429/);
  assert.equal(d('/limited/').diffPct, undefined);
  assert.equal(d('/once/').old, 'ok');
  assert.ok(d('/once/').diffPct < 0.5, `retried page is styled (diffPct ${d('/once/').diffPct})`);
});

// Playwright turns the HTTP cache off as soon as a route is registered, and lazy images are then shot blank.
test('compare: requests are only intercepted when the site uses a Font Awesome Kit', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const hitsWith = async (survey) => {
    let hits = 0;
    const handler = (q, s) => {
      if (q.url === '/data') { hits++; s.writeHead(200, { 'cache-control': 'max-age=600' }); return s.end('x'); }
      html(s, page("<script>fetch('/data').then((r) => r.text()).then(() => fetch('/data'))</script>"));
    };
    await compareSites((q, s) => html(s, page('')), handler, '/', [], survey);
    return hits;
  };
  assert.equal(await hitsWith({}), 2, 'one request per viewport: the second fetch comes from the cache');
  assert.equal(await hitsWith({ fontAwesomeKit: true }), 4, 'kit sites are intercepted');
});
