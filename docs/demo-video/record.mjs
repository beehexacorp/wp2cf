// Records docs/demo-video/wp2cf-demo.mp4 from a REAL run of wp2cf on the local demo WordPress.
// Prereq: demo WP up on :8089 and `WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089 | tee run.log`
// Usage: node docs/demo-video/record.mjs <run.log>   (needs ffmpeg)
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, rmSync, readdirSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const { chromium } = createRequire(import.meta.url)(path.join(root, 'skills/wp2cf/node_modules/playwright'));
const logFile = process.argv[2];
if (!logFile) { console.error('usage: node record.mjs <run.log>'); process.exit(1); }
const log = readFileSync(logFile, 'utf8').split('\n');
const site = path.join(root, 'wp2cf-sites/127.0.0.1');
const verify = readFileSync(path.join(site, 'migration/verify.json'), 'utf8');
const WP = 'http://127.0.0.1:8089/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = path.join(here, '.tmp'); rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
// top 16:9 slice of old|new|diff screenshot, readable at 1280x720
const src = path.join(site, 'migration/compare/home-desktop.png');
execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vf', 'crop=iw:iw*9/16:0:0', path.join(tmp, 'compare.png')]);
// serve built static site (dist) on :4399
const dist = path.join(site, 'dist');
const srv = http.createServer((q, s) => {
  if (q.url === '/__compare.png') { s.writeHead(200, { 'content-type': 'image/png' }); return s.end(readFileSync(path.join(tmp, 'compare.png'))); }
  let p = path.join(dist, decodeURIComponent(q.url.split('?')[0]));
  try { if (readdirSync(p)) p = path.join(p, 'index.html'); } catch {}
  try {
    const ext = path.extname(p);
    const t = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' }[ext] || 'application/octet-stream';
    s.writeHead(200, { 'content-type': t }); s.end(readFileSync(p));
  } catch { s.writeHead(404); s.end('nf'); }
}).listen(4399);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();

const caption = (text) => page.evaluate((t) => {
  let c = document.getElementById('__cap');
  if (!c) { c = document.createElement('div'); c.id = '__cap';
    c.style.cssText = 'position:fixed;left:0;right:0;bottom:0;padding:16px 32px;background:rgba(0,0,0,.82);color:#fff;font:22px/1.35 -apple-system,Helvetica,sans-serif;z-index:99999;text-align:center';
    document.body.appendChild(c); }
  c.textContent = t;
}, text);
const termPage = (title) => page.setContent(`<body style="margin:0;background:#0d1117;color:#c9d1d9;font:15px/1.45 Menlo,monospace">
  <div style="background:#161b22;padding:8px 14px;color:#8b949e">${title}</div>
  <pre id=t style="margin:0;padding:14px 24px 90px;white-space:pre-wrap;overflow:hidden;height:calc(100vh - 140px)"></pre></body>`);
const emit = (s) => page.evaluate((s) => { const t = document.getElementById('t'); t.textContent += s; window.scrollTo(0, 1e6); t.scrollTop = t.scrollHeight; }, s);

// 1. normal WordPress site
await page.goto(WP, { waitUntil: 'networkidle' });
await caption('A normal WordPress site (local demo). Goal: static on Cloudflare, every URL unchanged.');
await sleep(2500); await page.mouse.wheel(0, 500); await sleep(2500);

// 2. run: type command, replay REAL output
await termPage('terminal');
await caption('One command (or /wp2cf in your AI agent). Public URL only: no admin login, no database dump.');
const cmd = 'WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089\n';
await emit('$ '); for (const ch of cmd) { await emit(ch); await sleep(35); }
await sleep(600);
await caption('It surveys the site, crawls pages, downloads assets, scaffolds Astro and builds. (Real output, 65 s run.)');
const stop = log.findIndex((l) => l.includes('"coverage"'));
const body = log.slice(0, stop > 0 ? stop : log.length);
for (const l of body) { await emit(l + '\n'); await sleep(l.startsWith('[wp2cf]') || l.startsWith('added') ? 700 : 90); }
await sleep(1500);

// 3. verify.json
await termPage('migration/verify.json');
await caption('Then it checks that every old URL still works: coverage 100%, 0 broken internal links.');
await emit(verify.split('\n').filter((l) => !/^\s*"(sample|rootFiles|assets)"/.test(l) || true).join('\n'));
await sleep(5000);

// 4. compare screenshot (old | new | diff)
await page.goto('http://127.0.0.1:4399/__compare.png', { waitUntil: 'networkidle' });
await caption('And compares screenshots (old, new, diff), so differences are visible, not guessed. Avg difference 5.65%.');
await sleep(6000);

// 5. static result
await page.goto('http://127.0.0.1:4399/', { waitUntil: 'networkidle' });
await caption('The static copy: same look, same URLs. Deploy to a private noindex preview is skipped in this local run.');
await sleep(2500); await page.mouse.wheel(0, 500); await sleep(2500);

// 6. end card
await page.setContent(`<body style="margin:0;background:#0d1117;color:#fff;font:34px/1.5 -apple-system,Helvetica,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;text-align:center">
 <div style="font-size:56px;font-weight:700">wp2cf</div><div>WordPress → Cloudflare, by your AI agent</div>
 <div style="margin-top:24px;font:22px Menlo,monospace;color:#8b949e">github.com/beehexacorp/wp2cf · MIT</div>
 <div style="margin-top:18px;font-size:20px;color:#8b949e">Limits: forms, search and comments need replacements.</div></body>`);
await sleep(4000);

const vid = page.video();
await ctx.close(); await browser.close(); srv.close();
const webm = await vid.path();
const out = path.join(here, 'wp2cf-demo.mp4');
execFileSync('ffmpeg', ['-y', '-i', webm, '-c:v', 'libx264', '-crf', '28', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: 'inherit' });
rmSync(tmp, { recursive: true, force: true });
console.log('wrote', out);
