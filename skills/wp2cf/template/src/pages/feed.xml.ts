import { posts, site } from '../lib/site';
const esc = (s = '') => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function GET() {
  const entries = posts.slice(0, 20).map((p) => {
    const link = new URL(encodeURI(p.permalink), site.origin).href;
    // WordPress feeds identify items by the post id; keeping it stops feed readers / RSS-to-email from re-sending every post
    const guid = p.id ? `<guid isPermaLink="false">${site.origin}${site.basePath}?p=${p.id}</guid>` : `<guid>${link}</guid>`;
    return `<item><title>${esc(p.title)}</title><link>${link}</link>${guid}<pubDate>${new Date(p.date!).toUTCString()}</pubDate><description>${esc(p.excerpt)}</description></item>`;
  });
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${esc(site.name)}</title><link>${site.origin}${site.basePath}</link><description>${esc(site.description)}</description>\n${entries.join('\n')}\n</channel></rss>\n`, { headers: { 'content-type': 'application/rss+xml' } });
}
