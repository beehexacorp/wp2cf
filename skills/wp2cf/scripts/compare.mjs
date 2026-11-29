#!/usr/bin/env node
// Step 6 — visual comparison old vs new. Usage:
//   compare.mjs --out <workspace> --target <http://localhost:8787 | https://preview…workers.dev> [--n 12] [--paths /a/,/b/]
// Picks sample URLs (home + one per page kind + random), screenshots both sites at desktop (1366) and mobile (390),
// computes % of differing pixels, writes migration/compare/<slug>-<vp>.png (old | new | diff side by side)
// and migration/compare/report.json. The agent then LOOKS at the worst images and fixes templates/CSS.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { args, readJSON, writeJSON, workspace, slugify } from '../lib/util.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }

const a = args();
const ws = workspace(path.resolve(a.out || '.'));
if (!a.target) { console.error('usage: compare.mjs --out <dir> --target <url>'); process.exit(2); }
const survey = readJSON(ws.survey);
const index = readJSON(path.join(ws.root, 'migration/index.json'), []);
const outDir = path.join(ws.root, 'migration/compare');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

let paths;
if (a.paths) paths = String(a.paths).split(',');
else {
  const n = Number(a.n || 12);
  const byKind = new Map();
  for (const i of index) if (!byKind.has(i.kind)) byKind.set(i.kind, i.permalink);
  const set = new Set([readJSON(path.join(ws.data, 'site.json'), {}).basePath || '/', ...byKind.values()]);
  const rest = index.map((i) => i.permalink).filter((p) => !set.has(p));
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  while (set.size < n && rest.length) set.add(rest.splice(Math.floor(rnd() * rest.length), 1)[0]);
  paths = [...set];
}

const VIEWPORTS = [{ name: 'desktop', width: 1366, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
const MAX_H = 5000;
const browser = await chromium.launch();

async function shot(ctx, url) {
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => page.goto(url, { waitUntil: 'load', timeout: 45000 }));
    // trigger lazy-loaded images, then return to top; freeze animations
    await page.evaluate(async () => { for (let y = 0; y < Math.min(document.body.scrollHeight, 5000); y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } window.scrollTo(0, 0); });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    await page.waitForTimeout(600);
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    const buf = await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: page.viewportSize().width, height: Math.min(h, 5000) } });
    return { buf, height: h, status: 'ok' };
  } catch (e) { return { buf: null, status: e.message.slice(0, 120) }; }
  finally { await page.close(); }
}

// pixel diff + side-by-side composite in a blank page canvas
async function composite(ctx, oldBuf, newBuf, file) {
  const page = await ctx.newPage();
  const res = await page.evaluate(async ([o, n, maxH]) => {
    const load = (b64) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + b64; });
    const [A, B] = await Promise.all([load(o), load(n)]);
    const w = Math.max(A.width, B.width), h = Math.min(Math.max(A.height, B.height), maxH);
    const ca = new OffscreenCanvas(w, h), cb = new OffscreenCanvas(w, h);
    const xa = ca.getContext('2d'), xb = cb.getContext('2d');
    xa.fillStyle = xb.fillStyle = '#fff'; xa.fillRect(0, 0, w, h); xb.fillRect(0, 0, w, h);
    xa.drawImage(A, 0, 0); xb.drawImage(B, 0, 0);
    const da = xa.getImageData(0, 0, w, h).data, db = xb.getImageData(0, 0, w, h).data;
    const out = new OffscreenCanvas(w * 3 + 20, h); const xo = out.getContext('2d');
    xo.fillStyle = '#888'; xo.fillRect(0, 0, w * 3 + 20, h);
    xo.drawImage(ca, 0, 0); xo.drawImage(cb, w + 10, 0);
    const diff = xo.createImageData(w, h); let bad = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
      if (d > 48) { bad++; diff.data[i] = 255; diff.data[i + 1] = 0; diff.data[i + 2] = 0; diff.data[i + 3] = 255; }
      else { const g = (da[i] + da[i + 1] + da[i + 2]) / 3; diff.data[i] = diff.data[i + 1] = diff.data[i + 2] = 200 + g / 5; diff.data[i + 3] = 255; }
    }
    xo.putImageData(diff, w * 2 + 20, 0);
    const blob = await out.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { pct: +(100 * bad / (w * h)).toFixed(2), png: btoa(s), hA: A.height, hB: B.height };
  }, [oldBuf.toString('base64'), newBuf.toString('base64'), MAX_H]);
  fs.writeFileSync(file, Buffer.from(res.png, 'base64'));
  await page.close();
  return res;
}

const report = [];
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, userAgent: vp.name === 'mobile' ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' : undefined });
  for (const p of paths) {
    const oldUrl = new URL(encodeURI(p), survey.origin).href;
    const newUrl = new URL(encodeURI(p), a.target).href;
    const [o, n] = [await shot(ctx, oldUrl), await shot(ctx, newUrl)];
    const file = path.join(outDir, `${p.replace(/^\/+|\/+$/g, '') ? slugify(p) : 'home'}-${vp.name}.png`);
    let r = { path: p, viewport: vp.name, old: o.status, new: n.status };
    if (o.buf && n.buf) {
      const c = await composite(ctx, o.buf, n.buf, file);
      r = { ...r, diffPct: c.pct, heightOld: o.height, heightNew: n.height, image: path.relative(ws.root, file) };
    }
    report.push(r);
    console.error(`[compare] ${vp.name} ${p} → ${r.diffPct ?? r.new}%`);
  }
  await ctx.close();
}
await browser.close();
report.sort((x, y) => (y.diffPct ?? 999) - (x.diffPct ?? 999));
writeJSON(path.join(outDir, 'report.json'), report);
const avg = report.filter((r) => r.diffPct != null).reduce((s, r, _, arr) => s + r.diffPct / arr.length, 0);
console.log(JSON.stringify({ samples: report.length, avgDiffPct: +avg.toFixed(2), worst: report.slice(0, 6) }, null, 2));
