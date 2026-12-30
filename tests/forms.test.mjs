// Native form conversion: adapters (Gravity/CF7/WPForms/generic), never-silent statuses, Worker delivery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as cheerio from '../skills/wp2cf/node_modules/cheerio/dist/esm/index.js';
import { analyzeForm, applyConversion, FormRegistry, resolveFormsConfig } from '../skills/wp2cf/lib/forms.mjs';

const hosts = new Set(['example.com']);
const run = (html, scriptText = '') => { const $ = cheerio.load(html); const $f = $('form').first(); return { $, $f, r: analyzeForm($, $f, { hosts, scriptText }) }; };

const GF = (extra = '', wrapExtra = '') => `<div class="gform_wrapper gravity-theme"><h2 class="gform_title">Contact</h2><form method="post" id="gform_3" action="/contact/#gf_3" onsubmit="x"><div class="gform_fields">
<fieldset class="gfield gfield--type-name"><legend class="gfield_label">Name <span class="gfield_required">(Required)</span></legend><input name="input_1.3" id="input_3_1_3" aria-required="true"><label for="input_3_1_3">First</label><input name="input_1.6" id="input_3_1_6"><label for="input_3_1_6">Last</label></fieldset>
<div class="gfield gfield--type-email"><label class="gfield_label" for="input_3_2">Email <span class="gfield_required">(Required)</span></label><input type="email" name="input_2" id="input_3_2" aria-required="true"></div>
<div class="gfield gfield--type-textarea"><label class="gfield_label" for="input_3_3">Message</label><textarea name="input_3" id="input_3_3"></textarea></div>
<div class="gfield gform_validation_container"><label>Comments</label><input type="text" name="input_9"></div>${extra}</div>
<input type="submit" value="Send"><input type="hidden" name="gform_submit" value="3"><input type="hidden" name="state_3" value="x"></form>${wrapExtra}</div>`;

test('Gravity: public HTML becomes a definition, honeypot found, form rewritten', () => {
  const { $, $f, r } = run(GF());
  assert.equal(r.status, 'converted');
  assert.match(r.id, /^gravity-3-/);
  assert.equal(r.title, 'Contact');
  assert.equal(r.honeypot, 'input_9');
  assert.deepEqual(r.fields.map((f) => [f.name, f.type, f.required]), [['input_1.3', 'text', true], ['input_1.6', 'text', false], ['input_2', 'email', true], ['input_3', 'textarea', false]]);
  applyConversion($, $f, r);
  assert.equal($f.attr('action'), `/__wp2cf/forms/${r.id}`);
  assert.equal($f.attr('onsubmit'), undefined);
});

test('Gravity: conditional logic, multi-step, file upload, payments are unsupported (never silently converted)', () => {
  assert.match(run(GF(), 'gf_form_conditional_logic[3] = {"logic":{"2":{"field":{}}}};').r.reasons.join(), /conditional logic/);
  assert.match(run(GF('<div class="gform_page"></div><div class="gform_page"></div>')).r.reasons.join(), /multi-step/);
  assert.match(run(GF('<div class="gfield gfield--type-fileupload"><input type="file" name="input_7"></div>')).r.reasons.join(), /file upload/);
  const pay = run(GF('<div class="gfield gfield--type-product"><input name="input_8"></div>')).r;
  assert.equal(pay.status, 'unsupported');
  assert.match(pay.reasons.join(), /product/);
});

test('Gravity: captcha / Turnstile add-on widget → partial with a reason', () => {
  const { r } = run(GF('<div class="gfield gfield--type-turnstile"><div class="cf-turnstile"></div></div>'));
  assert.equal(r.status, 'partial');
  assert.match(r.reasons.join(), /Turnstile/);
});

