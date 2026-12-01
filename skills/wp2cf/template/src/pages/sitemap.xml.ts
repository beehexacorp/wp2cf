import { items, site, isNoindex } from '../lib/site';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
export function GET() {
  const urls = items
    .filter((i) => !isNoindex(i) && i.kind !== '404' && !i.queryOf && !/\/page\/\d+\/?$/.test(i.permalink))
    .map((i) => `<url><loc>${esc(new URL(encodeURI(i.permalink), site.origin).href)}</loc>${i.modified || i.date ? `<lastmod>${(i.modified || i.date)!.slice(0, 10)}</lastmod>` : ''}</url>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`, { headers: { 'content-type': 'application/xml' } });
}
