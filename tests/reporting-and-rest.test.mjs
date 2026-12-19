// #44 redirect loops, #41 private post types / query-string records, #31 seoPlugin + compare file names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { get, restRecordPath, isPrivateType, pickSeoPlugin, compareFileName, siteHosts } from '../skills/wp2cf/lib/util.mjs';

test('get(): a same-URL redirect loop is not retried and is flagged (#44)', async () => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(301, { location: req.url }); res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/font/NoSuchFile.ttf`;
  const t0 = Date.now();
  await assert.rejects(get(url, { tries: 4 }), (e) => e.redirectLoop === true);
  server.close();
  assert.ok(Date.now() - t0 < 1500, 'no backoff sleeps');
  assert.ok(hits <= 25, `one fetch only (got ${hits} hits)`);
});

test('restRecordPath: records whose link has a query string are not keyed by pathname (#41)', () => {
  const origin = 'https://www.ziffity.com'; const hosts = siteHosts(origin);
  assert.equal(restRecordPath(`${origin}/?post_type=wpcf7_contact_form&p=27506`, origin, hosts), null);
  assert.equal(restRecordPath(`${origin}/about/`, origin, hosts), '/about/');
  assert.equal(restRecordPath(`${origin}/`, origin, hosts), '/');
});

test('isPrivateType knows WordPress/plugin internals (#41)', () => {
  for (const s of ['wpcf7_contact_form', 'wp_block', 'acf-field-group', 'shop_order', 'nav_menu_item']) assert.equal(isPrivateType(s), true, s);
  for (const s of ['post', 'page', 'client_logos', 'product']) assert.equal(isPrivateType(s), false, s);
});

test('pickSeoPlugin names the SEO plugin, not aioseoTableOfContents (#31)', () => {
  assert.equal(pickSeoPlugin(['wp/v2', 'aioseoTableOfContents/v1', 'yoast/v1']), 'yoast/v1');
  assert.equal(pickSeoPlugin(['wp/v2', 'rankmath/v1']), 'rankmath/v1');
  assert.equal(pickSeoPlugin(['wp/v2', 'aioseo/v1']), 'aioseo/v1');
  assert.equal(pickSeoPlugin(['wp/v2', 'aioseoTableOfContents/v1']), null);
  assert.equal(pickSeoPlugin(undefined), null);
});

test('compareFileName: long paths with the same 80-char prefix get different files (#31)', () => {
  const a = '/blog/how-to-migrate-a-wordpress-site-to-cloudflare-workers-step-by-step-guide-part-1/';
  const b = '/blog/how-to-migrate-a-wordpress-site-to-cloudflare-workers-step-by-step-guide-part-2/';
  assert.notEqual(compareFileName(a, 'desktop'), compareFileName(b, 'desktop'));
  assert.equal(compareFileName(a, 'desktop'), compareFileName(a, 'desktop'));
  assert.match(compareFileName('/', 'mobile'), /^home-mobile\.png$/);
  assert.match(compareFileName('/about/', 'mobile'), /^about-[a-z0-9]+-mobile\.png$/);
});