test('CF7 converts; Conditional Fields plugin does not', () => {
  const cf7 = (x = '') => `<div class="wpcf7"><form class="wpcf7-form" method="post"><input type="hidden" name="_wpcf7" value="55"><p><label>Name <input name="your-name" class="wpcf7-validates-as-required"></label></p><p><label>Email <input type="email" name="your-email"></label></p>${x}</form></div>`;
  const ok = run(cf7()).r;
  assert.equal(ok.status, 'converted');
  assert.equal(ok.fields[0].required, true);
  assert.match(ok.id, /^cf7-55-/);
  assert.equal(run(cf7('<div class="wpcf7cf_group"></div>')).r.status, 'unsupported');
});

test('WPForms: conditional fields unsupported, plain form converts', () => {
  const w = (x = '') => `<div class="wpforms-container"><form class="wpforms-form" data-formid="12" method="post"><div class="wpforms-field wpforms-field-text"><label class="wpforms-field-label" for="a">Name</label><input name="wpforms[fields][0]" id="a" required></div>${x}<input type="hidden" name="wpforms[id]" value="12"></form></div>`;
  assert.equal(run(w()).r.status, 'converted');
  assert.equal(run(w('<div class="wpforms-field wpforms-conditional-field"></div>')).r.status, 'unsupported');
  assert.equal(run(w('<div class="wpforms-field wpforms-field-stripe-credit-card"></div>')).r.status, 'unsupported');
});

test('Elementor: the submit button wrapper is not an unsupported field; upload is', () => {
  const el = (x = '') => `<form class="elementor-form" method="post"><input type="hidden" name="form_id" value="abc"><div class="elementor-field-group elementor-field-type-text"><label for="f1">Name</label><input name="form_fields[name]" id="f1"></div>${x}<div class="elementor-field-group elementor-field-type-submit"><button type="submit">Send</button></div></form>`;
  assert.equal(run(el()).r.status, 'converted');
  assert.equal(run(el('<div class="elementor-field-group elementor-field-type-upload"><input type="file" name="form_fields[f]"></div>')).r.status, 'unsupported');
});

test('admin-ajax.php posts are contact forms; wp-login / other wp-admin are ignored', () => {
  const f = (a) => run(`<form method="post" action="${a}"><input name="email" type="email"><textarea name="message"></textarea></form>`).r;
  assert.equal(f('https://example.com/wp-admin/admin-ajax.php').status, 'converted');
  assert.equal(f('/wp-admin/post.php').status, 'ignored');
  assert.equal(f('/wp-login.php').status, 'ignored');
});

test('link/button widgets without inputs are ignored; an empty shell is still unsupported', () => {
  assert.equal(run('<form id="phone-form"><input disabled value="+44 1"><button><a href="tel:+441">CALL</a></button></form>').r.status, 'ignored');
  assert.equal(run('<form method="post"></form>').r.status, 'unsupported');
});

test('known plugin without adapter is unsupported; JS-rendered (no fields) unsupported; external/login/GET ignored', () => {
  assert.match(run('<div class="nf-form-cont"><form method="post"><input name="a"></form></div>').r.reasons.join(), /Ninja Forms/);
  assert.match(run('<form method="post"></form>').r.reasons.join(), /no fields/);
  assert.equal(run('<form action="https://x.list-manage.com/s" method="post"><input name="EMAIL"></form>').r.status, 'ignored');
  assert.equal(run('<form action="/wp-login.php" method="post"><input name="log"><input type="password" name="pwd"></form>').r.status, 'ignored');
  assert.equal(run('<form method="get"><input name="filter"></form>').r.status, 'ignored');
  assert.equal(run('<form method="post"><input name="n"><input name="e" type="email"></form>').r.status, 'converted'); // plain HTML form
});

