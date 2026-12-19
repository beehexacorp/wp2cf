// #30: keep verification/app metas, redirect term feeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const cheerio = createRequire(new URL('../skills/wp2cf/package.json', import.meta.url))('cheerio');
import { HEAD_KEEP_META, termFeedRedirects } from '../skills/wp2cf/lib/util.mjs';

test('#30 head metas worth keeping are matched, tracking/noise are not', () => {
  const $ = cheerio.load(`<head>
    <meta name="google-site-verification" content="a"><meta name="facebook-domain-verification" content="b">
    <meta name="msvalidate.01" content="c"><meta name="p:domain_verify" content="d"><meta name="yandex-verification" content="e">
    <meta name="norton-safeweb-site-verification" content="f"><meta name="author" content="Jo">
    <meta name="msapplication-TileImage" content="/t.png"><meta name="msapplication-TileColor" content="#fff">
    <meta name="generator" content="WordPress"><meta name="description" content="d"><meta name="viewport" content="x"></head>`);
  const kept = $(HEAD_KEEP_META).toArray().map((e) => e.attribs.name);
  for (const n of ['google-site-verification', 'facebook-domain-verification', 'msvalidate.01', 'p:domain_verify', 'yandex-verification', 'norton-safeweb-site-verification', 'author', 'msapplication-TileImage', 'msapplication-TileColor'])
    assert.ok(kept.includes(n), n);
  assert.ok(!kept.includes('generator') && !kept.includes('description'));
});

test('#30 /category/x/feed/ etc. redirect to the term page', () => {
  const hosts = new Set(['stryde.com', 'www.stryde.com']);
  const r = termFeedRedirects([
    { link: 'https://www.stryde.com/category/ecommerce/' },
    { link: 'https://www.stryde.com/tag/seo/' },
    { link: 'https://www.stryde.com/author/jo/' },
    { link: 'https://elsewhere.com/category/x/' },
    { link: '' }, {},
  ], 'https://www.stryde.com', hosts);
  assert.deepEqual(r, [
    ['/category/ecommerce/feed', '/category/ecommerce/'], ['/category/ecommerce/feed/', '/category/ecommerce/'],
    ['/tag/seo/feed', '/tag/seo/'], ['/tag/seo/feed/', '/tag/seo/'],
    ['/author/jo/feed', '/author/jo/'], ['/author/jo/feed/', '/author/jo/'],
  ]);
  assert.deepEqual(termFeedRedirects(null, 'https://a.com', new Set(['a.com'])), []);
});
