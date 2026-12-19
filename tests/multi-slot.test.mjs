// #49: when the part of a template that differs between pages is spread over the page wrapper (twentynineteen puts the
// featured image + title inside header#masthead), the shell must stay shared: several content slots instead of one
// content root = #page that swallows the header, menu and footer into every page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMock } from './mock-wp.mjs';
import { splitSlots, lcaPath, SLOT_MARK } from '../skills/wp2cf/lib/util.mjs';

const st = (s, n = 0) => ({ s, n });
test('#49 splitSlots: one slot per branch under the wrapper, null when nothing can be split', () => {
  const page = [st('div#page.site')];
  const paths = [
    [...page, st('header#masthead.site-header'), st('div#0.site-featured-image')],
    [...page, st('header#masthead.site-header'), st('div#0.site-featured-image'), st('h1#.entry-title')],
    [...page, st('div#content.site-content'), st('div#primary.content-area'), st('main#main.site-main')],
  ];
  const slots = splitSlots(paths, 1);
  assert.deepEqual(slots, [paths[0].slice(0, 3), paths[2]]);
  assert.deepEqual(lcaPath(paths), page);
  assert.equal(splitSlots([[...page]], 1), null, 'a difference at the wrapper itself cannot be split');
  assert.deepEqual(splitSlots([paths[2]], 1), [paths[2]]);
});

test('#49 twentynineteen-like posts share ONE shell that keeps header, menu and footer; other templates are untouched', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2cf-slots-'));
  await exportMock(ws, [], { t19: true });
  const shells = JSON.parse(fs.readFileSync(path.join(ws, 'content/_data/shells.json'), 'utf8'));
  const posts = [1, 2, 3].map((n) => fs.readFileSync(path.join(ws, `content/pages/t19-post-${n}.html`), 'utf8'));
  const ids = posts.map((p) => p.match(/^shell: "?([\w-]+)"?/m)?.[1]);
  assert.ok(ids[0] && ids.every((i) => i === ids[0]), `one shared shell, got ${ids}`);
  const sh = shells[ids[0]];
  assert.ok(sh.parts && sh.parts.length === 3, `2 slots → 3 parts, got ${sh.parts?.length}`);
  const chrome = sh.parts.join('');
  assert.match(chrome, /id="colophon"/); assert.match(chrome, /main-navigation/); assert.match(chrome, /skip-link/);
  assert.doesNotMatch(chrome, /Unique body text|T19 post|By author/, 'page-specific text lives in the slots');
  for (const [i, p] of posts.entries()) {
    const body = p.split(/^---\n[\s\S]*?\n---\n/m)[1];
    const slots = body.split(SLOT_MARK);
    assert.equal(slots.length, 2);
    assert.match(slots[0], new RegExp(`T19 post ${i + 1}`)); assert.match(slots[0], new RegExp(`By author ${i + 1}`));
    assert.match(slots[1], new RegExp(`Unique body text number ${i + 1}`));
    assert.doesNotMatch(body, /colophon|main-navigation/);
  }
  // normal templates keep the single-slot format (before/after, no parts)
  const others = Object.entries(shells).filter(([id]) => id !== ids[0]);
  assert.ok(others.length > 0 && others.every(([, s]) => !s.parts && typeof s.before === 'string'));
});