test('a filter dropdown is not a contact form; Gravity inline handlers for dropped scripts are removed', () => {
  const load = (html) => { const $ = cheerio.load(html); return { $, $f: $('form'), res: analyzeForm($, $('form'), { hosts: new Set(['x.test']) }) }; };
  const filter = load('<form method="post" action="" id="filter-blog"><select name="cat"><option value="">All</option><option value="1">News</option></select></form>');
  assert.equal(filter.res.status, 'ignored');
  assert.match(filter.res.reasons[0], /filter/);
  // a form with something to type into stays convertible, even when its button is type="button" (click-driven AJAX)
  assert.equal(load('<form method="post"><input name="email" type="email"><button type="button">Send</button></form>').res.status, 'converted');
  const g = load('<form method="post" id="gform_2"><input name="input_1" type="text"><button type="submit" onclick="gform.submission.handleButtonClick(this);" onkeypress="if(event.keyCode==13){window[&quot;gf_submitting_2&quot;]=true;}">Send</button></form>');
  applyConversion(g.$, g.$f, g.res);
  assert.equal(g.$('button').attr('onclick'), undefined);
  assert.equal(g.$('button').attr('onkeypress'), undefined);
});

test('ids are stable per form and shared across pages', () => {
  const a = run(GF()).r, b = run(GF()).r;
  assert.equal(a.id, b.id);
  const reg = new FormRegistry();
  reg.add(a, '/a/'); reg.add(b, '/b/'); reg.add(run('<div class="nf-form-cont"><form method="post"><input name="a"></form></div>').r, '/c/');
  const j = reg.toJSON();
  assert.equal(j.counts.converted, 1);
  assert.equal(j.counts.unsupported, 1);
  assert.deepEqual(j.forms.find((f) => f.status === 'converted').pages, ['/a/', '/b/']);
});

test('resolveFormsConfig: no recipient and unacknowledged unsupported forms are problems; acknowledgement needs a reason', () => {
  const reg = new FormRegistry();
  reg.add(run(GF()).r, '/a/'); reg.add(run('<div class="nf-form-cont"><form method="post"><input name="a"></form></div>').r, '/c/');
  const forms = reg.toJSON();
  const bad = resolveFormsConfig({ forms, siteHost: 'example.com' });
  assert.equal(bad.problems.noSink.length, 1);
  assert.equal(bad.problems.unacknowledged.length, 1);
  const uid = forms.forms.find((f) => f.status === 'unsupported').id;
  const ok = resolveFormsConfig({ forms, siteHost: 'example.com', local: { to: 'a@b.co', acknowledged: { [uid]: 'newsletter moved to Mailchimp' } } });
  assert.deepEqual([ok.problems.noSink, ok.problems.unacknowledged, ok.problems.badAck], [[], [], []]);
  assert.equal(ok.config.from, 'forms@example.com');
  assert.equal(ok.usesEmail, true);
  assert.deepEqual(resolveFormsConfig({ forms, siteHost: 'example.com', local: { to: 'a@b.co', acknowledged: { [uid]: '' } } }).problems.unacknowledged.length, 1);
});

async function loadWorker(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-worker-'));
  const src = fs.readFileSync(new URL('../skills/wp2cf/template/worker/index.mjs', import.meta.url), 'utf8').replace("from './forms.config.json'", "from './forms.config.json' with { type: 'json' }");
  fs.writeFileSync(path.join(dir, 'index.mjs'), src);
  fs.writeFileSync(path.join(dir, 'forms.config.json'), JSON.stringify(config));
  return (await import(pathToFileURL(path.join(dir, 'index.mjs')).href)).default;
}

