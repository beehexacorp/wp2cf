// Native WordPress form → normalized definition, so one generic Worker can receive every plugin's forms.
// analyzeForm($, $form, ctx) reads the form's public HTML and returns:
//   { status: 'converted'|'partial'|'unsupported'|'ignored', plugin, id, title, reasons[], notes[], fields[], honeypot, dropSel[] }
//   converted   everything we found maps onto the Worker (nothing lost)
//   partial     converted, but a known part was replaced/dropped (captcha widget, Turnstile add-on…): see reasons
//   unsupported left exactly as exported: it uses something the Worker cannot reproduce (conditional logic, multi-step,
//               file upload, payment…), has no fields in the HTML, or belongs to a plugin without an adapter
//   ignored     not a contact form (login, search-like GET form, WooCommerce, posts to another host): not our job
// Everything unrecognised is `unsupported` — never converted silently.
import { hash } from './util.mjs';

export const FORM_ENDPOINT = '/__wp2cf/forms';
export const FORM_SCRIPT = '/__wp2cf/forms.js';

const clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/\(\s*required\s*\)/ig, '').replace(/\*+/g, '').trim();
const txt = ($, el) => clean($(el).text());

// plugins we have an adapter for → detection
const ADAPTED = [
  ['gravity', ($f) => /^gform_\d+$/.test($f.attr('id') || '') || $f.closest('.gform_wrapper').length > 0],
  ['cf7', ($f) => $f.is('.wpcf7-form') || $f.closest('.wpcf7').length > 0],
  ['wpforms', ($f) => $f.is('.wpforms-form') || $f.closest('.wpforms-container').length > 0],
  ['elementor', ($f) => $f.is('.elementor-form')],
];
// plugins we recognise but cannot convert yet (a generic conversion could silently lose their logic)
const KNOWN_OTHER = [
  ['Fluent Forms', '.frm-fluent-form, .fluent_form_wrapper'], ['Ninja Forms', '.nf-form-cont, .nf-form-layout'],
  ['Formidable Forms', '.frm_forms, .frm-show-form'], ['Forminator', '.forminator-custom-form'],
  ['Everest Forms', '.everest-forms'], ['JetFormBuilder', '.jet-form-builder'], ['Happy Forms', '.happyforms-form'],
  ['Kadence Form', '.kb-form'], ['Jetpack Forms', '.wp-block-jetpack-contact-form, form.contact-form'],
  ['Divi Contact Form', '.et_pb_contact_form'], ['Avada Form', '.fusion-form'], ['MailPoet', '.mailpoet_form'],
  ['HubSpot', '.hs-form'], ['Mailchimp', '#mc_embed_signup'], ['Beaver Builder form', '.fl-contact-form'], ['Bricks form', '.brxe-form'],
  ['WS Form', '.wsf-form'], ['Quform', '.quform'], ['Visual Form Builder', '.visual-form-builder'],
];
const WOO = '.cart, .checkout, .woocommerce-cart-form, .variations_form, .woocommerce-form-login, .woocommerce-form-register, .woocommerce-checkout, [action*="wc-ajax"]';
const CAPTCHA = '.g-recaptcha, .h-captcha, .grecaptcha-badge, .wpcf7-recaptcha, .wpforms-recaptcha-container, .cf-turnstile, .ginput_container_turnstile, .gfield--type-captcha, .gfield--type-turnstile, .elementor-field-type-recaptcha, .elementor-field-type-recaptcha_v3, .elementor-g-recaptcha, .wpforms-field-recaptcha, .wpforms-field-hcaptcha, .wpforms-field-turnstile, .wpforms-field-captcha';

const attrText = (v) => String(v ?? '');

function labelText(label) {
  const copy = label.clone();
  copy.find('input,select,textarea,.gfield_required,.wpforms-required-label,.elementor-required').remove();
  return clean(copy.text());
}

