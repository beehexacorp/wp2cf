// #38 every surveyed sitemap path redirects to /sitemap.xml; #26 sample links with a content query go to the live site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sitemapRedirects, sampleLinksToOrigin, siteHosts } from '../skills/wp2cf/lib/util.mjs';

const run = promisify(execFile);
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');

test('sitemapRedirects: every surveyed sitemap file except /sitemap.xml itself (#38)', () => {
  const o = 'https://www.outerboxdesign.com';
  const r = sitemapRedirects([`${o}/sitemap_index.xml`, `${o}/case-studies-sitemap.xml`, `${o}/post-sitemap2.xml`, `${o}/sitemap.xml`, `${o}/wp-sitemap-posts-post-1.xml`], o, siteHosts(o));
  assert.deepEqual(r.map(([f]) => f).sort(), ['/case-studies-sitemap.xml', '/post-sitemap2.xml', '/sitemap_index.xml', '/wp-sitemap-posts-post-1.xml']);
  assert.ok(r.every(([, t]) => t === '/sitemap.xml'));
  assert.deepEqual(sitemapRedirects(undefined, o, siteHosts(o)), []);
});

test('scaffold writes a 301 for every surveyed sitemap (#38)', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-sm-'));
  fs.mkdirSync(path.join(ws, 'migration'), { recursive: true });
  const o = 'https://example.com';
  fs.writeFileSync(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: o, sitemap: { sources: [`${o}/sitemap_index.xml`, `${o}/category-sitemap.xml`, `${o}/author-sitemap.xml`] } }));
  fs.writeFileSync(path.join(ws, 'migration/index.json'), JSON.stringify([{ permalink: '/' }]));
  fs.writeFileSync(path.join(ws, 'migration/redirects.json'), '[]');
  await run('node', [path.join(scripts, 'scaffold.mjs'), '--out', ws]);
  const r = fs.readFileSync(path.join(ws, 'public/_redirects'), 'utf8');
  for (const f of ['/category-sitemap.xml', '/author-sitemap.xml', '/sitemap_index.xml']) assert.match(r, new RegExp(`^${f.replace(/[.]/g, '\\.')} /sitemap\\.xml 301$`, 'm'));
});

test('sampleLinksToOrigin: a link whose query selects content is not migrated, so it goes to the live site (#26)', () => {
  const origin = 'http://127.0.0.1:8901'; const hosts = siteHosts(origin);
  const keep = (p) => ['/', '/hello'].includes(p.replace(/\/+$/, '') || '/') || p.startsWith('/wp-content/');
  const out = sampleLinksToOrigin('<a href="/?p=12">s</a> <a href="/hello/">h</a> <a href="/gone/">g</a> <a href="/?s=x">q</a> <a href="/wp-content/a.css?ver=1">a</a>', { origin, hosts, keep });
  assert.match(out, /href="http:\/\/127\.0\.0\.1:8901\/\?p=12"/);
  assert.match(out, /href="\/hello\/"/);
  assert.match(out, /href="http:\/\/127\.0\.0\.1:8901\/gone\/"/);
  assert.match(out, /href="\/\?s=x"/, 'non-content query on a migrated path is left alone');
  assert.match(out, /href="\/wp-content\/a\.css\?ver=1"/);
});
