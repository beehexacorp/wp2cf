// Same header/footer must dedupe to ONE shell even when pages differ in page-specific noise
// (Gravity Forms self-action + browser class, WP Rocket location hash + LazyLoad). Cases from outerboxdesign.com.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMock } from './mock-wp.mjs';

test('page-specific noise in the chrome does not split shells', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-shell-'));
  await exportMock(ws);
  const shells = JSON.parse(fs.readFileSync(path.join(ws, 'content/_data/shells.json'), 'utf8'));
  // the tiny mock already splits into a few shells on content-diff grounds (4 before the noise was added)
  assert.ok(Object.keys(shells).length <= 4, Object.values(shells).map((s) => s.sample).join(', '));
  const chrome = Object.values(shells).map((sh) => sh.before + sh.after).join('\n');
  assert.ok(!chrome.includes('data-rocket-location-hash'));
  assert.ok(!chrome.includes('data-lazy-src') && !chrome.includes('<noscript>') && !chrome.includes('data:image/svg'));
  assert.ok(chrome.includes('gf_browser_chrome') && !chrome.includes('gf_browser_unknown'));
  assert.ok(chrome.includes('action="/__wp2cf-self__"'));
  assert.ok(chrome.includes('role="search" method="get" action="/"'), 'search form keeps its endpoint');
  assert.ok(!/id="brxe-[0-9a-f]{6}"/.test(chrome) && !chrome.includes('<noscript>'));
  assert.deepEqual([...chrome.matchAll(/<form\b[^>]*\saction="([^"]*)"/g)].map((m) => m[1]).filter((a) => a !== '/__wp2cf-self__' && a !== '/'), []); // '/' = the search forms
});
