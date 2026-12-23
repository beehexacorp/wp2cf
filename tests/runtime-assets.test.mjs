// Files that only a running page asks for (#19, #89, #94): the URL is put together by JavaScript, so no HTML/CSS mentions it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { Assets } from '../skills/wp2cf/lib/assets.mjs';
import { captureRuntimeAssets } from '../skills/wp2cf/lib/runtime.mjs';

const require = createRequire(new URL('../skills/wp2cf/scripts/compare.mjs', import.meta.url));
let hasPlaywright = true;
try { require.resolve('playwright'); } catch { hasPlaywright = false; }

const FILES = {
  '/': '<!doctype html><body><div style="height:4000px"></div><div id="v">x</div><script src="/wp-content/app.js"></script><script type="module" src="/wp-content/m.js"></script></body>',
  // name composed at run time, loaded on start
  '/wp-content/app.js': `const add = (n) => { const s = document.createElement('script'); s.src = '/wp-content/chunks/' + n + '.min.js'; document.body.append(s); };
    add('dia' + 'log');
    new IntersectionObserver((e, o) => { if (e[0].isIntersecting) { add('vi' + 'deo'); o.disconnect(); } }).observe(document.getElementById('v'));`,
  '/wp-content/m.js': `import('./consent.' + 'abc.js');`,
  '/wp-content/consent.abc.js': 'export default 1;',
  '/wp-content/chunks/dialog.min.js': '1',
  '/wp-content/chunks/video.min.js': '1',
  '/post/': '<!doctype html><body><script src="/wp-content/post.js"></script></body>',
  '/wp-content/post.js': `fetch('/wp-admin/admin-ajax.php', { method: 'POST', body: 'a=1' }).catch(() => {}); navigator.sendBeacon('/beacon', 'x');`,
};

test('#19 #89 #94 files the running page asks for are downloaded', { skip: !hasPlaywright && 'playwright not installed' }, async () => {
  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (!(p in FILES)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' });
    res.end(FILES[p]);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-rt-'));
  try {
    const assets = new Assets({ origin, hosts: new Set(['127.0.0.1']), publicDir });
    const r = await captureRuntimeAssets({ assets, urls: [`${origin}/`], settle: 800 });
    await assets.flush();
    for (const f of ['chunks/dialog.min.js', 'chunks/video.min.js', 'consent.abc.js']) assert.ok(fs.existsSync(path.join(publicDir, 'wp-content', f)), f);
    assert.equal(r.pages, 1);
    assert.ok(r.found >= 3, JSON.stringify(r));
  } finally { server.close(); fs.rmSync(publicDir, { recursive: true, force: true }); }
});

test('visiting the old site never sends it anything but GET requests', { skip: !hasPlaywright && 'playwright not installed' }, async () => {
  const sent = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') sent.push(`${req.method} ${req.url}`);
    const p = req.url.split('?')[0];
    res.writeHead(p in FILES ? 200 : 404, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' });
    res.end(FILES[p] || '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-rt-'));
  try {
    const assets = new Assets({ origin, hosts: new Set(['127.0.0.1']), publicDir });
    await captureRuntimeAssets({ assets, urls: [`${origin}/post/`], settle: 500 });
    assert.deepEqual(sent, []);
  } finally { server.close(); fs.rmSync(publicDir, { recursive: true, force: true }); }
});
