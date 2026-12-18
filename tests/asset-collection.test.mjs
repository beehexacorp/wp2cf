// Asset-collection correctness:
//  #21 URLs ending at a U+202F (narrow no-break space) are no longer cut; broken-link pages are de-duped
//  #35 ASSET_EXT covers .webmanifest / .lottie / modern media
//  #45 commented-out <script src>/<link> is not collected or reported broken
//  #22 root files (robots.txt with Sitemap repointed, favicon.ico) are migrated into public/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Assets } from '../skills/wp2cf/lib/assets.mjs';
import { exportMock } from './mock-wp.mjs';

const NNBSP = ' ';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');
const runNode = (f, a) => new Promise((resolve, reject) =>
  execFile('node', [path.join(scripts, f), ...a], { maxBuffer: 1 << 26 },
    (e, out, err) => (e ? reject(Object.assign(e, { stdout: out, stderr: err })) : resolve(out))));

test('#21/#35/#45 collect() keeps U+202F filenames, new extensions, and skips commented-out assets', () => {
  const a = new Assets({ origin: 'https://example.com', hosts: new Set(['example.com', 'www.example.com']), publicDir: tmp('wp2cf-collect-'), basePath: '/' });
  a.collect(
    `<img src="/wp-content/uploads/2023/cropped-Screenshot-at-5.30.58${NNBSP}PM-32x32.png">` +
    `<link rel="manifest" href="/site.webmanifest">` +
    `<a href="/anim/hero.lottie">x</a>` +
    `<video src="/media/clip.mov"></video>` +
    `<!-- commented out: <script src="/wp-content/ghost.js"></script> -->`);
  const q = a.queue;
  assert.ok(q.has(`/wp-content/uploads/2023/cropped-Screenshot-at-5.30.58${NNBSP}PM-32x32.png`), 'U+202F filename captured whole');
  assert.ok(q.has('/site.webmanifest'), '.webmanifest is an asset');
  assert.ok(q.has('/anim/hero.lottie'), '.lottie is an asset');
  assert.ok(q.has('/media/clip.mov'), '.mov is an asset');
  assert.ok(!q.has('/wp-content/ghost.js'), 'commented-out script is not collected');
});

test('#22 robots.txt (Sitemap repointed) and favicon.ico are migrated into public/', async () => {
  const ws = tmp('wp2cf-root-');
  const result = await exportMock(ws);
  const robots = fs.readFileSync(path.join(ws, 'public/robots.txt'), 'utf8');
  assert.match(robots, /Disallow: \/wp-admin\//, 'old crawl rules kept');
  assert.doesNotMatch(robots, /page-sitemap\.xml/, 'old Sitemap line removed');
  assert.match(robots, /^Sitemap: https?:\/\/[^\s]+\/sitemap\.xml$/m, 'Sitemap repointed to the new /sitemap.xml');
  assert.ok(fs.existsSync(path.join(ws, 'public/favicon.ico')), 'favicon.ico copied');
  assert.ok(result.rootFiles.includes('/robots.txt') && result.rootFiles.includes('/favicon.ico'), 'root files reported in export.json');
});

test('#21/#45 verify ignores commented + U+202F-named links, de-dupes pages, still catches real breaks', async () => {
  const ws = tmp('wp2cf-verify-');
  fs.mkdirSync(path.join(ws, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'migration'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'content/_data'), { recursive: true });
  const icon = `img-at-5.30.58${NNBSP}PM.png`;
  fs.writeFileSync(path.join(ws, 'dist/ok.png'), '');
  fs.writeFileSync(path.join(ws, 'dist', icon), ''); // served file whose name contains U+202F
  fs.writeFileSync(path.join(ws, 'dist/index.html'),
    `<!doctype html><html><body>` +
    `<img src="/ok.png">` +
    `<link rel="icon" href="/${icon}">` +                       // #21: href must not be cut at U+202F
    `<img src="/missing.png"><img src="/missing.png">` +        // real break, referenced twice on one page
    `<!-- <script src="/ghost.js"></script> --></body></html>`); // #45: commented, must be ignored
  fs.writeFileSync(path.join(ws, 'migration/crawl.json'), JSON.stringify({ pages: {} }));
  fs.writeFileSync(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: 'https://example.com', hosts: ['example.com', 'www.example.com'], sitemapPaths: [] }));
  fs.writeFileSync(path.join(ws, 'content/_data/site.json'), JSON.stringify({ basePath: '/' }));

  await runNode('verify.mjs', ['--out', ws]); // exits 0 (no missingOld / truncation)
  const v = JSON.parse(fs.readFileSync(path.join(ws, 'migration/verify.json'), 'utf8'));
  const brokenTargets = v.brokenSample.map((b) => b.target);
  assert.deepEqual(brokenTargets, ['/missing.png'], 'only the real break is reported');
  assert.equal(v.brokenInternal, 1);
  const onMissing = v.brokenSample[0].on;
  assert.deepEqual(onMissing, ['/index.html'], 'the same page is listed once, not per occurrence');
});
