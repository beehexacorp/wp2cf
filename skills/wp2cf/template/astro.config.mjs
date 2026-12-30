// @ts-check
// Migrated from WordPress by wp2cf. Static build → Cloudflare Worker (static assets).
import { defineConfig } from 'astro/config';
import { fileURLToPath } from 'node:url';
import * as pagefind from 'pagefind';
import site from './content/_data/site.json' with { type: 'json' };

export default defineConfig({
  site: site.origin,
  integrations: [{
    name: 'wp2cf-pagefind',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        try {
          const { index, errors } = await pagefind.createIndex({
            excludeSelectors: ['nav', '[role="navigation"]', 'form', '.site-header', 'body > footer', '.site-footer'],
          });
          if (!index) throw new Error(errors.join('\n'));
          const scan = await index.addDirectory({ path: fileURLToPath(dir) });
          if (scan.errors.length) throw new Error(scan.errors.join('\n'));
          const result = await index.writeFiles({ outputPath: fileURLToPath(new URL('pagefind/', dir)) });
          if (result.errors.length) throw new Error(result.errors.join('\n'));
          logger.info(`Pagefind scanned ${scan.page_count} pages`);
        } finally {
          await pagefind.close();
        }
      },
    },
  }],
  output: 'static',
  trailingSlash: 'ignore',
  compressHTML: false, // keep WordPress markup byte-for-byte (inline scripts/pre blocks)
  build: { format: 'directory', concurrency: 4 },
  vite: { build: { assetsInlineLimit: 0 } },
});
