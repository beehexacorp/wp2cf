import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativize, siteHosts, sitePath, queryPath, slugify, frontmatter, hash, basePathOf } from '../skills/wp2cf/lib/util.mjs';

const H = siteHosts('https://example.com');

test('relativize rewrites same-site absolute URLs only', () => {
  assert.equal(relativize('href="https://example.com"', H), 'href="/"');
  assert.equal(relativize('src="https://www.example.com/wp-content/a.jpg 300w, //example.com/b.jpg"', H), 'src="/wp-content/a.jpg 300w, /b.jpg"');
  assert.equal(relativize('"url":"https:\\/\\/example.com\\/x\\/"', H), '"url":"\\/x\\/"');
  assert.equal(relativize('url(https://example.com/f.woff)', H), 'url(/f.woff)');
  assert.equal(relativize('https://example.com?p=1', H), '/?p=1');
  assert.equal(relativize('https://example.com.evil.net/x', H), 'https://example.com.evil.net/x');
  assert.equal(relativize('https://notexample.com/a', H), 'https://notexample.com/a');
});

test('sitePath keeps path, drops query/hash, rejects other hosts', () => {
  assert.equal(sitePath('https://www.example.com/a/b/?x=1#y', 'https://example.com', H), '/a/b/');
  assert.equal(sitePath('../c/', 'https://example.com/a/b/', H), '/a/c/');
  assert.equal(sitePath('https://other.com/a', 'https://example.com', H), null);
  assert.equal(sitePath('mailto:x@example.com', 'https://example.com', H), null);
  assert.equal(sitePath('https://example.com/b%C3%A1nh/', 'https://example.com', H), '/bánh/');
});

test('slugify handles Vietnamese', () => {
  assert.equal(slugify('Bánh mì Đà Nẵng!'), 'banh-mi-da-nang');
});

test('frontmatter is JSON-valued YAML', () => {
  assert.equal(frontmatter({ a: 'x: y', b: [1], c: undefined }, '<p>hi</p>'), '---\na: "x: y"\nb: [1]\n---\n<p>hi</p>\n');
});

test('hash is stable', () => {
  assert.equal(hash('abc'), hash('abc'));
  assert.notEqual(hash('abc'), hash('abd'));
});

test('queryPath maps content queries to static paths, ignores tracking params', () => {
  const q = (u, b = 'https://example.com/blogs/') => queryPath(u, b, H);
  assert.deepEqual(q('?query-9-page=2'), { from: '/blogs/?query-9-page=2', to: '/blogs/query-9-page/2/', base: '/blogs/', key: 'query-9-page=2' });
  assert.equal(q('https://www.example.com/blogs/?query-9-page=3&utm_source=x').to, '/blogs/query-9-page/3/');
  assert.equal(q('/?paged=2').to, '/page/2/');
  assert.equal(q('/?page_id=5').to, '/page_id/5/');
  assert.equal(q('/news?p=12&cat=3').from, '/news?cat=3&p=12'); // sorted, stable key
  assert.equal(q('/news?p=12&cat=3').to, '/news/cat/3/p/12/');
  assert.equal(q('/?utm_source=x&fbclid=1'), null);
  assert.equal(q('/?s=hello'), null);           // search: not static content
  assert.equal(q('/a/?replytocom=5'), null);
  assert.equal(q('/a/'), null);
  assert.equal(q('https://other.com/?p=1'), null);
  assert.equal(q('/?p=<script>'), null);         // unsafe values never become paths
});

import { cssRefs } from '../skills/wp2cf/lib/util.mjs';
test('cssRefs ignores data URIs, nested svg url(#id), fragments', () => {
  const css = `a{background:url("data:image/svg+xml,%3Csvg%3E%3Cg clip-path='url(%23clip0_1)' mask='url(#m)'%3E%3C/g%3E%3C/svg%3E")}
b{background:url(img/a.png)}c{fill:url(#x)}d{fill:url(%23y)}@import "x.css";`;
  assert.deepEqual(cssRefs(css), ['img/a.png', 'x.css']);
});

test('basePathOf preserves subdirectory without trailing slash', () => {
  assert.equal(basePathOf('https://example.com/'), '/');
  assert.equal(basePathOf('https://example.com'), '/');
  assert.equal(basePathOf('https://example.com/blog/'), '/blog/');
  assert.equal(basePathOf('https://example.com/blog'), '/blog/');
  assert.equal(basePathOf('example.com/blog'), '/blog/');
  assert.equal(basePathOf('https://example.com/blog/index.php'), '/blog/');
});