test('Worker: validates, blocks cross-origin and honeypot, sends email with replyTo', async () => {
  const { r } = run(GF());
  const reg = new FormRegistry(); reg.add(r, '/a/');
  const { config } = resolveFormsConfig({ forms: reg.toJSON(), siteHost: 'example.com', local: { to: 'owner@example.com' } });
  const worker = await loadWorker(config);
  const sent = [];
  const env = { EMAIL: { send: async (m) => { sent.push(m); return { messageId: '1' }; } }, ASSETS: { fetch: () => new Response('asset') } };
  const post = (fields, headers = {}) => worker.fetch(new Request(`https://example.com/__wp2cf/forms/${r.id}`, { method: 'POST', body: new URLSearchParams(fields), headers: { origin: 'https://example.com', accept: 'application/json', ...headers } }), env);
  assert.equal((await post({ 'input_1.3': 'Ann', input_2: 'ann@x.io', input_3: 'hi' })).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], 'owner@example.com');
  assert.equal(sent[0].replyTo, 'ann@x.io');
  assert.match(sent[0].text, /Message: hi/);
  assert.equal((await post({ 'input_1.3': 'Ann', input_2: 'not-an-email' })).status, 422);                    // invalid email
  assert.equal((await post({ input_2: 'a@b.co' })).status, 422);                                               // required name missing
  assert.equal((await post({ 'input_1.3': 'A', input_2: 'a@b.co' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal(sent.length, 1);
  const bot = await post({ 'input_1.3': 'A', input_2: 'a@b.co', input_9: 'spam' });                            // honeypot: fake success, no mail
  assert.equal(bot.status, 200);
  assert.equal(sent.length, 1);
  assert.equal((await worker.fetch(new Request(`https://example.com/__wp2cf/forms/nope`, { method: 'POST', headers: { origin: 'https://example.com' } }), env)).status, 404);
  assert.equal(await (await worker.fetch(new Request('https://example.com/x'), env)).text(), 'asset');
  assert.match(await (await worker.fetch(new Request('https://example.com/__wp2cf/forms.js'), env)).text(), /data-wp2cf-form-id/);
  // delivery failure is reported, not swallowed
  const failEnv = { ...env, EMAIL: { send: async () => { throw new Error('boom'); } } };
  const res = await worker.fetch(new Request(`https://example.com/__wp2cf/forms/${r.id}`, { method: 'POST', body: new URLSearchParams({ 'input_1.3': 'A', input_2: 'a@b.co' }), headers: { origin: 'https://example.com', accept: 'application/json' } }), failEnv);
  assert.equal(res.status, 502);
  // dry run: success without sending
  const dry = await worker.fetch(new Request(`https://example.com/__wp2cf/forms/${r.id}`, { method: 'POST', body: new URLSearchParams({ 'input_1.3': 'A', input_2: 'a@b.co' }), headers: { origin: 'https://example.com', accept: 'application/json' } }), { ...env, FORMS_DRY_RUN: '1' });
  assert.equal(dry.status, 200);
  assert.equal(sent.length, 1);
});

test('Worker: a choice whose value holds a link still validates after the export rewrote the link', async () => {
  const worker = await loadWorker({ forms: { c: { id: 'c', fields: [{ name: 'ok', type: 'checkbox', label: 'Privacy', options: [{ value: 'I read the <a href="https://old.test/privacy/">policy</a>' }] }], sinks: [{ type: 'email', to: ['a@b.co'], from: 'f@b.co' }] } } });
  const post = (v) => worker.fetch(new Request('https://example.com/__wp2cf/forms/c', { method: 'POST', body: new URLSearchParams({ ok: v }), headers: { origin: 'https://example.com', accept: 'application/json' } }), { FORMS_DRY_RUN: '1' });
  assert.equal((await post('I read the <a href="/privacy/">policy</a>')).status, 200);
  assert.equal((await post('something else')).status, 422);
});

test('telegram sink posts plain text to the bot API and fails loudly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-tg-'));
  // Node wants an import attribute for JSON; wrangler does not
  fs.writeFileSync(path.join(dir, 'index.mjs'), fs.readFileSync(new URL('../skills/wp2cf/template/worker/index.mjs', import.meta.url), 'utf8').replace("'./forms.config.json';", "'./forms.config.json' with { type: 'json' };"));
  fs.writeFileSync(path.join(dir, 'forms.config.json'), JSON.stringify({ allowedHosts: ['example.com'], sinks: [{ type: 'telegram', chatId: '42' }], forms: { f: { id: 'f', fields: [{ name: 'name', type: 'text', label: 'Name' }] } } }));
  const { default: worker } = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);
  const calls = [];
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response('', { status }); });
  t.mock.method(console, 'error', () => {});
  const post = (env) => worker.fetch(new Request('https://example.com/__wp2cf/forms/f', { method: 'POST', body: new URLSearchParams({ name: '<b>An</b>' }), headers: { origin: 'https://example.com' } }), env);
  assert.equal((await post({ TELEGRAM_BOT_TOKEN: 'T', FORMS_DRY_RUN: '1' })).status, 200);
  assert.equal(calls[0][0], 'https://api.telegram.org/botT/sendMessage');
  assert.equal(calls[0][1].chat_id, '42');
  assert.match(calls[0][1].text, /Name: <b>An<\/b>/);
  assert.equal(calls[0][1].parse_mode, undefined);
  status = 401;
  assert.equal((await post({ TELEGRAM_BOT_TOKEN: 'T' })).status, 502);
  assert.equal((await post({})).status, 502);
  assert.equal(calls.length, 2);
});

