// Behind a proxy (HTTPS_PROXY / HTTP_PROXY set), Node's fetch ignored it and every run failed with "fetch failed" (#12).
// scripts/node-env.sh (sourced by run.sh and deploy.sh) sets NODE_USE_ENV_PROXY=1. This runs survey.mjs with it
// against tests/mock-wp.mjs through a local forward proxy and checks that the requests went through the proxy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockWp } from './mock-wp.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');

function startProxy() {
  const seen = [];
  const server = http.createServer((req, res) => { res.writeHead(405); res.end(); });
  server.on('connect', (req, client, head) => { // Node's proxy agent tunnels every request with CONNECT, http included
    seen.push(req.url);
    const [host, port] = req.url.split(':');
    const up = net.connect(Number(port), host, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(client); client.pipe(up); });
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() })));
}

const bash = (cmd, env) => new Promise((resolve) => execFile('bash', ['-c', cmd], { env, maxBuffer: 1 << 24 },
  (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr })));

test('node-env.sh makes the scripts use HTTP(S)_PROXY', async () => {
  const wp = await startMockWp();
  const proxy = await startProxy();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-proxy-'));
  const env = { ...process.env, HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, NO_PROXY: '', no_proxy: '' };
  delete env.http_proxy; delete env.https_proxy; delete env.NODE_USE_ENV_PROXY;
  try {
    const r = await bash(`. "${scripts}/node-env.sh" && echo "USE=$NODE_USE_ENV_PROXY" && node "${scripts}/survey.mjs" "${wp.origin}/" --out "${ws}"`, env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /USE=1/);
    assert.doesNotMatch(r.stderr, /EnvHttpProxyAgent is experimental/);
    assert.ok(proxy.seen.includes(new URL(wp.origin).host), `requests went through the proxy (saw: ${proxy.seen.join(', ')})`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ws, 'migration/survey.json'), 'utf8')).origin, wp.origin);
  } finally { wp.close(); proxy.close(); }
});

test('node-env.sh leaves Node alone when no proxy is set', async () => {
  const env = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NODE_USE_ENV_PROXY']) delete env[k];
  const r = await bash(`set -u; . "${scripts}/node-env.sh" && echo "USE=\${NODE_USE_ENV_PROXY:-}" && echo "OPT=$NODE_OPTIONS"`, env);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^USE=$/m);
  assert.match(r.stdout, /--dns-result-order=ipv4first/);
});
