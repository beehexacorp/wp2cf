// #95 a Font Awesome Kit locked to the live domain answers 403 to any other host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFontAwesomeKitHost, serveFontAwesomeAs } from '../skills/wp2cf/lib/util.mjs';

test('only Font Awesome Kit hosts are matched', () => {
  assert.equal(isFontAwesomeKitHost('https://kit.fontawesome.com/20892a2a5e.js'), true);
  assert.equal(isFontAwesomeKitHost('https://ka-f.fontawesome.com/releases/v6/css/free.min.css?token=x'), true);
  assert.equal(isFontAwesomeKitHost('https://example.com/?u=kit.fontawesome.com'), false);
});

test('kit requests are sent as the original domain and stay readable from the preview origin', async () => {
  let sent, filled;
  const response = { headers: () => ({ 'access-control-allow-origin': 'https://www.live.nl', 'content-type': 'text/css' }) };
  const route = {
    request: () => ({ headers: () => ({ origin: 'http://127.0.0.1:8787', referer: 'http://127.0.0.1:8787/', accept: '*/*' }) }),
    fetch: async (o) => { sent = o.headers; return response; },
    fulfill: async (o) => { filled = o; },
  };
  await serveFontAwesomeAs('https://www.live.nl')(route);
  assert.equal(sent.origin, 'https://www.live.nl');
  assert.equal(sent.referer, 'https://www.live.nl/');
  assert.equal(sent.accept, '*/*');
  assert.equal(filled.response, response);
  assert.equal(filled.headers['access-control-allow-origin'], '*');
  assert.equal(filled.headers['content-type'], 'text/css');
});
