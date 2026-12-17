// <html>/<body> attributes survive the export (dir="rtl", class="no-js", data-theme…), not only lang + body class.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMock } from './mock-wp.mjs';

const fm = (html) => Object.fromEntries(html.match(/^---\n([\s\S]*?)\n---/)[1].split('\n').map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), JSON.parse(l.slice(i + 2))]; }));

test('export keeps every <html> and <body> attribute', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-attrs-'));
  await exportMock(ws);
  const home = fm(fs.readFileSync(path.join(ws, 'content/pages/index.html'), 'utf8'));
  assert.equal(home.htmlAttrs.dir, 'rtl');
  assert.equal(home.htmlAttrs.class, 'no-js');
  assert.equal(home.htmlAttrs.lang, 'en');
  assert.equal(home.bodyAttrs['data-theme'], 'dark');
});