function controlLabel($, field) {
  const id = field.attr('id');
  const explicit = id && $('label[for]').filter((_, el) => $(el).attr('for') === id).first();
  const text = (explicit && labelText(explicit)) || labelText(field.closest('label'));
  if (text) return text;
  const refs = field.attr('aria-labelledby')?.match(/\S+/g) || [];
  const referenced = refs.map(ref => labelText($('[id]').filter((_, el) => $(el).attr('id') === ref).first()));
  return referenced.filter(Boolean).join(' ') || clean(field.attr('aria-label')) || clean(field.attr('placeholder'));
}

function pluginLabel(field) {
  const wrap = field.closest('.gfield, .wpforms-field, .elementor-field-group');
  return labelText(wrap.find('.gfield_label, .wpforms-field-label, .elementor-field-label').not('[for]').first());
}

function legendOf(field) {
  return labelText(field.closest('fieldset').children('legend').first());
}

function labelOf($, field) {
  const text = controlLabel($, field);
  if (field.attr('type')?.toLowerCase() === 'hidden') return text || field.attr('name');
  const legend = legendOf(field);
  if (legend && text && !text.toLowerCase().includes(legend.toLowerCase())) return `${legend} – ${text}`;
  return text || legend || pluginLabel(field) || field.attr('name');
}

function groupLabel($, fields) {
  const first = fields[0];
  return legendOf(first) || pluginLabel(first) || (fields.length === 1 && controlLabel($, first)) || first.attr('name');
}

/** Generic field extraction. `hidden` decides which hidden inputs are user fields (kept); the rest is plugin plumbing. */
export function extractFields($, $f, { keepHidden = () => false, skip = '' } = {}) {
  const fields = [];
  const byName = new Map();
  const honeypots = [];
  $f.find('input, select, textarea').each((_, el) => {
    const $e = $(el);
    const name = $e.attr('name');
    if (!name || (skip && $e.is(skip))) return;
    const tag = el.name;
    let type = tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : (($e.attr('type') || 'text').toLowerCase());
    if (['submit', 'button', 'reset', 'image'].includes(type)) return;
    if (type === 'hidden') {
      if (!keepHidden(name)) return;
      $e.attr('data-wp2cf-keep', '1');
    }
    if (isHoneypot($, $e) && ['text', 'email', 'url', 'tel', 'textarea'].includes(type)) { honeypots.push(name); return; }
    const required = $e.is('[required]') || $e.attr('aria-required') === 'true' || $e.hasClass('wpcf7-validates-as-required');
    if (type === 'radio' || type === 'checkbox') {
      let f = byName.get(name);
      if (!f) { f = { name, type, label: '', required: false, options: [], $els: [] }; byName.set(name, f); fields.push(f); }
      f.$els.push($e); f.required ||= required;
      f.options.push({ value: attrText($e.attr('value') ?? 'on'), label: controlLabel($, $e) || $e.attr('value') || '' });
      return;
    }
    if (byName.has(name)) return; // repeated plain names (rare): first one wins
    const f = { name, type: type === 'tel' ? 'tel' : type, label: labelOf($, $e), required };
    if (tag === 'select') {
      f.multiple = $e.is('[multiple]');
      f.options = $e.find('option').toArray().map((o) => ({ value: attrText($(o).attr('value') ?? $(o).text()), label: clean($(o).text()) })).filter((o) => o.value !== '');
    }
    if (type === 'hidden') f.value = attrText($e.attr('value'));
    byName.set(name, f); fields.push(f);
  });
  for (const f of fields) if (f.$els) { f.label = groupLabel($, f.$els); delete f.$els; }
  return { fields, honeypots };
}

function isHoneypot($, $e) {
  if ($e.attr('aria-hidden') === 'true' && $e.attr('tabindex') === '-1') return true;
  // the trap class usually sits on a wrapper a level or two up (Gravity: li/div > .ginput_container > input), never on the <form> itself
  const around = $e.add($e.parentsUntil('form').slice(0, 3)).toArray();
  const cls = `${$e.attr('name') || ''} ${around.map((x) => `${$(x).attr('class') || ''} ${$(x).attr('id') || ''}`).join(' ')}`;
  if (/honeypot|validation_container|akismet-fields-container|ak_hp_|wpforms-field-hp|field-hp\b|\bhp_|hp-field|hidden-field-trap/i.test(cls)) return true;
  const hid = $e.closest('[style]').toArray().some((x) => /display\s*:\s*none|left\s*:\s*-\d{3,}/i.test($(x).attr('style') || ''));
  return hid && /\b(website|url|phone2|fax|company2|hp|email2|name2|trap|confirm)\b/i.test($e.attr('name') || '');
}

