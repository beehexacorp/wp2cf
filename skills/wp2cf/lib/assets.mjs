// Downloads same-site static assets into public/ at the SAME path, so every old URL keeps working.
// CSS is parsed for url()/@import and fetched recursively; absolute site URLs inside CSS are relativized.
import fs from 'node:fs';
import path from 'node:path';
import { get, log, relativize, sitePath, pool, cssRefs } from './util.mjs';

const ASSET_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|json|map|woff2?|ttf|otf|eot|mp4|m4v|mov|webm|ogg|ogv|mp3|wav|m4a|flac|pdf|docx?|xlsx?|pptx?|zip|rar|7z|csv|txt|xml|gz|webmanifest|lottie|vtt|glb|gltf)$/i;
export const MAX_FILE = 25 * 1024 * 1024; // Workers static assets per-file limit

export class Assets {
  constructor({ origin, hosts, publicDir, concurrency = 8, basePath = '/' }) {
    Object.assign(this, { origin, hosts, publicDir, concurrency, basePath });
    this.seen = new Map(); // path -> status ('ok' | 'missing' | 'too-large' | 'error')
    this.queue = new Set();
  }

  isAsset(p) {
    return !!p && ASSET_EXT.test(p) && !p.startsWith('/wp-admin') && !p.startsWith('/wp-json')
      && (p.startsWith(this.basePath) || /^\/(wp-content|wp-includes)\//.test(p)); // subdirectory installs: stay inside the site
  }

  /** Scan an HTML/CSS/JSON string for same-site asset URLs and queue them. */
  collect(str, base = this.origin) {
    if (!str) return;
    // Drop HTML comments first: a commented-out <script src>/<link> must not be queued as a (missing) asset.
    const s = str.replace(/<!--[\s\S]*?-->/g, '').replace(/\\\//g, '/');
    // Terminate URLs on ASCII whitespace only — \s also matches U+202F/U+00A0, which cut valid upload filenames
    // (e.g. macOS screenshots "… at 5.30.58<U+202F>PM.png").
    const re = /(?:https?:)?\/\/[^ \t\n\r\f\v"'()<>,]+|(?<=["'( \t\n\r\f\v,=])\/(?!\/)[^ \t\n\r\f\v"'()<>,]+/g;
    for (const m of s.matchAll(re)) {
      let u = m[0].replace(/&amp;/g, '&').replace(/[.;]+$/, '');
      const p = sitePath(u, base, this.hosts);
      if (this.isAsset(p) && !this.seen.has(p)) this.queue.add(p);
    }
  }

  async flush() {
    while (this.queue.size) {
      const batch = [...this.queue];
      this.queue.clear();
      await pool(batch, this.concurrency, (p) => this.fetchOne(p));
    }
  }

  async fetchOne(p) {
    if (this.seen.has(p)) return;
    this.seen.set(p, 'pending');
    const dest = path.join(this.publicDir, p);
    if (fs.existsSync(dest) && !p.endsWith('.css')) { this.seen.set(p, 'ok'); return; }
    const url = new URL(encodeURI(p), this.origin).href;
    try {
      const res = await get(url, { tries: 3 });
      if (!res.ok) { this.seen.set(p, `missing:${res.status}`); return; }
      if (Number(res.headers.get('content-length') || 0) > MAX_FILE) {
        res.body?.cancel(); this.seen.set(p, 'too-large'); log('too large (>25MB), left on origin:', p); return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE) { this.seen.set(p, 'too-large'); log('too large (>25MB), left on origin:', p); return; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (p.endsWith('.css')) {
        const css = buf.toString('utf8');
        this.collectCss(css, url);
        fs.writeFileSync(dest, relativize(css, this.hosts));
      } else {
        fs.writeFileSync(dest, buf);
      }
      this.seen.set(p, 'ok');
    } catch (e) {
      this.seen.set(p, 'error');
      log('asset error', p, e.message);
    }
  }

  collectCss(css, base) {
    for (const u of cssRefs(css)) {
      const p = sitePath(u, base, this.hosts);
      if (this.isAsset(p) && !this.seen.has(p)) this.queue.add(p);
    }
  }

  summary() {
    const s = {};
    for (const v of this.seen.values()) { const k = v.split(':')[0]; s[k] = (s[k] || 0) + 1; }
    return s;
  }
  problems() {
    return [...this.seen].filter(([, v]) => v !== 'ok').map(([p, v]) => ({ path: p, status: v }));
  }
}
