import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shouldDropScript } from '../skills/wp2cf/lib/util.mjs';
import { Assets } from '../skills/wp2cf/lib/assets.mjs';

const hashed = 'https://ex.test/wp-content/litespeed/js/34f6a69ee0f16401b233ec787714bf21.js?ver=ada15';
const dataUri = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;

test('LiteSpeed renames scripts to a hash: the id still says what they are (#92)', () => {
  assert.equal(shouldDropScript({ src: hashed, id: 'wpcf7-recaptcha-js' }), true);
  assert.equal(shouldDropScript({ src: hashed, id: 'contact-form-7-js' }), true);
  assert.equal(shouldDropScript({ src: hashed, id: 'bootstrap-js' }), false);
  assert.equal(shouldDropScript({ src: dataUri('var wpcf7_recaptcha={"sitekey":"x"}'), id: 'wpcf7-recaptcha-js-before' }), true);
  assert.equal(shouldDropScript({ src: dataUri('var themeData={"recaptchaIds":[]}'), id: 'theme-js-before' }), false);
  // an ordinary URL is still judged by the URL alone
  assert.equal(shouldDropScript({ src: '/wp-content/themes/t/main.js', id: 'turnstile-theme-js' }), false);
});

test('absolute URLs of the old site inside downloaded JS config files are made relative (#101)', async () => {
  let origin;
  const body = () => {
    const esc = origin.replace(/\//g, '\\/');
    return `var c={"pluginUrl":"${esc}\\/wp-content\\/plugins\\/b","inc":"${origin}/wp-includes/x","home":"${origin}/","other":"https://cdn.test/wp-content/y"};`;
  };
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(body()); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-js-'));
  try {
    const assets = new Assets({ origin, hosts: new Set(['127.0.0.1']), publicDir });
    assets.queue.add('/wp-content/cache/config-en.json.js');
    await assets.flush();
    const out = fs.readFileSync(path.join(publicDir, 'wp-content/cache/config-en.json.js'), 'utf8');
    assert.ok(out.includes('"pluginUrl":"\\/wp-content\\/plugins\\/b"'), out);
    assert.ok(out.includes('"inc":"/wp-includes/x"'), out);
    assert.ok(out.includes(`"home":"${origin}/"`), 'only asset folders: page URLs stay as they are');
    assert.ok(out.includes('https://cdn.test/wp-content/y'), 'other hosts untouched');
  } finally { server.close(); }
});
