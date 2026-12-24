#!/usr/bin/env node
// Step 6 — visual comparison old vs new. Usage:
//   compare.mjs --out <workspace> --target <http://localhost:8787 | https://preview…workers.dev> [--n 12] [--paths /a/,/b/] [--css-wait 16] [--retry-429 20]
// Picks sample URLs (home + one per page kind + random), screenshots both sites at desktop (1366) and mobile (390),
// computes % of differing pixels, writes migration/compare/<slug>-<vp>.png (old | new | diff side by side)
// and migration/compare/report.json. The agent then LOOKS at the worst images and fixes templates/CSS.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { args, challengePage, readJSON, writeJSON, workspace, compareFileName, hostBlockedBy, isFontAwesomeKitHost, serveFontAwesomeAs } from '../lib/util.mjs';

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

// max seconds to wait for delayed CSS (Perfmatters wakes it on interaction or after 15 s); 0 = don't wait
const CSS_WAIT_MS = (Number.isFinite(Number(a['css-wait'])) && a['css-wait'] !== true ? Number(a['css-wait']) : 16) * 1000;
// seconds to wait before shooting a page again when its own CSS/JS/images were rate limited (HTTP 429)
const RETRY_429_MS = (Number.isFinite(Number(a['retry-429'])) && a['retry-429'] !== true ? Number(a['retry-429']) : 20) * 1000;
const VIEWPORTS = [{ name: 'desktop', width: 1366, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
const MAX_H = 5000;      // composite PNG shows at most this many px (the diff % covers the whole page)
const MAX_CAPTURE = 16000; // screenshot/scroll cap for extremely tall pages
// A/B-testing scripts (survey.abTesting) only run on the live domain and rewrite the page there (#40): block them on BOTH sides.
const AB_BLOCK = a['keep-ab'] ? [] : (survey.abTesting || []);
if (AB_BLOCK.length) console.error(`[compare] blocking A/B-testing hosts on both sides: ${AB_BLOCK.join(', ')} (--keep-ab to allow)`);
const browser = await chromium.launch();

// <img> still showing a lazy-load placeholder or broken after the scroll above. Both sides are scrolled the same way, so a
// pixel diff cannot see an image that is missing on BOTH (e.g. its lazy-load script was lost): compare the counts instead.
// Runs in the page. Images of non-active slides (swiper, hidden tabs) are not counted: they legitimately stay lazy.
function unloadedImages() {
  const lazyAttr = (i) => [...i.attributes].some((x) => /^data-(lazy-)?(src|srcset)$|^data-lazy/.test(x.name));
  const bad = [];
  let total = 0;
  for (const i of document.images) {
    const r = i.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(i).visibility === 'hidden') continue;
    if (i.closest('.swiper-slide:not(.swiper-slide-active), [hidden], [aria-hidden="true"]')) continue;
    total++;
    const src = i.currentSrc || i.src;
    const placeholder = /^data:image\/(svg|gif)/.test(src) && lazyAttr(i);
    if (placeholder || (i.complete && i.naturalWidth === 0 && src)) bad.push((i.getAttribute('data-lazy-src') || i.getAttribute('data-src') || src).slice(0, 160));
  }
  return { total, unloaded: bad.length, urls: [...new Set(bad)].slice(0, 100) };
}

// A rate-limited page renders unstyled: the difference would be blamed on the migration. Retry once, then leave the pair out.
async function shot(ctx, url) {
  let r = await capture(ctx, url);
  if (!r.throttled) return r;
  await new Promise((res) => setTimeout(res, RETRY_429_MS));
  r = await capture(ctx, url);
  return r.throttled ? { buf: null, status: `blocked: HTTP 429 on ${r.throttled} sub-resource(s)` } : r;
}

async function capture(ctx, url) {
  const page = await ctx.newPage();
  const host = new URL(url).host;
  let throttled = 0; // only the page's own host: a rate-limited third-party tracker does not break the rendering
  page.on('response', (res) => { if (res.status() === 429 && new URL(res.url()).host === host && ['stylesheet', 'script', 'image', 'font'].includes(res.request().resourceType())) throttled++; });
  try {
    const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => page.goto(url, { waitUntil: 'load', timeout: 45000 }));
    // an error page or a bot-challenge interstitial must not be diffed as if it were the real page
    const status = resp ? resp.status() : 0;
    const blocked = (status >= 400 ? `HTTP ${status}` : null)
      || challengePage({ headers: resp ? resp.headers() : {}, title: await page.title(), html: await page.content() });
    if (blocked) return { buf: null, status: `blocked: ${blocked}` };
    // fire the events "delay JS until interaction" plugins (WP Rocket, Perfmatters, …) wait for,
    // then let the delayed scripts load — otherwise both sides are screenshotted before any JS runs
    await page.mouse.move(10, 10);
    await page.mouse.wheel(0, 200);
    await page.evaluate(() => { document.dispatchEvent(new Event('touchstart', { bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true })); });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    // Perfmatters "delay CSS" (<link data-pmdelayedstyle>, no href until woken) also has a 15 s fallback timer: if the events above
    // did not wake it (or woke it late), wait for it — screenshotting before the sheets apply shows unstyled forms/cards on one side only
    if (CSS_WAIT_MS > 0) await page.waitForFunction(() => [...document.querySelectorAll('link[data-pmdelayedstyle]')].every((l) => l.getAttribute('href')), { timeout: CSS_WAIT_MS }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    // trigger lazy-loaded images and reveal-on-scroll sections, then return to top; freeze animations.
    // Reveal-on-scroll (Alpine x-reveal, AOS, IntersectionObserver) needs each element to stay in the viewport for a moment: on
    // actuate.agency a 600 px / 150 ms scroll revealed 4 of 24 sections, 250 px / 300 ms revealed all 24. With the fast scroll which
    // sections were visible depended on timing, so the same page differed from run to run. Step = a third of the viewport.
    // The page also grows while it is scrolled (5.2k -> 7.6k px): keep going until the height has been stable for a few checks at the
    // bottom. scroll-behavior:auto: a smooth-scrolling theme would still be animating back to the top when the screenshot is taken,
    // which puts fixed/sticky headers in the middle of the capture.
    await page.addStyleTag({ content: 'html,body{scroll-behavior:auto!important}' });
    await page.evaluate(async ([cap, step, pause]) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      let y = 0, last = -1, stable = 0;
      while (y < cap) {
        window.scrollTo(0, y); await wait(pause);
        const h = document.documentElement.scrollHeight;
        if (y + step < h) { y += step; continue; }
        stable = h === last ? stable + 1 : 0; last = h;
        if (stable >= 3) break;
        await wait(200);
      }
      window.scrollTo(0, 0); await wait(100);
    }, [MAX_CAPTURE, Math.round(page.viewportSize().height / 3), 250]);
    // wait until every image actually finished loading (lazy-load needs it), bounded
    await page.waitForFunction(() => [...document.images].every((i) => i.complete), { timeout: 8000 }).catch(() => {});
    const images = await page.evaluate(unloadedImages);
    // Cookie / consent banners and their dimming backdrops appear on one side only (the new site has no consent script, or the banner is
    // timing dependent): a dimmed hero or a modal counts as a huge diff. Hide any fixed element whose text is about cookies/consent.
    await page.evaluate(() => {
      const re = /\bcookies?\b|\bconsent\b|we value your privacy|privacy (settings|preferences)/i;
      for (const e of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(e);
        if (cs.position !== 'fixed') continue;
        if (re.test(e.innerText || e.getAttribute('aria-label') || '')) { e.style.setProperty('display', 'none', 'important'); continue; }
        // the dimming backdrop of a modal is a separate empty element: near full-viewport, translucent background, no text/media inside
        const m = /rgba?\(([^)]+)\)/.exec(cs.backgroundColor); const a = (m ? (m[1].split(',')[3] === undefined ? 1 : +m[1].split(',')[3]) : 0) * cs.opacity; // CookieYes dims with opacity, not an alpha colour
        const r = e.getBoundingClientRect();
        if (a > 0.05 && a < 0.95 && r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9 && !(e.innerText || '').trim() && !e.querySelector('img,video,canvas,svg,iframe')) e.style.setProperty('display', 'none', 'important');
      }
    });
    // content-visibility:auto (actuate.agency sections) leaves everything outside the viewport unpainted in a fullPage screenshot taken from
    // scrollY 0: the old site's mobile capture was blank below ~2.6k px while the new one (no such rule) rendered, a ~10% bogus diff
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;content-visibility:visible!important}' });
    await page.waitForTimeout(600);
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    // capture the WHOLE page (was: top 5000 px only, which hid every break below the fold)
    const buf = await page.screenshot(h > MAX_CAPTURE
      ? { fullPage: true, clip: { x: 0, y: 0, width: page.viewportSize().width, height: MAX_CAPTURE } }
      : { fullPage: true });
    return { buf, height: h, images, throttled, status: 'ok' };
  } catch (e) { return { buf: null, status: e.message.slice(0, 120) }; }
  finally { await page.close(); }
}

