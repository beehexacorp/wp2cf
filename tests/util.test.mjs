import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativize, siteHosts, sitePath, slugify, frontmatter, hash } from '../skills/wp2cf/lib/util.mjs';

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