const TEXTLIKE = new Set(['text', 'email', 'tel', 'url', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'textarea', 'select', 'radio', 'checkbox', 'hidden', 'range', 'search']);

// ---------- per-plugin checks: return { id, title, reasons: [unsupported], partial: [..], dropSel, keepHidden, skip } ----------
const adapters = {
  gravity($, $f, ctx) {
    const idm = ($f.attr('id') || '').match(/gform_(\d+)/) || (($f.find('input[name=gform_submit]').attr('value') || '').match(/(\d+)/));
    const id = idm ? idm[1] : null;
    const un = [], partial = [];
    if ($f.find('.gform_page').length > 1 || $f.find('.gform_page_footer .gform_next_button, .gform_next_button').length) un.push('multi-step (several pages)');
    const logic = new RegExp(`gf_form_conditional_logic\\[\\s*['"]?${id}['"]?\\s*\\]\\s*=\\s*\\{[^;]*?"logic"\\s*:\\s*\\{`);
    if (id && logic.test(ctx.scriptText)) un.push('conditional logic');
    const OK = new Set(['choice', 'text', 'email', 'phone', 'textarea', 'select', 'multiselect', 'radio', 'checkbox', 'number', 'website', 'name', 'address', 'date', 'time', 'consent', 'hidden', 'html', 'section', 'honeypot', 'captcha', 'turnstile']);
    for (const t of new Set($f.find('.gfield').toArray().flatMap((g) => ($(g).attr('class') || '').match(/gfield--type-([\w-]+)/g) || []).map((c) => c.replace('gfield--type-', ''))))
      if (!OK.has(t)) un.push(`field type "${t}"`);
    if ($f.find('.gfield--type-turnstile, .ginput_container_turnstile, .cf-turnstile').length) partial.push('Gravity Turnstile add-on widget removed (the Worker verifies Turnstile when configured)');
    else if ($f.find('.gfield--type-captcha, .g-recaptcha, .h-captcha').length) partial.push('captcha widget removed (replaced by honeypot, optional Turnstile)');
    return { id, title: txt($, $f.closest('.gform_wrapper').find('.gform_title').first()) || undefined, un, partial,
      keepHidden: (n) => /^input_\d+(\.\d+)?$/.test(n), skip: '[name^=gform_], [name^=state_], [name^=is_submit_], [name=version_hash], [name=gform_unique_id]',
      clean: ($f2) => {
        $f2.removeAttr('onsubmit').removeAttr('target');
        // inline handlers call Gravity's scripts, which are not copied
        for (const a of ['onclick', 'onkeypress']) $f2.find(`[${a}*="gform"], [${a}*="gf_submitting"]`).removeAttr(a);
      } };
  },
  cf7($, $f) {
    const id = $f.find('input[name=_wpcf7]').attr('value') || null;
    const un = [], partial = [];
    if ($f.find('.wpcf7cf_group, [data-class="wpcf7cf_group"], [data-wpcf7cf-hidden]').length || $f.find('input[name=_wpcf7cf_hidden_group_fields]').length) un.push('conditional fields (Conditional Fields plugin)');
    if ($f.find('.cf7mls, .cf7mls_step, [class*="cf7mls"], .cf7msm-step, [class*="cf7msm"]').length) un.push('multi-step (CF7 multi-step plugin)');
    if ($f.find('.wpcf7-recaptcha, .g-recaptcha, .h-captcha, .cf-turnstile').length) partial.push('captcha widget removed (replaced by honeypot, optional Turnstile)');
    return { id, un, partial, keepHidden: (n) => !n.startsWith('_') && !n.startsWith('g-recaptcha'), skip: '[name^=_wpcf7], [name=g-recaptcha-response], [name=cf-turnstile-response]', clean: () => {} };
  },
  wpforms($, $f) {
    const id = $f.attr('data-formid') || (($f.attr('id') || '').match(/wpforms-form-(\d+)/) || [])[1] || null;
    const un = [], partial = [];
    if ($f.find('.wpforms-conditional-field, [data-conditional-rules], .wpforms-conditional-trigger').length) un.push('conditional logic');
    if ($f.find('.wpforms-page-indicator, .wpforms-field-pagebreak, .wpforms-page-button').length) un.push('multi-step (several pages)');
    const BAD = /^(file-upload|payment|credit-card|stripe|square|paypal|authorize|signature|rating|likert|richtext|entry-preview|repeater|layout|net_promoter|camera|order-summary|coupon|survey|quiz|pdf)/;
    for (const t of new Set($f.find('.wpforms-field').toArray().flatMap((g) => ($(g).attr('class') || '').match(/wpforms-field-([\w-]+)/g) || []).map((c) => c.replace('wpforms-field-', ''))))
      if (BAD.test(t)) un.push(`field type "${t}"`);
    if ($f.find('.wpforms-recaptcha-container, .g-recaptcha, .h-captcha, .cf-turnstile, .wpforms-field-recaptcha, .wpforms-field-hcaptcha, .wpforms-field-turnstile').length) partial.push('captcha widget removed (replaced by honeypot, optional Turnstile)');
    return { id, un, partial, keepHidden: () => false, skip: '[name^="wpforms[id]"], [name^="wpforms[author]"], [name^="wpforms[post_id]"], [name="wpforms[token]"], [name="wpforms[nonce]"], [name=g-recaptcha-response], [name=cf-turnstile-response]', clean: () => {} };
  },
  elementor($, $f) {
    const id = $f.find('input[name=form_id]').attr('value') || $f.attr('name') || null;
    const un = [], partial = [];
    const OK = new Set(['text', 'email', 'textarea', 'tel', 'select', 'radio', 'checkbox', 'number', 'url', 'date', 'time', 'acceptance', 'html', 'hidden', 'recaptcha', 'recaptcha_v3', 'honeypot', 'password', 'submit']);
    for (const t of new Set($f.find('[class*="elementor-field-type-"]').toArray().flatMap((g) => ($(g).attr('class') || '').match(/elementor-field-type-([\w]+)/g) || []).map((c) => c.replace('elementor-field-type-', '')))) if (!OK.has(t)) un.push(`field type "${t}"`);
    if ($f.find('.elementor-field-type-step, [data-step]').length) un.push('multi-step');
    if ($f.find('.elementor-field-type-recaptcha, .elementor-field-type-recaptcha_v3, .elementor-g-recaptcha, .g-recaptcha').length) partial.push('captcha widget removed (replaced by honeypot, optional Turnstile)');
    return { id, un, partial, keepHidden: () => false, skip: '[name=form_id], [name=post_id], [name=queried_id], [name=referer_title], [name=g-recaptcha-response]', clean: () => {} };
  },
};

