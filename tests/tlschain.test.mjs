// A server that sends only its leaf certificate (no intermediate) must still be reachable: browsers and curl follow the
// certificate's AIA "CA Issuers" URL, Node does not. lib/tlschain.mjs does it, and must never add a trust anchor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { execFileSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/lib');
let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }

const sh = (cwd, ...a) => execFileSync('openssl', a, { cwd, stdio: 'pipe' });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

test('incomplete chain is repaired through the AIA URL; without AIA it still fails', { skip: !hasOpenssl && 'openssl not installed' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-tls-'));
  // root (trusted via NODE_EXTRA_CA_CERTS) -> intermediate (served over http at the AIA URL) -> leaf (sent alone)
  sh(d, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.pem', '-subj', '/CN=Test Root', '-days', '2');
  fs.writeFileSync(path.join(d, 'ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=keyCertSign,cRLSign\n');
  sh(d, 'req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'int.key', '-out', 'int.csr', '-subj', '/CN=Test Intermediate');
  sh(d, 'x509', '-req', '-in', 'int.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'int.pem', '-days', '2', '-extfile', 'ca.ext');
  sh(d, 'x509', '-in', 'int.pem', '-outform', 'DER', '-out', 'int.der');
  const aiaServer = http.createServer((req, res) => { res.writeHead(200); res.end(fs.readFileSync(path.join(d, 'int.der'))); });
  const aiaPort = await listen(aiaServer);
  const leafExt = (aia) => `subjectAltName=DNS:localhost,IP:127.0.0.1\n${aia ? `authorityInfoAccess=caIssuers;URI:http://127.0.0.1:${aiaPort}/int.der\n` : ''}`;
  const mkLeaf = (name, aia) => {
    fs.writeFileSync(path.join(d, `${name}.ext`), leafExt(aia));
    sh(d, 'req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', '/CN=localhost');
    sh(d, 'x509', '-req', '-in', `${name}.csr`, '-CA', 'int.pem', '-CAkey', 'int.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`);
  };
  mkLeaf('withaia', true); mkLeaf('noaia', false);
  const serve = (name) => new Promise((r) => {
    const s = https.createServer({ key: fs.readFileSync(path.join(d, `${name}.key`)), cert: fs.readFileSync(path.join(d, `${name}.pem`)) }, (q, res) => { res.end('hello'); });
    s.listen(0, '127.0.0.1', () => r({ port: s.address().port, close: () => s.close() }));
  });
  const [good, bad] = [await serve('withaia'), await serve('noaia')];
  const fetchViaUtil = (port) => new Promise((resolve) => execFile('node', ['--input-type=module', '-e',
    `import { getText } from ${JSON.stringify(path.join(lib, 'util.mjs'))}; const r = await getText('https://localhost:${port}/'); console.log(JSON.stringify({ ok: r.ok, text: r.text, error: r.error }));`],
    { env: { ...process.env, NODE_EXTRA_CA_CERTS: path.join(d, 'root.pem') } }, (e, out) => resolve(JSON.parse(out.trim().split('\n').pop()))));
  try {
    const okRes = await fetchViaUtil(good.port);
    assert.equal(okRes.ok, true, okRes.error);
    assert.equal(okRes.text, 'hello');
    const failRes = await fetchViaUtil(bad.port);
    assert.equal(failRes.ok, false, 'no AIA URL: stays an error, verification is never switched off');
    assert.match(failRes.error, /fetch failed/);
  } finally { good.close(); bad.close(); aiaServer.close(); }
});

test('aiaIssuerUrl reads the CA Issuers URL and chainErrorCode matches Node TLS errors', async () => {
  const { aiaIssuerUrl, chainErrorCode } = await import(path.join(lib, 'tlschain.mjs'));
  assert.equal(aiaIssuerUrl({ infoAccess: 'OCSP - URI:http://o.example/\nCA Issuers - URI:http://ca.example/x.der\n' }), 'http://ca.example/x.der');
  assert.equal(aiaIssuerUrl({ infoAccess: 'OCSP - URI:http://o.example/\n' }), null);
  assert.equal(chainErrorCode({ cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } }), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  assert.equal(chainErrorCode({ cause: { code: 'ECONNRESET' } }), undefined);
});
