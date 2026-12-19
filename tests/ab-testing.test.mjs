// #40: A/B-testing scripts are found in survey and blocked while comparing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abTestHosts, hostBlockedBy } from '../skills/wp2cf/lib/util.mjs';

test('#40 abTestHosts finds known A/B and personalization hosts in script src', () => {
  const html = `<script src="https://cdn-4.convertexperiments.com/v1/js/10047477-1.js?environment=production"></script>
    <script src='//dev.visualwebsiteoptimizer.com/j.php?a=1'></script>
    <script src="https://cdn.optimizely.com/js/123.js"></script>
    <script src="https://www.googletagmanager.com/gtm.js"></script>
    <script src="/wp-content/themes/x/optimizely-notes.js"></script>
    <a href="https://vwo.com/blog">vwo</a>`;
  assert.deepEqual(abTestHosts([html]), ['cdn-4.convertexperiments.com', 'cdn.optimizely.com', 'dev.visualwebsiteoptimizer.com']);
  assert.deepEqual(abTestHosts(['<p>none</p>', '']), []);
  assert.deepEqual(abTestHosts(null), []);
});

test('#40 hostBlockedBy matches a host or its subdomains only', () => {
  const hosts = ['cdn-4.convertexperiments.com', 'dev.visualwebsiteoptimizer.com'];
  assert.equal(hostBlockedBy('https://cdn-4.convertexperiments.com/v1/js/x.js', hosts), true);
  assert.equal(hostBlockedBy('https://a.cdn-4.convertexperiments.com/x', hosts), true);
  assert.equal(hostBlockedBy('https://notcdn-4.convertexperiments.com/x', hosts), false);
  assert.equal(hostBlockedBy('https://example.com/x', hosts), false);
  assert.equal(hostBlockedBy('not a url', hosts), false);
  assert.equal(hostBlockedBy('https://example.com/', []), false);
});