// pixel diff + side-by-side composite in a blank page canvas
async function composite(ctx, oldBuf, newBuf, file) {
  const page = await ctx.newPage();
  const res = await page.evaluate(async ([o, n, maxH]) => {
    const load = (b64) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + b64; });
    const [A, B] = await Promise.all([load(o), load(n)]);
    // diff the WHOLE page (a missing/extra region on one side counts against the white canvas);
    // the composite PNG shows at most the top maxH px so the files stay reviewable
    const w = Math.max(A.width, B.width), hFull = Math.max(A.height, B.height), hImg = Math.min(hFull, maxH);
    const ca = new OffscreenCanvas(w, hFull), cb = new OffscreenCanvas(w, hFull);
    const xa = ca.getContext('2d'), xb = cb.getContext('2d');
    xa.fillStyle = xb.fillStyle = '#fff'; xa.fillRect(0, 0, w, hFull); xb.fillRect(0, 0, w, hFull);
    xa.drawImage(A, 0, 0); xb.drawImage(B, 0, 0);
    const out = new OffscreenCanvas(w * 3 + 20, hImg); const xo = out.getContext('2d');
    xo.fillStyle = '#888'; xo.fillRect(0, 0, w * 3 + 20, hImg);
    xo.drawImage(ca, 0, 0); xo.drawImage(cb, w + 10, 0);
    let bad = 0; const CHUNK = 2000;
    for (let y = 0; y < hFull; y += CHUNK) {
      const ch = Math.min(CHUNK, hFull - y);
      const da = xa.getImageData(0, y, w, ch).data, db = xb.getImageData(0, y, w, ch).data;
      const visH = Math.max(0, Math.min(ch, hImg - y)); // rows of this chunk that fit in the composite PNG
      const diff = visH > 0 ? xo.createImageData(w, visH) : null;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
        const row = (i / 4 / w) | 0;
        if (d > 48) { bad++; if (diff && row < visH) { diff.data[i] = 255; diff.data[i + 1] = 0; diff.data[i + 2] = 0; diff.data[i + 3] = 255; } }
        else if (diff && row < visH) { const g = (da[i] + da[i + 1] + da[i + 2]) / 3; diff.data[i] = diff.data[i + 1] = diff.data[i + 2] = 200 + g / 5; diff.data[i + 3] = 255; }
      }
      if (diff) xo.putImageData(diff, w * 2 + 20, y);
    }
    const blob = await out.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { pct: +(100 * bad / (w * hFull)).toFixed(2), png: btoa(s), hA: A.height, hB: B.height };
  }, [oldBuf.toString('base64'), newBuf.toString('base64'), MAX_H]);
  fs.writeFileSync(file, Buffer.from(res.png, 'base64'));
  await page.close();
  return res;
}

