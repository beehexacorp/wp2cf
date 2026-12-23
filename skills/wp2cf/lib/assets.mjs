// Downloads same-site static assets into public/ at the SAME path, so every old URL keeps working.
// CSS is parsed for url()/@import and fetched recursively; absolute site URLs inside CSS are relativized.
import fs from 'node:fs';
import path from 'node:path';
import { get, log, relativize, sitePath, pool, hash, cssRefs } from './util.mjs';

const ASSET_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|json|map|woff2?|ttf|otf|eot|mp4|m4v|mov|webm|ogg|ogv|mp3|wav|m4a|flac|pdf|docx?|xlsx?|pptx?|zip|rar|7z|csv|txt|xml|gz|webmanifest|lottie|vtt|glb|gltf)$/i;
export const MAX_FILE = 25 * 1024 * 1024; // Workers static assets per-file limit

export class Assets {
  constructor({ origin, hosts, publicDir, concurrency = 8, basePath = '/' }) {
    Object.assign(this, { origin, hosts, publicDir, concurrency, basePath });
    this.seen = new Map(); // path -> status ('ok' | 'missing[:code|:redirect-loop]' | 'too-large' | 'error')
    this.queue = new Set();
    this.sources = new Map(); // static path -> URL to download it from, when they differ (concatenated files)
  }

  /** Jetpack / Page Optimize concatenation (#5): <link href="/_static/??/a.css,/b.css?m=1"> or "/_static/??-eJz…".
   *  The files to join are in the query string, which a static host drops, so the page loses all that CSS/JS.
   *  Each such URL is downloaded once under a static name (/_static/wp2cf-<hash>.css|js) and the tag points there.
   *  Works on the raw HTML string, so tags inside <noscript> are rewritten too. */
  rewriteConcat(html, pageUrl = this.origin) {
    if (!html.includes('??')) return html;
    return html.replace(/<(link|script)\b[^>]*>/gi, (tag, name) => tag.replace(
      /(\s(?:href|src)=)(["'])([^"']*?\/_static\/\?\?[^"']*)\2/i, (m, attr, q, val) => {
        let u;
        try { u = new URL(val.replace(/&amp;/g, '&'), pageUrl); } catch { return m; }
        if (!/^https?:$/.test(u.protocol) || !this.hosts.has(u.hostname)) return m;
        const js = name.toLowerCase() === 'script' || /\bas=["']?script\b|\brel=["']?modulepreload\b/i.test(tag);
        let dir; try { dir = decodeURI(u.pathname); } catch { return m; }
        const p = `${dir}wp2cf-${hash(u.pathname + u.search)}.${js ? 'js' : 'css'}`;
        this.sources.set(p, u.href);
        if (!this.seen.has(p)) this.queue.add(p);
        return `${attr}${q}${p}${q}`;
      }));
  }

  isAsset(p) {
    return !!p && ASSET_EXT.test(p) && !p.startsWith('/wp-admin') && !p.startsWith('/wp-json')
      && (p.startsWith(this.basePath) || /^\/(wp-content|wp-includes)\//.test(p)); // subdirectory installs: stay inside the site
  }

  /** Scan an HTML/CSS/JSON string for same-site asset URLs and queue them. */
  collect(str, base = this.origin) {
    if (!str) return;
    // Drop HTML comments first: a commented-out <script src>/<link> must not be queued as a (missing) asset.
    // JSON inside an HTML attribute (Elementor data-settings, galleries, sliders) has its quotes as &quot; / &#34; / &#039;:
    // decode them, otherwise the URL runs on to "….jpeg&quot;}" and is rejected as a non-asset.
    const s = str.replace(/<!--[\s\S]*?-->/g, '').replace(/&(?:quot|apos|#0*34|#0*39|#x0*22|#x0*27);/gi, '"').replace(/\\\//g, '/');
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
    if (fs.existsSync(dest) && !p.endsWith('.css')) {
      if (p.endsWith('.js')) this.collectChunks(fs.readFileSync(dest, 'utf8'), p); // reruns (--no-crawl) must find the chunks too
      this.seen.set(p, 'ok'); return;
    }
    const url = this.sources.get(p) || new URL(encodeURI(p), this.origin).href;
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
        if (p.endsWith('.js')) this.collectChunks(buf.toString('utf8'), p);
      }
      this.seen.set(p, 'ok');
    } catch (e) {
      if (e.redirectLoop) { this.seen.set(p, 'missing:redirect-loop'); return; } // origin answers 301 → same URL for a missing file
      this.seen.set(p, 'error');
      log('asset error', p, e.message);
    }
  }

  /** Webpack runtimes (Elementor / Elementor Pro: webpack.runtime.min.js, webpack-pro.runtime.min.js) load their chunks
   *  at run time from a name table inside the file ("<name>.<20 hex>.bundle.min.js"). No HTML or CSS mentions them, so they were
   *  never downloaded: the handlers (background slideshow, nav menu, carousel, …) then 404 on the new site and never run.
   *  Chunks sit in the runtime's own directory. */
  collectChunks(js, p) {
    const dir = path.posix.dirname(p);
    // Elementor 4: frontend.js loads handlers with __elementorLoadChunk("<name>") from <assets>/js/chunks/<name>[.min].js (no hash)
    if (js.includes('__elementorLoadChunk')) {
      const suffix = js.match(/js\/chunks\/["']\s*\+\s*\w+\s*\+\s*["']([^"']*)["']/)?.[1] ?? '.js';
      for (const m of js.matchAll(/__elementorLoadChunk\(\s*["']([\w-]+)["']\s*\)/g)) {
        const q = path.posix.join(dir, 'chunks', m[1] + suffix);
        if (this.isAsset(q) && !this.seen.has(q)) this.queue.add(q);
      }
    }
    if (!js.includes('__webpack_require__')) return; // skips the (large) ordinary scripts
    for (const m of js.matchAll(/["']((?:[\w-]+\/)*(?:[\w-]+\.)?[0-9a-f]{16,32}\.(?:bundle\.)?(?:min\.)?js)["']/g)) {
      const q = path.posix.join(dir, m[1]);
      if (this.isAsset(q) && !this.seen.has(q)) this.queue.add(q);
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
