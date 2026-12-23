// #87: a script that renders at its own position (HubSpot embed without `target`, document.write) must stay where it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rendersInPlace } from '../skills/wp2cf/lib/util.mjs';
import { exportMock } from './mock-wp.mjs';

test('rendersInPlace: embeds that write next to their <script> tag', () => {
  assert.ok(rendersInPlace({ code: 'hbspt.forms.create({ portalId: "1", formId: "a" });' }));
  assert.ok(rendersInPlace({ src: '//js.hsforms.net/forms/shell.js' }), 'loader must run before the inline call');
  assert.ok(rendersInPlace({ src: 'https://js-eu1.hsforms.net/forms/embed/v2.js' }));
  assert.ok(rendersInPlace({ code: 'document.write(new Date().getFullYear())' }));
  assert.ok(!rendersInPlace({ code: 'hbspt.forms.create({ portalId: "1", target: "#slot" });' }));
  assert.ok(!rendersInPlace({ src: '/wp-content/themes/x/main.js' }));
  assert.ok(!rendersInPlace({ code: 'window.x = 1;' }));
});

test('export leaves an in-place embed inside its column and still moves other scripts to the end', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-embed-'));
  await exportMock(ws, [], { embed: true });
  const data = (f) => JSON.parse(fs.readFileSync(path.join(ws, 'content/_data', f), 'utf8'));
  const file = fs.readFileSync(path.join(ws, 'content/pages/about.html'), 'utf8');
  const shell = data('shells.json')[file.match(/^shell: "(.*)"$/m)[1]];
  const html = shell.before + file.split(/^---$/m)[2].trim() + shell.after;
  assert.match(html, /<div class="col"><script[^>]+hsforms\.net[^>]*><\/script>\s*<script>hbspt\.forms\.create\([^<]+inline[^<]+<\/script><\/div>/);
  assert.doesNotMatch(html, /targeted|mockPlain/);
  const foot = JSON.parse(file.match(/^foot: (.*)$/m)[1]).map((id) => data('fragments.json')[id]).join('');
  assert.match(foot, /targeted[^]*mockPlain/);
  assert.doesNotMatch(foot, /formId: "inline"|hsforms/);
});
