// NitroPack rewrites the page (CDN urls, lazy media, deferred styles, delayed scripts hidden behind <template> markers);
// denitro() must hand the export the plain WordPress page back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denitro } from '../skills/wp2cf/lib/util.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const CDN = 'https://cdn-abc.nitrocdn.com/KEY123/assets';
const page = `<html><head><meta name="generator" content="NitroPack">
<script nitro-exclude>NPRL.registerScript("${CDN}/static/optimized/rev-d0a02f7/www.x.com/wp-includes/js/jquery/nitro-min-${'a'.repeat(32)}.jquery.js", "jquery-core-js", "${b64({ attributes: { id: 'jquery-core-js' }, canonicalLink: 'https://www.x.com/wp-includes/js/jquery/jquery.js?ver=3.7.1' })}");NPRL.registerInlineScript("my-extra", "${b64({})}")</script>
<script id="nprl">window.NPRL={}</script>
<script>var NPSH=NitroScrollHelper;</script>
<style>.nitro-cover{visibility:hidden!important;}</style>
<template data-nitro-marker-id="my-extra"></template><template data-nitro-marker-id="jquery-core-js"></template>
<script nitro-delay-ms="0" id="my-extra" type="nitropack/inlinescript" class="nitropack-inline-script">var cfg=1;</script>
<noscript id="nitro-deferred-styles"><style onload="NPRL.onLoadStyle(this)">a{color:red}</style></noscript>
<script type="application/ld+json">{"nitro-lazy":1}</script>
</head><body><img class="wp-image nitro-lazy" nitro-lazy-src="${CDN}/images/optimized/rev-882cf2a/www.x.com/wp-content/uploads/a.png" nitro-lazy-srcset="${CDN}/images/optimized/rev-882cf2a/www.x.com/wp-content/uploads/a.png 400w" nitro-lazy-empty="" id="X-1" data-nitro-empty-id="X-1" src="data:image/svg+xml;base64,AA"></body></html>`;

test('denitro restores origin urls, lazy images, deferred styles and delayed scripts', () => {
  const out = denitro(page);
  assert.ok(!/nitrocdn|NPRL|nitro-cover|NitroScrollHelper|nitro-lazy|data-nitro|nitro-exclude/.test(out.replace(/<script type="application\/ld\+json">[^<]*<\/script>/, '')), out);
  // image: real src/srcset on the origin, placeholder gone
  assert.match(out, /<img[^>]*\ssrc="https:\/\/www\.x\.com\/wp-content\/uploads\/a\.png"/);
  assert.match(out, /srcset="https:\/\/www\.x\.com\/wp-content\/uploads\/a\.png 400w"/);
  assert.ok(!out.includes('data:image/svg'));
  // external script comes back at its marker, from its canonical (origin) url, before the inline script that follows it
  const ext = out.indexOf('<script src="https://www.x.com/wp-includes/js/jquery/jquery.js?ver=3.7.1" id="jquery-core-js">');
  assert.ok(ext > 0);
  // inline script moves to its marker, as a plain script
  const inl = out.indexOf('<script id="my-extra">var cfg=1;</script>');
  assert.ok(inl > 0 && inl < ext);
  // deferred style unwrapped, loader handlers removed
  assert.match(out, /<style>a\{color:red\}<\/style>/);
  assert.ok(!/<noscript/.test(out));
  // unrelated JSON-LD is untouched
  assert.match(out, /<script type="application\/ld\+json">\{"nitro-lazy":1\}<\/script>/);
});

test('minified CDN-only copies map back to the origin file name', () => {
  const out = denitro(`<link rel="stylesheet" href="${CDN}/static/optimized/rev-1/www.x.com/wp-content/themes/t/nitro-min-${'b'.repeat(32)}.style.css"><i nitro-lazy-bg="1">`);
  assert.match(out, /href="https:\/\/www\.x\.com\/wp-content\/themes\/t\/style\.css"/);
});

test('pages without NitroPack are returned unchanged', () => {
  const h = '<html><body><img data-lazy-src="a.png"></body></html>';
  assert.equal(denitro(h), h);
});

test('Elementor 4 chunks (__elementorLoadChunk, unhashed names) are queued next to frontend.js', async () => {
  const { Assets } = await import('../skills/wp2cf/lib/assets.mjs');
  const a = new Assets({ origin: 'https://x.com', hosts: new Set(['x.com']), publicDir: '/tmp/none', basePath: '/' });
  const js = 'function chunkUrl(n){return assetsUrl+"js/chunks/"+n+".js"+v}__elementorLoadChunk("lightbox-lightbox").then(f);x(()=>__elementorLoadChunk("background-video"))';
  a.collectChunks(js, '/wp-content/plugins/elementor/assets/js/frontend.js');
  assert.ok(a.queue.has('/wp-content/plugins/elementor/assets/js/chunks/lightbox-lightbox.js'));
  assert.ok(a.queue.has('/wp-content/plugins/elementor/assets/js/chunks/background-video.js'));
});
