// kindOf matches whole body-class tokens (#34); shouldDropScript keeps config objects (#36).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, shouldDropScript } from '../skills/wp2cf/lib/util.mjs';

test('kindOf: Underscores group-blog does not turn a page into home (#34)', () => {
  assert.equal(kindOf('page page-id-1 wp-theme-ct group-blog'), 'page');
  assert.equal(kindOf('page page-id-1 wp-theme-ct'), 'page');
  assert.equal(kindOf('home blog group-blog'), 'home');
});

test('kindOf: only whole tokens count (page-template-x is not page, tag-foo is not tag)', () => {
  assert.equal(kindOf('page-template-default single single-post'), 'post');
  assert.equal(kindOf('archive tag tag-foo'), 'tag');
  assert.equal(kindOf('archive category category-news'), 'category');
  assert.equal(kindOf('archive date'), 'date');
  assert.equal(kindOf('archive author author-bob'), 'author');
  assert.equal(kindOf('tag-foo'), 'other');
  assert.equal(kindOf('page-template-wide'), 'other');
  assert.equal(kindOf('single single-product'), 'single');
  assert.equal(kindOf('archive post-type-archive'), 'archive');
});

test('shouldDropScript keeps Bricks bricksData although recaptchaIds is near its start (#36)', () => {
  const bricksData = 'var bricksData = {"debug":"false","locale":"en_US","ajaxUrl":"/wp-admin/admin-ajax.php","restApiUrl":"/wp-json/bricks/v1/","nonce":"x","formNonce":"y","wpRestNonce":"z","recaptchaIds":[],"animatedTypingInstances":[]};';
  assert.equal(shouldDropScript({ id: 'bricks-scripts-js-extra', code: bricksData }), false);
});

test('shouldDropScript still drops form/captcha/stats scripts', () => {
  assert.equal(shouldDropScript({ src: 'https://x.com/wp-content/plugins/contact-form-7/js/index.js' }), true);
  assert.equal(shouldDropScript({ src: 'https://www.google.com/recaptcha/api.js' }), true);
  assert.equal(shouldDropScript({ id: 'gform_gravityforms-js-extra', code: 'var gform_i18n = {};' }), true);
  assert.equal(shouldDropScript({ id: 'wp-api-request-js-extra', code: 'var wpApiSettings = {"root":"/wp-json/"};' }), true);
  assert.equal(shouldDropScript({ id: 'wp-api-fetch-js-after', code: 'wp.apiFetch.use( wp.apiFetch.createRootURLMiddleware("/wp-json/") );' }), true);
  assert.equal(shouldDropScript({ id: '', code: 'var _stq = window._stq || [];' }), true);
});

test('shouldDropScript keeps an unrelated theme script that mentions recaptcha deep inside', () => {
  const theme = 'var themeCfg = ' + JSON.stringify({ a: 'x'.repeat(400), recaptcha: true });
  assert.equal(shouldDropScript({ id: 'theme-js-extra', code: theme }), false);
  assert.equal(shouldDropScript({ id: 'theme', code: theme }), false);
});
