// #19 #89 #94: files that only a running page asks for (webpack/Elementor chunks, relative ES module imports) are fetched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');
let hasBrowser = false;
try {
  const { chromium } = createRequire(path.join(scripts, 'x.mjs'))('playwright');
  hasBrowser = fs.existsSync(chromium.executablePath());
} catch {}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const runNode = (f, a) => new Promise((resolve, reject) =>
  execFile('node', [path.join(scripts, f), ...a], (e, out, err) => (e ? reject(Object.assign(e, { stdout: out, stderr: err })) : resolve(out))));

test('runtime-assets fetches files requested only by running pages, including nested module imports', { skip: !hasBrowser && 'playwright/chromium not installed' }, async () => {
  const dir = '/wp-content/plugins/x/js';
  const live = {
    [`${dir}/consent.min.js`]: 'import "./dep.min.js"; document.body.dataset.consent = "1";',
    [`${dir}/dep.min.js`]: 'document.body.dataset.dep = "1";',
  };
  const asked = [];
  const origin = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const body = live[req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': body ? 'text/javascript' : 'text/html' });
    res.end(body || 'no');
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${origin.address().port}`;

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-runtime-'));
  write(path.join(ws, 'migration/survey.json'), JSON.stringify({ origin: url, hosts: ['127.0.0.1'] }));
  write(path.join(ws, 'migration/index.json'), JSON.stringify([{ kind: 'page', permalink: '/about/' }]));
  write(path.join(ws, 'content/_data/site.json'), JSON.stringify({ basePath: '/' }));
  write(path.join(ws, 'dist/index.html'), '<!doctype html><body>home</body>');
  write(path.join(ws, 'dist/about/index.html'), `<!doctype html><body><script type="module" src="${dir}/main.js"></script></body>`);
  const main = `import("./consent.min.js"); import("./gone.min.js").catch(() => {}); fetch("/wp-admin/admin-ajax.php", { method: "POST" });`;
  write(path.join(ws, `dist${dir}/main.js`), main);

  try {
    await runNode('runtime-assets.mjs', ['--out', ws]);
  } finally { origin.close(); }

  for (const root of ['public', 'dist']) {
    for (const f of ['consent.min.js', 'dep.min.js']) assert.ok(fs.existsSync(path.join(ws, root, dir, f)), `${root}: ${f}`);
  }
  const report = JSON.parse(fs.readFileSync(path.join(ws, 'migration/runtime-assets.json'), 'utf8'));
  assert.deepEqual(report.fetched.sort(), [`${dir}/consent.min.js`, `${dir}/dep.min.js`]);
  assert.deepEqual(report.missing, [`${dir}/gone.min.js`]);
  assert.ok(asked.every((a) => a.startsWith('GET ')), `only GET reaches the origin: ${asked}`);
});
