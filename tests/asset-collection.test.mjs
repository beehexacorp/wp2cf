// Asset-collection correctness:
//  #21 URLs ending at a U+202F (narrow no-break space) are no longer cut; broken-link pages are de-duped
//  #35 ASSET_EXT covers .webmanifest / .lottie / modern media
//  #45 commented-out <script src>/<link> is not collected or reported broken
//  Elementor background slideshow: image URLs only exist inside a JSON data-settings attribute (&quot;-encoded, \/-escaped)
//  #22 root files (robots.txt with Sitemap repointed, favicon.ico) are migrated into public/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Assets } from '../skills/wp2cf/lib/assets.mjs';
import { relativize } from '../skills/wp2cf/lib/util.mjs';
import * as cheerio from '../skills/wp2cf/node_modules/cheerio/dist/esm/index.js';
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

test('collect() finds images that only exist inside a JSON data-settings attribute (Elementor background slideshow)', () => {
  const a = new Assets({ origin: 'https://example.com', hosts: new Set(['example.com']), publicDir: tmp('wp2cf-collect-'), basePath: '/' });
  a.collect(`<div class="elementor-element" data-settings="{&quot;background_background&quot;:&quot;slideshow&quot;,&quot;background_slideshow_gallery&quot;:[{&quot;id&quot;:1,&quot;url&quot;:&quot;https:\\/\\/example.com\\/wp-content\\/uploads\\/2025\\/05\\/a-scaled.jpeg&quot;},{&quot;id&quot;:2,&quot;url&quot;:&quot;\\/wp-content\\/uploads\\/2025\\/05\\/b.png&quot;}],&quot;loop&quot;:&quot;yes&quot;}"></div>` +
    `<div data-x='{"u":"/wp-content/uploads/c.webp"}' data-y="{&#34;u&#34;:&#34;/wp-content/uploads/d.avif&#34;}"></div>`);
  for (const f of ['/wp-content/uploads/2025/05/a-scaled.jpeg', '/wp-content/uploads/2025/05/b.png', '/wp-content/uploads/c.webp', '/wp-content/uploads/d.avif']) assert.ok(a.queue.has(f), `${f} collected`);
  assert.ok(![...a.queue].some((p) => /quot|[{}]/.test(p)), 'no entity or JSON residue in a queued path');
});

test('webpack runtime chunks (Elementor webpack.runtime.min.js) are downloaded next to the runtime, also on a rerun', async () => {
  const H = 'a1b2c3d4e5f60718293a', H2 = '0726b2d81686a5392236';
  const files = {
    '/wp-content/plugins/elementor/assets/js/webpack.runtime.min.js':
      `(()=>{function __webpack_require__(e){};__webpack_require__.u=e=>216===e?"lightbox.${H}.bundle.min.js":786===e?"${H2}.bundle.min.js":void 0})();`,
    [`/wp-content/plugins/elementor/assets/js/lightbox.${H}.bundle.min.js`]: 'chunk-a',
    [`/wp-content/plugins/elementor/assets/js/${H2}.bundle.min.js`]: 'chunk-b',
    '/wp-content/plugins/other/plain.min.js': `var x="lightbox.${H}.bundle.min.js"`, // not a webpack runtime: nothing collected from it
  };
  const srv = http.createServer((req, res) => { const b = files[req.url]; res.writeHead(b ? 200 : 404); res.end(b || 'no'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const publicDir = tmp('wp2cf-chunks-');
  try {
    for (const round of [1, 2]) { // round 2: the runtime already exists in public/ (export --no-crawl)
      const a = new Assets({ origin, hosts: new Set(['127.0.0.1']), publicDir, basePath: '/' });
      a.collect('<script src="/wp-content/plugins/elementor/assets/js/webpack.runtime.min.js"></script>');
      await a.flush();
      assert.deepEqual(a.problems(), [], `round ${round}: no missing asset`);
      for (const f of [`lightbox.${H}.bundle.min.js`, `${H2}.bundle.min.js`])
        assert.ok(fs.existsSync(path.join(publicDir, 'wp-content/plugins/elementor/assets/js', f)), `round ${round}: ${f} downloaded`);
      fs.rmSync(path.join(publicDir, 'wp-content/plugins/elementor/assets/js', `lightbox.${H}.bundle.min.js`));
    }
    const b = new Assets({ origin, hosts: new Set(['127.0.0.1']), publicDir: tmp('wp2cf-chunks-'), basePath: '/' });
    b.collect('<script src="/wp-content/plugins/other/plain.min.js"></script>');
    await b.flush();
    assert.deepEqual([...b.seen.keys()], ['/wp-content/plugins/other/plain.min.js']);
  } finally { srv.close(); }
});

test('#79 images built by JS string concatenation ("/name.jpg" literal in theme JS) are downloaded from the theme image folder', async () => {
  const T = '/wp-content/themes/acme';
  const files = {
    [`${T}/assets/js/app.min.js`]: 'var A={img:"x"};el.src=A.img+"/warehouse.jpg";el.src=A.img+"/nope.png";var u="/robots.txt"',
    [`${T}/assets/img/logo.png`]: 'logo',            // referenced by the page: tells us the folder
    [`${T}/assets/img/warehouse.jpg`]: 'warehouse', // only named in the JS
    '/wp-content/plugins/other/img/warehouse.jpg': 'must-not-be-fetched',
  };
  const hits = [];
  const srv = http.createServer((req, res) => { hits.push(req.url); const b = files[req.url]; res.writeHead(b ? 200 : 404); res.end(b || 'no'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const publicDir = tmp('wp2cf-jsimg-');
  try {
    const a = new Assets({ origin: `http://127.0.0.1:${srv.address().port}`, hosts: new Set(['127.0.0.1']), publicDir, basePath: '/' });
    a.collect(`<script src="${T}/assets/js/app.min.js"></script><img src="${T}/assets/img/logo.png">`);
    await a.flush();
    assert.ok(fs.existsSync(path.join(publicDir, T, 'assets/img/warehouse.jpg')), 'warehouse.jpg downloaded');
    assert.deepEqual(a.problems(), [], 'unresolved guesses (nope.png) are not reported as problems');
    assert.ok(!hits.includes('/wp-content/plugins/other/img/warehouse.jpg'), 'only the same theme is searched');
  } finally { srv.close(); }
});

test('HTML inside an attribute, with < and > escaped by parse5 8: assets are still collected and the bare old host still made relative', () => {
  const hosts = new Set(['old.test']);
  const html = cheerio.load(`<div data-content='<img src=https://old.test/wp-content/uploads/a.jpg><p>https://old.test/wp-content/uploads/b.jpg</p>https://old.test<br>'>y</div>`, null, false).html();
  assert.match(html, /a\.jpg&gt;/, 'the serializer escapes < and > in attributes');
  const a = new Assets({ origin: 'https://old.test', hosts, publicDir: tmp('wp2cf-collect-'), basePath: '/' });
  a.collect(html);
  assert.deepEqual([...a.queue].sort(), ['/wp-content/uploads/a.jpg', '/wp-content/uploads/b.jpg']);
  assert.ok(!relativize(html, hosts).includes('old.test'), relativize(html, hosts));
});
