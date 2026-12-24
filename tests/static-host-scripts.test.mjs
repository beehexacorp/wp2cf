// Scripts that only work with a WordPress back end are removed from the export and named in the warnings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldDropScript, wordPressOnly, spamProtection } from '../skills/wp2cf/lib/util.mjs';

const AKISMET = 'document.getElementById( "ak_js_2" ).setAttribute( "value", ( new Date() ).getTime() );';
const CLICKCEASE = '/wp-content/plugins/clickcease-click-fraud-protection/includes/assets/js/front-end.js?ver=1.0';
const LITESPEED = `var v=1;${'/* pad */'.repeat(50)}fetch("/wp-content/plugins/litespeed-cache/guest.vary.php",{method:"POST"});`;
const BEACON = 'addEventListener("pagehide",()=>navigator.sendBeacon("/wp-json/obx/v1/vitals",d));';

test('#90 #91 #39 dead WordPress-only scripts are removed (and named)', () => {
  const dataUri = `data:text/javascript;base64,${Buffer.from(LITESPEED).toString('base64')}`;
  for (const s of [{ code: AKISMET }, { src: CLICKCEASE }, { delayedSrc: CLICKCEASE, id: 'clickceaseFrontEnd-js' }, { code: LITESPEED }, { code: BEACON }, { src: dataUri }]) {
    const w = wordPressOnly(s);
    assert.ok(w?.name, JSON.stringify(s).slice(0, 80));
    assert.equal(w.removed, true, JSON.stringify(s).slice(0, 80));
  }
});

test('a beacon bundled with page behaviour is kept and only reported', () => {
  for (const code of [`document.querySelector(".menu").classList.add("on");${BEACON}`, `jQuery(function(){});${LITESPEED}`]) {
    const w = wordPressOnly({ code });
    assert.ok(w?.name);
    assert.equal(w.removed, false, code.slice(0, 80));
  }
});

test('scripts that work on a static host raise no warning', () => {
  for (const s of [{ src: '/wp-content/themes/t/app.js' }, { code: 'navigator.sendBeacon("https://stats.example.com/c", d);' },
    { code: 'fetch("/wp-json/wp/v2/posts").then(render);' }, { code: `initMenu();\n${AKISMET}` }]) assert.equal(wordPressOnly(s), null, JSON.stringify(s));
});

test('spam protection on a form is named from its markup or the page scripts', () => {
  assert.deepEqual(spamProtection('<form><div class="wpcf7-recaptcha g-recaptcha" data-sitekey="k"></div></form>'), ['reCAPTCHA']);
  assert.deepEqual(spamProtection('<form><input type="hidden" id="ak_js_1" name="_wpcf7_ak_js"></form>'), ['Akismet']);
  // reCAPTCHA v3 leaves nothing in the form: only the script on the page
  assert.deepEqual(spamProtection('<form></form>', ['https://www.google.com/recaptcha/api.js?render=k']), ['reCAPTCHA']);
  assert.deepEqual(spamProtection('<form><div class="h-captcha"></div><div class="cf-turnstile"></div></form>'), ['hCaptcha', 'Turnstile']);
  assert.deepEqual(spamProtection('<form><input name="email"></form>', ['/wp-content/themes/t/app.js']), []);
});
