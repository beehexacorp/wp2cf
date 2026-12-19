// #42 run.sh picks a free port and checks its own wrangler; #20 --no-crawl keeps sample mode; #39 WP Rocket beacon dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isSampleRun, shouldDropScript } from '../skills/wp2cf/lib/util.mjs';

const run = promisify(execFile);
const envSh = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts/node-env.sh');
const sh = (code) => run('bash', ['-c', `. "${envSh}"; ${code}`]).then((r) => r.stdout.trim(), (e) => { e.out = e.stdout.trim(); throw e; });

test('#42 wp2cf_free_port returns a port nothing listens on, from the OS', async () => {
  const busy = net.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  const used = busy.address().port;
  const ports = new Set();
  for (let i = 0; i < 5; i++) { const p = Number(await sh('wp2cf_free_port')); assert.ok(p > 0 && p !== used); ports.add(p); }
  busy.close();
  assert.ok(ports.size >= 1);
});

test('#42 wp2cf_wait_ready fails fast when wrangler died, even if the port answers', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-wr-')), 'dev.log');
  fs.writeFileSync(log, 'Error: Address already in use\n');
  const t0 = Date.now();
  await assert.rejects(sh(`bash -c 'exit 1' & P=$!; wait $P 2>/dev/null; wp2cf_wait_ready 59999 $P "${log}" 20`));
  assert.ok(Date.now() - t0 < 5000);
});

test('#42 wp2cf_wait_ready succeeds once its own process logs "Ready on"', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-wr-')), 'dev.log');
  const child = spawn('bash', ['-c', `sleep 1; echo "Ready on http://127.0.0.1:1234" >> "${log}"; sleep 20`], { stdio: 'ignore' });
  try { await sh(`wp2cf_wait_ready 1234 ${child.pid} "${log}" 15`); } finally { child.kill(); }
});

test('#20 --no-crawl on a sample workspace stays in sample mode', () => {
  assert.equal(isSampleRun({ sample: true }, null), true);
  assert.equal(isSampleRun({ 'no-crawl': true }, { sample: { targets: ['/'] } }), true);
  assert.equal(isSampleRun({ 'no-crawl': true }, { pages: {} }), false);
  assert.equal(isSampleRun({ 'no-crawl': true }, null), false);
  assert.equal(isSampleRun({}, { sample: { targets: ['/'] } }), false, 'a normal run is never forced into sample mode by an old crawl.json');
});

test('#39 WP Rocket beacon script and its inline data are dropped', () => {
  assert.equal(shouldDropScript({ src: 'https://x.com/wp-content/plugins/wp-rocket/assets/js/wpr-beacon.min.js' }), true);
  assert.equal(shouldDropScript({ id: '', code: 'var rocket_beacon_data = {"ajax_url":"/wp-admin/admin-ajax.php","nonce":"abc","url":"https://x.com/"};' }), true);
  assert.equal(shouldDropScript({ id: 'theme-js-extra', code: 'var themeData = {};' }), false);
});
