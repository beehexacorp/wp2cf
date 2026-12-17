// A tiny fake WordPress site for crawl tests (no REST API, like a site that blocks /wp-json/).
// Cases from real migrations:
// - variux.com /blogs/: Query Loop block paginates with ?query-9-page=N — pages 2+ were never exported (wp2cf 0.2.0)
// - /?p=12 redirects to the pretty permalink; /about/?page=2 is ignored by WordPress (same page)
// - robots.txt lists only a pages sitemap; /orphan/ is only in wp-sitemap.xml and linked from nowhere
// Usage: import { startMockWp } from './mock-wp.mjs'  or  node tests/mock-wp.mjs --export <workspace> [export args]
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const POSTS = [1, 2, 3, 4, 5]; // 2 per listing page → /blogs/ has 3 pages
const PER = 2;

const page = (title, body, cls = 'page') => `<!doctype html><html lang="en" dir="rtl" class="no-js"><head><title>${title} – Mock</title>
<link rel="stylesheet" href="/wp-content/themes/mock/style.css"></head>
<body class="${cls}" data-theme="dark"><header class="site-header"><nav><ul><li class="menu-item"><a href="/">Home</a></li>
<li class="menu-item"><a href="/blogs/">Blog</a></li><li class="menu-item"><a href="/about/">About</a></li></ul></nav></header>
<main id="main" class="site-main">${body}</main><footer class="site-footer"><p>© Mock</p></footer></body></html>`;

function blogs(n) {
  const posts = POSTS.slice((n - 1) * PER, n * PER);
  const pages = Math.ceil(POSTS.length / PER);
  const link = (k) => (k === 1 ? '/blogs/' : `?query-9-page=${k}`);
  const nav = Array.from({ length: pages }, (_, i) => i + 1)
    .map((k) => (k === n ? `<span aria-current="page">${k}</span>` : `<a class="page-numbers" href="${link(k)}">${k}</a>`)).join(' ');
  return page('Blog', `<h1>Blog</h1><ul class="wp-block-post-template">${posts.map((p) => `<li class="wp-block-post post-${p}"><a href="/post-${p}/">Post ${p}</a></li>`).join('')}</ul>
<nav class="wp-block-query-pagination">${nav}${n < pages ? ` <a class="wp-block-query-pagination-next" href="/blogs/?query-9-page=${n + 1}&amp;utm_source=x">Next</a>` : ''}</nav>`, 'blog page');
}

function route(u) {
  const q = u.searchParams;
  switch (u.pathname) {
    case '/robots.txt': return [200, 'text/plain', `User-agent: *\nDisallow: /wp-admin/\nDisallow: /?s=\nSitemap: ${u.origin}/page-sitemap.xml\n`];
    case '/favicon.ico': return [200, 'image/x-icon', 'icodata'];
    case '/page-sitemap.xml': return [200, 'application/xml', `<?xml version="1.0"?><urlset><url><loc>${u.origin}/about/</loc></url></urlset>`];
    case '/wp-sitemap.xml': return [200, 'application/xml', `<?xml version="1.0"?><urlset><url><loc>${u.origin}/orphan/</loc></url><url><loc>${u.origin}/post-1/</loc></url></urlset>`];
    case '/wp-content/themes/mock/style.css': return [200, 'text/css', 'body{font-family:sans-serif}'];
    case '/':
      if (q.get('p') === '12') return [301, `${u.origin}/hello-world/`];
      return [200, 'text/html', page('Home', `<h1>Home</h1><p><a href="/about/?utm_source=news">About</a> <a href="/about/?page=2">About 2</a> <a href="/?p=12">Hello</a> <a href="/?s=x">search</a></p>`, 'home page')];
    case '/about/': return [200, 'text/html', page('About', '<h1>About</h1><p>About us.</p>')];
    case '/orphan/': return [200, 'text/html', page('Orphan', '<h1>Orphan</h1><p>Only in the sitemap.</p>')];
    case '/hello-world/': return [200, 'text/html', page('Hello world', '<h1>Hello world</h1>', 'single single-post')];
    case '/blogs/': {
      const n = Number(q.get('query-9-page') || 1);
      return n >= 1 && n <= Math.ceil(POSTS.length / PER) ? [200, 'text/html', blogs(n)] : [404, 'text/html', page('Not found', '<h1>404</h1>', 'error404')];
    }
  }
  const m = u.pathname.match(/^\/post-(\d+)\/$/);
  if (m && POSTS.includes(Number(m[1]))) return [200, 'text/html', page(`Post ${m[1]}`, `<h1>Post ${m[1]}</h1><p><a href="/blogs/">Back</a></p>`, 'single single-post')];
  return [404, 'text/html', page('Not found', '<h1>404</h1>', 'error404')];
}

export function startMockWp() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://${req.headers.host}`);
    const [status, type, body] = route(u);
    if (status === 301) { res.writeHead(301, { location: type }); res.end(); return; }
    res.writeHead(status, { 'content-type': `${type}; charset=utf-8` });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

/** survey + export a workspace from the mock site (scripts run as child processes, like run.sh does). */
export async function exportMock(ws, extra = []) {
  const wp = await startMockWp();
  const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '../skills/wp2cf/scripts');
  const run = (f, a) => new Promise((resolve, reject) => execFile('node', [path.join(scripts, f), ...a], { maxBuffer: 1 << 26 },
    (e, out, err) => (e ? reject(Object.assign(e, { stderr: err })) : resolve(out))));
  try {
    await run('survey.mjs', [wp.origin, '--out', ws]);
    return JSON.parse(await run('export.mjs', ['--out', ws, '--concurrency', '2', ...extra]));
  } finally { wp.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--export');
  if (i < 0) { const wp = await startMockWp(); console.log(wp.origin); }
  else console.log(JSON.stringify(await exportMock(path.resolve(process.argv[i + 1]), process.argv.slice(i + 2)), null, 2));
}
