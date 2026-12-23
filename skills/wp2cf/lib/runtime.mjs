// Files a page only asks for while it runs (webpack/Elementor chunks, ES module imports, lazy consent scripts): their URLs are
// put together by JavaScript, so scanning HTML/CSS cannot find them. Open sample pages of the old site in a real browser, scroll,
// and queue every same-site asset they request.
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { log, sitePath } from './util.mjs';

const require = createRequire(import.meta.url);
const loadChromium = () => {
  try { return require('playwright').chromium; }
  catch { try { return require(path.join(execSync('npm root -g').toString().trim(), 'playwright')).chromium; } catch { return null; } }
};
const VIEWPORTS = [{ width: 1366, height: 900 }, { width: 390, height: 844 }];

/** Returns { pages, found } or { skipped: reason }. The caller still has to assets.flush(). */
export async function captureRuntimeAssets({ assets, urls, settle = 4000 }) {
  const chromium = loadChromium();
  if (!chromium) return { skipped: 'Playwright is not installed' };
  let browser;
  try { browser = await chromium.launch(); } catch (e) { return { skipped: e.message.split('\n')[0] }; }
  const found = new Set();
  let pages = 0;
  try {
    for (const url of urls) {
      let loaded = false;
      for (const viewport of VIEWPORTS) {
        // service workers would make requests the route below cannot see
        const page = await browser.newPage({ viewport, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
        await page.route('**/*', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort())); // only look: never submit anything
        page.on('request', (req) => {
          const u = req.url();
          if (req.method() !== 'GET' || req.resourceType() === 'document' || u.includes('??')) return;
          const p = sitePath(u, assets.origin, assets.hosts);
          if (assets.isAsset(p) && !assets.seen.has(p)) { found.add(p); assets.queue.add(p); }
        });
        try {
          await page.goto(url, { waitUntil: 'load', timeout: 60000 });
          loaded = true;
          // wheel events also start the scripts that delay-JS plugins hold until the visitor does something
          await page.mouse.move(100, 100);
          const height = await page.evaluate(() => document.documentElement.scrollHeight);
          for (let y = 0; y < Math.min(height, 20000); y += viewport.height) {
            await page.mouse.wheel(0, viewport.height);
            await page.waitForTimeout(150);
          }
          await page.waitForTimeout(settle);
        } catch (e) {
          log('runtime assets:', url, e.message.split('\n')[0]);
        } finally {
          await page.close();
        }
      }
      if (loaded) pages++;
    }
  } finally {
    await browser.close();
  }
  return { pages, found: found.size };
}
