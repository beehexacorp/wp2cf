// #51: run.sh's final summary must not embed a POSIX path inside `node -e require('...')` (fails on Windows Git Bash).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const summary = path.join(root, 'skills/wp2cf/scripts/summary.mjs');
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-sum-'));
fs.mkdirSync(path.join(ws, 'migration/compare'), { recursive: true });
const put = (f, v) => fs.writeFileSync(path.join(ws, 'migration', f), typeof v === 'string' ? v : JSON.stringify(v));
put('survey.json', { origin: 'https://x.com', isWordPress: true, risks: ['r1'] });
put('export.json', { sample: { targets: ['/'] }, pages: 3 });
put('verify.json', { coverage: 100, missingOld: [], brokenInternal: 0, assetsLeftOnOrigin: ['a'], pagesWithForms: 1 });
put('compare/report.json', [{ viewport: 'desktop', path: '/', diffPct: 1.5 }, { viewport: 'mobile', path: '/', diffPct: 0.5, heightMismatch: 12 }, { old: 'blocked: HTTP 403', new: 'ok', path: '/b' }]);
put('scaffold.json', { previewUrl: '' });
put('deploy.log', 'Deployed https://wp2cf-x.me.workers.dev trigger\n');

test('#51 summary reads every migration/*.json from --out', () => {
  const s = JSON.parse(execFileSync('node', [summary, '--out', ws], { env: { ...process.env, PREVIEW: 'https://p.workers.dev' } }).toString());
  assert.equal(s.workspace, ws);
  assert.equal(s.mode, 'sample (3 pages)');
  assert.equal(s.preview, 'https://p.workers.dev');
  assert.equal(s.coverage, 100);
  assert.equal(s.origin, 'https://x.com');
  assert.deepEqual(s.risks, ['r1']);
  assert.equal(s.assetsLeftOnOrigin, 1);
  assert.equal(s.visual.avgDiffPct, 1);
  assert.equal(s.visual.heightMismatches, 1);
  assert.equal(s.visual.blocked, 1);
  assert.deepEqual(s.visual.worst, ['desktop / 1.5%', 'mobile / 0.5% Δ12px']);
});

test('#51 summary degrades to empty values when files are missing', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-sum-'));
  const s = JSON.parse(execFileSync('node', [summary, '--out', empty]).toString());
  assert.equal(s.mode, 'full'); assert.equal(s.visual, 'skipped'); assert.equal(s.preview, null);
});

test('#51 --preview-url prefers scaffold.previewUrl, else the workers.dev URL in deploy.log', () => {
  assert.equal(execFileSync('node', [summary, '--out', ws, '--preview-url']).toString().trim(), 'https://wp2cf-x.me.workers.dev');
  put('scaffold.json', { previewUrl: 'https://given.workers.dev' });
  assert.equal(execFileSync('node', [summary, '--out', ws, '--preview-url']).toString().trim(), 'https://given.workers.dev');
});

test('#51 run.sh no longer interpolates $WS into node -e require()', () => {
  const sh = fs.readFileSync(path.join(root, 'skills/wp2cf/scripts/run.sh'), 'utf8');
  assert.ok(!/require\(['"]\$WS/.test(sh) && !/readFileSync\(['"]\$WS/.test(sh));
});
