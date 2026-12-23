// A form that became a Worker form still loses the old spam filter, but no longer "needs a server endpoint".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spamWhy } from '../skills/wp2cf/lib/util.mjs';

test('converted forms are told to turn Turnstile on', () => {
  for (const status of ['converted', 'partial']) {
    assert.match(spamWhy(status), /Worker form.*Turnstile/);
    assert.doesNotMatch(spamWhy(status), /needs a server endpoint/);
  }
});

test('forms left as exported still need an endpoint', () => {
  for (const status of ['unsupported', 'ignored', undefined]) assert.match(spamWhy(status), /needs a server endpoint/);
});