test('client script sends a converted form exactly once, even with a theme submit handler', async (t) => {
  const require = createRequire(new URL('../skills/wp2cf/package.json', import.meta.url));
  let browser;
  try { browser = await require('playwright').chromium.launch(); } catch { return t.skip('Playwright or its Chromium is not installed'); }
  t.after(() => browser.close());
  const src = fs.readFileSync(new URL('../skills/wp2cf/template/worker/index.mjs', import.meta.url), 'utf8');
  const client = src.slice(src.indexOf('const CLIENT = `') + 16, src.indexOf('})();`;') + 5);
  const page = await browser.newPage();
  const posts = [];
  await page.route('**/*', (r) => {
    const { pathname } = new URL(r.request().url());
    if (r.request().method() === 'POST') { posts.push(pathname); return r.fulfill({ contentType: 'application/json', body: '{"ok":true,"message":"sent"}' }); }
    if (pathname === '/forms.js') return r.fulfill({ contentType: 'application/javascript', body: client });
    if (pathname === '/__wp2cf/forms/config') return r.fulfill({ contentType: 'application/json', body: '{}' });
    // the theme binds on the form (and on document) before our script, as copied WordPress JS does
    return r.fulfill({ contentType: 'text/html', body: `<form action="/__wp2cf/forms/a" method="post" data-wp2cf-form-id="a"><input name="n" value="x"><button type="submit"><i class="houzez-loader-js"></i>Send</button><div class="ele-form-messages" style="display:none"></div></form>
<form action="/other" id="other"><button type="submit">Other</button></form>
<script>window.themeRuns=0;for (const el of [document.querySelector('form'), document, window]) el.addEventListener('submit', (e) => { e.preventDefault(); window.themeRuns++; if (el !== window && e.target.dataset.wp2cfFormId) fetch('/theme-ajax', { method: 'POST' }); });</script>
<script src="/forms.js"></script>` });
  });
  await page.goto('https://example.com/');
  await page.click('[data-wp2cf-form-id] button');
  await page.waitForSelector('.ele-form-messages .alert-success'); // the theme's own message box and classes
  assert.equal(await page.locator('.houzez-loader-js.loader-show').count(), 0);
  await page.waitForTimeout(200);
  assert.deepEqual(posts, ['/__wp2cf/forms/a']);
  assert.equal(await page.evaluate(() => window.themeRuns), 0);
  // forms we did not convert keep their own handlers
  await page.click('#other button');
  assert.equal(await page.evaluate(() => window.themeRuns), 2);
});

// Markup as Gravity and Akismet really print it: the trap class sits two levels above the input.
const TRAPS = `<div class="gfield gfield--type-honeypot gform_validation_container"><label for="input_3_10">Name</label><div class="ginput_container"><input name="input_10" id="input_3_10" type="text"></div></div>
<div style="display: none !important;" class="akismet-fields-container" data-prefix="ak_"><label>&#916;<textarea name="ak_hp_textarea"></textarea></label></div>`;

