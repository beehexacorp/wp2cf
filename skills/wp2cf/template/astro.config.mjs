// @ts-check
// Migrated from WordPress by wp2cf. Static build → Cloudflare Worker (static assets).
import { defineConfig } from 'astro/config';
import site from './content/_data/site.json' with { type: 'json' };

export default defineConfig({
  site: site.origin,
  output: 'static',
  trailingSlash: 'ignore',
  compressHTML: false, // keep WordPress markup byte-for-byte (inline scripts/pre blocks)
  build: { format: 'directory', concurrency: 4 },
  vite: { build: { assetsInlineLimit: 0 } },
});