const report = [];
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, userAgent: vp.name === 'mobile' ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' : undefined });
  if (AB_BLOCK.length) await ctx.route((u) => hostBlockedBy(u.href, AB_BLOCK), (r) => r.abort());
  // only for kit sites: any route turns Playwright's HTTP cache off, and lazy images are then shot blank
  if (survey.fontAwesomeKit) await ctx.route((u) => isFontAwesomeKitHost(u.href), serveFontAwesomeAs(new URL(survey.origin).origin));
  for (const p of paths) {
    const oldUrl = new URL(encodeURI(p), survey.origin).href;
    const newUrl = new URL(encodeURI(p), a.target).href;
    const [o, n] = [await shot(ctx, oldUrl), await shot(ctx, newUrl)];
    const file = path.join(outDir, compareFileName(p, vp.name));
    let r = { path: p, viewport: vp.name, old: o.status, new: n.status };
    // a page whose JS runs a layout away (e.g. Salient masonry on mobile: 7,000,000 px tall) cannot be diffed meaningfully
    const runaway = o.buf && n.buf && Math.max(o.height, n.height) > 2 * MAX_CAPTURE && Math.max(o.height, n.height) > 10 * Math.min(o.height, n.height);
    if (runaway) r.unreliable = `${o.height > n.height ? 'old' : 'new'} page height ${Math.max(o.height, n.height)}px vs ${Math.min(o.height, n.height)}px: layout runaway on that side, not diffed`;
    else if (o.buf && n.buf) {
      const c = await composite(ctx, o.buf, n.buf, file);
      const delta = Math.abs(o.height - n.height);
      r = { ...r, diffPct: c.pct, heightOld: o.height, heightNew: n.height, image: path.relative(ws.root, file) };
      // a height difference means content was added or lost, even when the overlapping pixels match
      if (delta > Math.max(50, Math.round(Math.max(o.height, n.height) * 0.01))) r.heightMismatch = delta;
    }
    if (o.images && n.images) {
      r.imagesOld = o.images.unloaded; r.imagesNew = n.images.unloaded;
      // images stuck unloaded on the new site that load on the old one: a lazy-load / swiper script did not run.
      // By URL, not by count: the number of images a page leaves unloaded varies by one or two between runs on either side.
      const oldSet = new Set(o.images.urls), extra = n.images.urls.filter((u) => !oldSet.has(u));
      if (extra.length) r.imagesNotLoaded = { extra: extra.length, sample: extra.slice(0, 8) };
    }
    report.push(r);
    console.error(`[compare] ${vp.name} ${p} → ${r.unreliable ? `NOT DIFFED (${r.unreliable})` : `${r.diffPct ?? r.new}%`}${r.heightMismatch ? ` (height Δ${r.heightMismatch}px)` : ''}${r.imagesNotLoaded ? ` (${r.imagesNotLoaded.extra} more unloaded images than old: ${r.imagesNotLoaded.sample[0]})` : ''}`);
  }
  await ctx.close();
}
await browser.close();
report.sort((x, y) => (y.diffPct ?? 999) - (x.diffPct ?? 999));
writeJSON(path.join(outDir, 'report.json'), report);
const avg = report.filter((r) => r.diffPct != null).reduce((s, r, _, arr) => s + r.diffPct / arr.length, 0);
const blocked = report.filter((r) => /^blocked/.test(String(r.old)) || /^blocked/.test(String(r.new)));
for (const b of blocked) console.error(`[compare] WARNING ${b.viewport} ${b.path} not compared — old: ${b.old}, new: ${b.new}`);
const unreliable = report.filter((r) => r.unreliable);
for (const u of unreliable) console.error(`[compare] WARNING ${u.viewport} ${u.path} not compared — ${u.unreliable}`);
const imageProblems = report.filter((r) => r.imagesNotLoaded);
const heightMismatches = report.filter((r) => r.heightMismatch).length;
console.log(JSON.stringify({ samples: report.length, avgDiffPct: +avg.toFixed(2), blocked: blocked.length, unreliable: unreliable.length, heightMismatches, imageProblems: imageProblems.length, worst: report.slice(0, 6) }, null, 2));