test('spam traps nested in wrappers are never fields, and the Worker drops a post that fills any of them', async () => {
  const { r } = run(GF(TRAPS));
  assert.deepEqual(r.fields.map((f) => f.name), ['input_1.3', 'input_1.6', 'input_2', 'input_3']);
  const reg = new FormRegistry(); reg.add(r, '/a/');
  const { config } = resolveFormsConfig({ forms: reg.toJSON(), siteHost: 'example.com', local: { to: 'owner@example.com' } });
  const worker = await loadWorker(config);
  const sent = [];
  const env = { EMAIL: { send: async (m) => { sent.push(m); return { messageId: '1' }; } }, ASSETS: { fetch: () => new Response('asset') } };
  const post = (fields) => worker.fetch(new Request(`https://example.com/__wp2cf/forms/${r.id}`, { method: 'POST', body: new URLSearchParams({ 'input_1.3': 'A', input_2: 'a@b.co', ...fields }), headers: { origin: 'https://example.com', accept: 'application/json' } }), env);
  for (const trap of ['input_9', 'input_10', 'ak_hp_textarea']) assert.equal((await post({ [trap]: 'spam' })).status, 200);
  assert.equal(sent.length, 0);
  assert.equal((await post({ input_10: '', ak_hp_textarea: '' })).status, 200);
  assert.equal(sent.length, 1);
});

test('Worker: unlabelled hidden values are kept, but listed apart from what the visitor typed', async () => {
  const { r } = run(GF().replace('<div class="gform_fields">', '<div class="gform_fields"><div class="gfield gfield--type-hidden"><input name="input_7" type="hidden" value=""></div>'));
  const reg = new FormRegistry(); reg.add(r, '/a/');
  const { config } = resolveFormsConfig({ forms: reg.toJSON(), siteHost: 'example.com', local: { to: 'owner@example.com' } });
  const worker = await loadWorker(config);
  const sent = [];
  const env = { EMAIL: { send: async (m) => { sent.push(m); return { messageId: '1' }; } }, ASSETS: { fetch: () => new Response('asset') } };
  const post = (fields) => worker.fetch(new Request(`https://example.com/__wp2cf/forms/${r.id}`, { method: 'POST', body: new URLSearchParams({ 'input_1.3': 'Ann', input_2: 'a@b.co', ...fields }), headers: { origin: 'https://example.com', accept: 'application/json' } }), env);
  assert.equal((await post({ input_7: 'contact', input_3: 'hi' })).status, 200);
  assert.match(sent[0].text, /Message: hi\n\nHidden values:\ninput_7: contact\n/);
  assert.match(sent[0].html, /Message<\/th>.*Hidden values.*input_7<\/th><td>contact/s);
  assert.equal((await post({ input_7: '' })).status, 200);
  assert.doesNotMatch(sent[1].text, /Hidden values/);
});

test('labels fall through empty markup, ARIA references, placeholder and field name', () => {
  const { r } = run(`<form method="post">
    <label for="a">*</label><label>Full name<input id="a" name="a" placeholder="Example"></label>
    <span id="one">Work</span><span id="two">email</span>
    <input name="b" aria-labelledby="one missing two" aria-label="Other">
    <input name="c" aria-label="Phone" placeholder="123">
    <input name="d" aria-label=" " placeholder="Address">
    <textarea name="message"></textarea><button>Send</button></form>`);
  assert.deepEqual(r.fields.map(f => f.label), ['Full name', 'Work email', 'Phone', 'Address', 'message']);
});

test('choice labels use the group heading, a lone checkbox label or the field name', () => {
  const { r } = run(GF(`<div class="gfield"><div class="gfield_label">Plan</div><div>
    <input type="radio" name="plan" aria-label="Basic" value="b">
    <input type="radio" name="plan" value="pro"></div></div>
    <label>Subscribe<input type="checkbox" name="opt"></label>
    <div class="gfield"><label class="gfield_label">*</label><input type="checkbox" name="bare"></div>`));
  assert.deepEqual(r.fields.slice(-3).map(f => f.label), ['Plan', 'Subscribe', 'bare']);
  assert.deepEqual(r.fields.at(-3).options.map(o => o.label), ['Basic', 'pro']);
  assert.equal(r.fields[0].label, 'Name – First');
});
