#!/usr/bin/env node
// Step 4b — files that only a running page asks for: webpack/Elementor chunks, relative ES module imports, consent/GTM scripts
// with generated names (#19 #89 #94). No HTML or CSS names them, so the export cannot find them. Usage:
//   runtime-assets.mjs --out <workspace> [--n 12]      (after `astro build`)
// Serves dist/ locally, opens sample pages in Chromium, downloads every same-site asset that answered 404 from the old site
// into public/ and dist/, and repeats until nothing new is found. Only what loading and scrolling a page requests is seen:
// files requested on click (some lightboxes, popups) can still be missing. Writes migration/runtime-assets.json.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { args, log, readJSON, writeJSON, workspace } from '../lib/util.mjs';
import { Assets } from '../lib/assets.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch {
  try { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
  catch { console.error('[runtime-assets] Playwright not installed, skipped'); process.exit(0); }
}

const a = args();
const ws = workspace(path.resolve(a.out || '.'));
const dist = path.join(ws.root, 'dist');
const survey = readJSON(ws.survey);
const basePath = readJSON(path.join(ws.data, 'site.json'), {}).basePath || '/';
const byKind = new Map();
for (const i of readJSON(path.join(ws.root, 'migration/index.json'), [])) if (!byKind.has(i.kind)) byKind.set(i.kind, i.permalink);
const paths = [...new Set([basePath, ...byKind.values()])].slice(0, Number(a.n || 12));

const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2' };
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
  let file = path.join(dist, path.posix.normalize(p));
  if (p.endsWith('/')) file = path.join(file, 'index.html');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const local = `http://127.0.0.1:${server.address().port}`;

const assets = new Assets({ origin: survey.origin, hosts: new Set(survey.hosts), publicDir: ws.public, basePath });
const tried = new Set();
const browser = await chromium.launch();
try {
  // each round can reveal the next level (a module importing a module); the cap stops a page that invents new names forever
  for (let round = 0; round < 5; round++) {
    const wanted = new Set();
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport });
      await ctx.route('**/*', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort())); // never submit anything
      for (const p of paths) {
        const page = await ctx.newPage();
        page.on('response', (res) => {
          const u = new URL(res.url());
          if (u.origin !== local || res.status() !== 404) return;
          let q; try { q = decodeURIComponent(u.pathname); } catch { return; }
          if (assets.isAsset(q) && !tried.has(q)) wanted.add(q);
        });
        try {
          await page.goto(new URL(encodeURI(p), local).href, { waitUntil: 'load', timeout: 30000 });
          await page.mouse.move(10, 10); await page.mouse.wheel(0, 500); await page.keyboard.press('Shift'); // wake delay-JS loaders
          await page.evaluate(async () => { for (let y = 0; y < Math.min(document.body.scrollHeight, 16000); y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 100)); } });
          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        } catch (e) { log('runtime-assets: could not load', p, e.message.split('\n')[0]); }
        await page.close();
      }
      await ctx.close();
    }
    if (!wanted.size) break;
    for (const q of wanted) { tried.add(q); assets.queue.add(q); }
    await assets.flush();
    for (const [q, status] of assets.seen) {
      if (status !== 'ok' || !fs.existsSync(path.join(ws.public, q))) continue;
      fs.mkdirSync(path.dirname(path.join(dist, q)), { recursive: true });
      fs.copyFileSync(path.join(ws.public, q), path.join(dist, q));
    }
  }
} finally {
  await browser.close();
  server.close();
}

const result = {
  fetched: [...assets.seen].filter(([, s]) => s === 'ok').map(([p]) => p),
  missing: assets.problems().map((x) => x.path),
};
writeJSON(path.join(ws.root, 'migration/runtime-assets.json'), result);
log(`runtime assets: ${result.fetched.length} fetched, ${result.missing.length} still missing`);