/** Analyse one <form> (before hidden inputs are stripped). ctx: { hosts:Set, scriptText:string } */
export function analyzeForm($, $f, ctx) {
  const ign = (reason) => ({ status: 'ignored', reasons: [reason], notes: [], fields: [] });
  const method = ($f.attr('method') || 'get').toLowerCase();
  const action = ($f.attr('action') || '').trim();
  if ($f.find(WOO).length || $f.is(WOO) || $f.closest('.woocommerce').length && /cart|checkout|login|register/.test($f.attr('class') || '')) return ign('WooCommerce form (cart/checkout/account cannot be migrated)');
  if ($f.find('input[type=password]').length) return ign('login / password form');
  if (/wp-login\.php|xmlrpc/.test(action) || (/wp-admin/.test(action) && !/admin-ajax\.php/.test(action))) return ign('WordPress login/admin form'); // admin-ajax.php is the endpoint of many contact forms (Houzez, custom themes), not a login
  if (/^(https?:)?\/\//i.test(action)) {
    let h = ''; try { h = new URL(action, 'https://x.invalid').hostname.replace(/^www\./, ''); } catch { /* keep '' */ }
    if (h && ![...ctx.hosts].some((x) => x.replace(/^www\./, '') === h)) return ign(`posts to another host (${h}), keeps working as is`);
  }
  const plugin = ADAPTED.find(([, test]) => test($f))?.[0];
  if (!plugin) {
    const other = KNOWN_OTHER.find(([, sel]) => $f.is(sel) || $f.closest(sel).length || $f.find(sel).length)?.[0];
    if (other) return { status: 'unsupported', plugin: other, reasons: [`${other}: no adapter yet (a generic conversion could lose its logic)`], notes: [], fields: [] };
    if (method === 'get') return ign('GET form (nothing to submit)');
  }
  // UI widget, not a form: no editable input at all (call/WhatsApp toggles with tel:/wa.me links, buttons, labels). Reported as ignored, not silently dropped.
  if (!plugin && !$f.find('input:not([disabled]):not([type=hidden]):not([type=submit]):not([type=button]), select, textarea').length && ($f.find('a[href]').length || $f.text().trim())) return ign('static widget: no input fields (links/buttons only)');
  // a lone dropdown / checkbox with no submit button is a filter or switcher driven by the theme's script
  if (!plugin && $f.find('select, input[type=checkbox], input[type=radio]').length && !$f.find('[type=submit], [type=image], button:not([type]), textarea, input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=search], input[type=url], input[type=number]').length) return ign('filter or switcher control: no submit button and nothing to type');
  const ad = plugin ? adapters[plugin]($, $f, ctx) : { id: null, un: [], partial: [], keepHidden: () => false, skip: '', clean: () => {} };
  const { fields, honeypots } = extractFields($, $f, { keepHidden: ad.keepHidden, skip: ad.skip });
  const reasons = [...ad.un];
  if ($f.find('input[type=file]').length) reasons.push('file upload');
  for (const f of fields) if (!TEXTLIKE.has(f.type)) reasons.push(`input type "${f.type}"`);
  const real = fields.filter((f) => f.type !== 'hidden');
  if (!real.length) reasons.push('no fields in the crawled HTML (form is rendered by JavaScript or markup is missing)');
  if (reasons.length) return { status: 'unsupported', plugin: plugin || 'generic', reasons: [...new Set(reasons)], notes: [], fields: [] };
  const partial = [...ad.partial];
  const sigSrc = JSON.stringify(fields.map((f) => [f.name, f.type, f.label, f.required, f.options?.map((o) => o.value)]));
  const sig = hash(sigSrc).slice(0, 6);
  const baseId = ad.id ? `${plugin}-${String(ad.id).replace(/[^\w-]/g, '')}` : plugin ? `${plugin}-${sig}` : `form-${sig}`;
  return {
    status: partial.length ? 'partial' : 'converted', plugin: plugin || 'generic', id: `${baseId}${ad.id ? `-${sig}` : ''}`,
    title: ad.title, reasons: partial, notes: plugin === 'gravity' || plugin === 'wpforms' ? ['confirmation message and notification settings are stored in the database, not in the HTML: set them in forms.local.json'] : [],
    fields, honeypot: honeypots[0] || null, honeypots, clean: ad.clean,
  };
}

