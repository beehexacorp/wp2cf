#!/usr/bin/env node
// Final run.sh output, read through path.join() so it works with Windows paths (Git Bash passes POSIX paths that native
// Node cannot require(), #51). usage: summary.mjs --out <ws> [--preview-url]   (PREVIEW env = deployed preview URL)
import fs from 'node:fs';
import path from 'node:path';
import { args, readJSON } from '../lib/util.mjs';

const a = args();
const root = path.resolve(a.out);
const r = (f) => readJSON(path.join(root, 'migration', f), {});

if (a['preview-url']) {
  let log = '';
  try { log = fs.readFileSync(path.join(root, 'migration/deploy.log'), 'utf8'); } catch {}
  console.log(r('scaffold.json').previewUrl || (log.match(/https:\/\/[^\s]+workers\.dev/) || [''])[0]);
  process.exit(0);
}

const s = r('survey.json'), e = r('export.json'), v = r('verify.json'), c = r('compare/report.json');
const d = Array.isArray(c) ? c.filter((x) => x.diffPct != null) : [];
console.log(JSON.stringify({
  workspace: root, mode: e.sample ? 'sample (3 pages)' : 'full', preview: process.env.PREVIEW || null,
  origin: s.origin, isWordPress: s.isWordPress, risks: s.risks, export: e, coverage: v.coverage,
  missingOld: (v.missingOld || []).length, brokenInternal: v.brokenInternal, assetsLeftOnOrigin: (v.assetsLeftOnOrigin || []).length, pagesWithForms: v.pagesWithForms, forms: v.forms,
  visual: d.length ? {
    avgDiffPct: +(d.reduce((t, x) => t + x.diffPct, 0) / d.length).toFixed(2),
    heightMismatches: d.filter((x) => x.heightMismatch).length,
    blocked: (Array.isArray(c) ? c : []).filter((x) => /^blocked/.test(x.old) || /^blocked/.test(x.new)).length,
    worst: d.slice(0, 5).map((x) => x.viewport + ' ' + x.path + ' ' + x.diffPct + '%' + (x.heightMismatch ? ' Δ' + x.heightMismatch + 'px' : '')),
  } : 'skipped',
}, null, 2));
