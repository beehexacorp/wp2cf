// Loads the migrated WordPress content: content/pages/**/*.html (frontmatter + main HTML),
// theme shells (header/sidebar/footer around <main>) and shared head/foot fragments (CSS/JS).
import { parse } from 'yaml';
import shellsJson from '../../content/_data/shells.json';
import fragmentsJson from '../../content/_data/fragments.json';
import siteJson from '../../content/_data/site.json';
import taxonomiesJson from '../../content/_data/taxonomies.json';

export interface Item {
  permalink: string; kind: string; title: string; id?: number; date?: string; modified?: string;
  author?: string; categories?: string[]; tags?: string[]; excerpt?: string; featuredImage?: string;
  lang?: string; bodyClass?: string; htmlAttrs?: Record<string, string>; bodyAttrs?: Record<string, string>; shell?: string; head?: string[]; foot?: string[]; seo?: string;
  forms?: string[]; queryOf?: string; queryAliases?: Record<string, string>; body: string; file: string;
}

export const site = siteJson as { name: string; description: string; origin: string; lang: string; basePath: string };
export const shells = shellsJson as Record<string, { before: string; after: string; sample: string; parts?: string[]; main?: number }>;
export const fragments = fragmentsJson as Record<string, string>;
export const taxonomies = taxonomiesJson;

const files = import.meta.glob('../../content/pages/**/*.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

function load(file: string, raw: string): Item {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const fm = m ? (parse(m[1]) ?? {}) : {};
  const body = m ? raw.slice(m[0].length) : raw;
  return { ...fm, body, file };
}

export const items: Item[] = Object.entries(files).map(([f, raw]) => load(f, raw));
export const isNoindex = (it: Item) => /<meta[^>]+name=["']robots["'][^>]+noindex/i.test(it.seo || '');
export const posts = items.filter((i) => i.kind === 'post' && i.date).sort((a, b) => (b.date! > a.date! ? 1 : -1));

/** Most used shell — for pages that have none (404, new pages). */
export const defaultShell = (() => {
  const n: Record<string, number> = {};
  for (const i of items) if (i.shell && shells[i.shell]) n[i.shell] = (n[i.shell] || 0) + 1;
  const id = Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0];
  return id ? shells[id] : { before: '', after: '', sample: '' };
})();

/** Re-add WordPress "current menu item" state for this page (stripped so shells dedupe). */
export function markCurrent(html: string, permalink: string): string {
  const esc = permalink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html.replace(
    new RegExp(`(<li[^>]*class=")([^"]*)("[^>]*>\\s*<a[^>]*href="${esc}")`, 'g'),
    (_, a, cls, b) => `${a}${cls} current-menu-item current_page_item${b.replace(/<a/, '<a aria-current="page"')}`,
  );
}

export const frag = (ids?: string[]) => (ids || []).map((id) => fragments[id] ?? '').join('\n');