/** Rewrite a converted form to post to the Worker. Same input → same output on every page (shell dedupe). */
export function applyConversion($, $f, res) {
  $f.attr('action', `${FORM_ENDPOINT}/${res.id}`).attr('method', 'post').attr('data-wp2cf-form-id', res.id).attr('data-wp2cf-form', 'form');
  $f.removeAttr('onsubmit').removeAttr('target').removeAttr('data-wp2cf-ajax');
  res.clean?.($f);
  $f.find(CAPTCHA).remove();
  $f.find('[name=g-recaptcha-response], [name=h-captcha-response], [name=cf-turnstile-response]').remove();
}

/** Collects definitions across pages. Same id+signature = same form (footer/sidebar forms appear on every page). */
export class FormRegistry {
  constructor() { this.forms = {}; this.problems = []; }
  add(res, page) {
    const entry = (id) => this.forms[id] ??= { id, plugin: res.plugin, status: res.status, title: res.title, reasons: res.reasons, notes: res.notes, fields: res.fields, honeypot: res.honeypot, honeypots: res.honeypots, pages: [] };
    if (res.status === 'converted' || res.status === 'partial') { const e = entry(res.id); if (!e.pages.includes(page)) e.pages.push(page); return e; }
    {
      const id = `${res.status}-${hash(`${res.plugin}|${res.reasons.join('|')}`)}`;
      const e = (this.forms[id] ??= { id, plugin: res.plugin, status: res.status, reasons: res.reasons, fields: [], pages: [] });
      if (!e.pages.includes(page)) e.pages.push(page);
    }
    return null;
  }
  toJSON() {
    const forms = Object.values(this.forms).map((f) => ({ ...f, pages: f.pages.sort() })).sort((a, b) => a.id.localeCompare(b.id));
    const counts = forms.reduce((o, f) => ((o[f.status] = (o[f.status] || 0) + 1), o), {});
    return { endpoint: FORM_ENDPOINT, counts, forms };
  }
}

