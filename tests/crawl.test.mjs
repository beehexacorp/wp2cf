// Crawl coverage against tests/mock-wp.mjs (a local fake WordPress). Needs skills/wp2cf/node_modules (cheerio).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMock } from './mock-wp.mjs';

const read = (ws, f) => fs.readFileSync(path.join(ws, f), 'utf8');
const json = (ws, f) => JSON.parse(read(ws, f));
const fm = (html) => Object.fromEntries(html.match(/^---\n([\s\S]*?)\n---/)[1].split('\n').map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), JSON.parse(l.slice(i + 2))]; }));

test('full export follows Query Loop pagination, sitemaps and query redirects', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-crawl-'));
  const result = await exportMock(ws);
  const crawl = json(ws, 'migration/crawl.json');

  // variux.com case: /blogs/ pages 2 and 3 exist only as ?query-9-page=N
  assert.equal(crawl.queries['/blogs/query-9-page/2/'], '/blogs/?query-9-page=2');
  assert.equal(crawl.queries['/blogs/query-9-page/3/'], '/blogs/?query-9-page=3');
  for (let p = 1; p <= 5; p++) assert.ok(crawl.pages[`/post-${p}/`], `post-${p} crawled`);
  assert.match(read(ws, 'content/pages/blogs/query-9-page/2.html'), /post-3/);
  assert.match(read(ws, 'content/pages/blogs/query-9-page/3.html'), /post-5/);
  assert.equal(result.queryPages, 2);

  // links rewritten to the static pages (tracking params dropped)
  const blogs = read(ws, 'content/pages/blogs.html');
  assert.match(blogs, /href="\/blogs\/query-9-page\/2\/"/);
  assert.doesNotMatch(blogs.split('\n---\n')[1], /query-9-page=\d/);
  assert.match(read(ws, 'content/pages/blogs/query-9-page/3.html'), /href="\/blogs\/query-9-page\/2\/"/);

  // old URLs go to their new home
  assert.deepEqual(fm(blogs).queryAliases, { 'query-9-page=2': '/blogs/query-9-page/2/', 'query-9-page=3': '/blogs/query-9-page/3/' });
  assert.equal(fm(read(ws, 'content/pages/blogs/query-9-page/2.html')).queryOf, '/blogs/?query-9-page=2');
  assert.ok(crawl.redirects.some(([f, t]) => f === '/?p=12' && t === '/hello-world/'));
  const home = read(ws, 'content/pages/index.html');
  assert.equal(fm(home).queryAliases['p=12'], '/hello-world/');
  assert.match(home, /href="\/hello-world\/"/);

  // a query WordPress ignores is an alias, not a duplicate page; search/tracking are not followed
  assert.equal(crawl.aliases['/about/?page=2'], '/about/');
  assert.ok(!fs.existsSync(path.join(ws, 'content/pages/about/page')));
  assert.ok(!Object.values(crawl.queries).some((q) => /[?&]s=/.test(q)));

  // every sitemap root is read, not only the one in robots.txt
  assert.ok(crawl.pages['/orphan/'], 'page listed only in wp-sitemap.xml');
  assert.equal(crawl.truncated, 0);
});

test('--max-paginate stops an endless /page/N/ listing and redirects deeper pages to the base page (Houzez, oliversuites.com)', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-crawl-'));
  const result = await exportMock(ws, ['--max-paginate', '2'], { endless: true });
  const crawl = json(ws, 'migration/crawl.json');
  assert.ok(crawl.pages['/agency/'] && crawl.pages['/agency/page/2/']);
  assert.ok(!crawl.pages['/agency/page/3/'] && !crawl.pages['/agency/page/4/']);
  assert.ok(crawl.redirects.some(([f, t, s]) => f === '/agency/page/3/' && t === '/agency/' && s === 301));
  assert.equal(crawl.truncated, 0);
  assert.equal(result.crawlTruncated, 0);
});

test('hitting --max-pages is reported, not silent', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-crawl-'));
  const result = await exportMock(ws, ['--max-pages', '3']);
  assert.ok(result.crawlTruncated > 0);
  assert.ok(json(ws, 'migration/crawl.json').truncated > 0);
});

test('sample finds a listing page from links when REST and taxonomy sitemaps are missing (syde.com, #6)', async () => {
  // like syde.com: no REST API, sitemaps list posts/pages only → the listing must come from the homepage's links
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-crawl-'));
  const result = await exportMock(ws, ['--sample']);
  assert.equal(result.sample.length, 3, `3 sample pages, got ${result.sample.join(' , ')}`);
  assert.equal(result.sample[2], '/blogs/');
  assert.ok(fs.existsSync(path.join(ws, 'content/pages/blogs.html')));
});

test('Jetpack concatenated CSS/JS (/_static/??…) is saved under a static path (saucal.com, #5)', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-crawl-'));
  await exportMock(ws);
  const frags = read(ws, 'content/_data/fragments.json');
  assert.doesNotMatch(frags, /_static\/\?\?/, 'no fragment still points at a query-string URL');
  const css = frags.match(/\/_static\/wp2cf-[a-z0-9]+\.css/g), js = frags.match(/\/_static\/wp2cf-[a-z0-9]+\.js/g);
  assert.ok(css && js, 'link and script rewritten to static files');
  assert.equal(new Set(css).size, 1, 'same concat URL → one file (noscript copy included)');
  assert.match(read(ws, `public${css[0]}`), /\.mock-b\{background:url\(\/wp-content\/themes\/mock\/bg\.png\)\}/);
  assert.equal(read(ws, `public${js[0]}`), 'window.mockConcat=1;');
  assert.ok(fs.existsSync(path.join(ws, 'public/wp-content/themes/mock/bg.png')), 'url() inside the concatenated CSS downloaded');
  assert.deepEqual(json(ws, 'migration/assets.json').problems, []);
});
