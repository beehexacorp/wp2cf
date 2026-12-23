// Cloudflare email protection on the old site is undone by a script that only exists on that zone; a static copy showed "[email protected]".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decodeCfEmails } from '../skills/wp2cf/lib/util.mjs';

const cheerio = createRequire(new URL('../skills/wp2cf/scripts/export.mjs', import.meta.url))('cheerio');
// Cloudflare's format: first byte is the XOR key for the rest
const enc = (s, key = 0x3e) => [key, ...Buffer.from(s).map((b) => b ^ key)].map((b) => b.toString(16).padStart(2, '0')).join('');

test('protected text and mailto links are decoded and the decoder script goes', () => {
  const $ = cheerio.load(`<p><a href="https://old.test/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${enc('dpo@example.com')}">[email&#160;protected]</a></p>
    <a id="m" href="/cdn-cgi/l/email-protection#${enc('hi@example.com?subject=Hi there')}"><span class="__cf_email__" data-cfemail="${enc('hi@example.com')}">[email&#160;protected]</span></a>
    <script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script>`);
  assert.equal(decodeCfEmails($), 2);
  assert.equal($('p').html(), 'dpo@example.com');
  assert.equal($('#m').attr('href'), 'mailto:hi@example.com?subject=Hi there');
  assert.equal($('#m').text(), 'hi@example.com');
  assert.equal($('script').length, 0);
});

test('a page without protected addresses, or with a broken value, is left alone', () => {
  const html = '<p><span class="__cf_email__" data-cfemail="zz">[email protected]</span></p><script src="/a.js"></script>';
  const $ = cheerio.load(html);
  assert.equal(decodeCfEmails($), 0);
  assert.equal($('[data-cfemail]').length, 1);
  assert.equal($('script').length, 1);
});