/** Merge the generated definitions (migration/forms.json) with the user's choices (forms.local.json + env) into the
 *  Worker config and a list of problems. Shared by scaffold.mjs (writes the config) and verify.mjs (fails on problems).
 *  forms.local.json: { to, from, confirmation, subject, sinks:[{type:'email'|'webhook'|'telegram',…}], previewSend,
 *                      forms: { <id>: { to, subject, confirmation, sinks } }, acknowledged: { <id>: "reason" } } */
export function resolveFormsConfig({ forms, local = {}, env = {}, siteHost, extraHosts = [] }) {
  const list = (v) => (v == null || v === '' ? [] : [].concat(v).flatMap((x) => String(x).split(/[,;]/)).map((x) => x.trim()).filter(Boolean));
  const to = list(local.to ?? env.WP2CF_FORMS_TO);
  const from = local.from || env.WP2CF_FORMS_FROM || `forms@${siteHost}`;
  const sinksFor = (cfg) => cfg.sinks?.length ? cfg.sinks : list(cfg.to).length ? [{ type: 'email', to: list(cfg.to) }] : null;
  const defaultSinks = sinksFor({ sinks: local.sinks, to: to.join(',') }) || [];
  const convertible = (forms?.forms || []).filter((f) => f.status === 'converted' || f.status === 'partial');
  const out = { siteName: local.siteName, from, confirmation: local.confirmation, allowedHosts: [...new Set([siteHost, `www.${siteHost}`, ...extraHosts].filter(Boolean))], sinks: defaultSinks, forms: {} };
  const problems = { noSink: [], unacknowledged: [], partial: [], ignored: [], badAck: [] };
  for (const f of convertible) {
    const own = local.forms?.[f.id] || {};
    const sinks = sinksFor(own) || defaultSinks;
    if (!sinks.length) problems.noSink.push(f.id);
    out.forms[f.id] = { id: f.id, title: f.title, subject: own.subject || local.subject, confirmation: own.confirmation, honeypot: f.honeypot, honeypots: f.honeypots, sinks: sinksFor(own) || undefined, fields: f.fields };
    if (f.status === 'partial') problems.partial.push({ id: f.id, reasons: f.reasons });
  }
  for (const f of forms?.forms || []) {
    if (f.status === 'unsupported') {
      const reason = local.acknowledged?.[f.id];
      if (!reason) problems.unacknowledged.push({ id: f.id, plugin: f.plugin, reasons: f.reasons, pages: f.pages });
      else if (typeof reason !== 'string' || reason.trim().length < 3) problems.badAck.push(f.id);
    } else if (f.status === 'ignored') problems.ignored.push({ id: f.id, plugin: f.plugin, reasons: f.reasons, pages: f.pages });
  }
  const usesEmail = Object.values(out.forms).some((d) => (d.sinks || defaultSinks).some((s) => s.type === 'email'));
  return { config: out, problems, convertible: convertible.length, usesEmail };
}
