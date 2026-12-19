// Navigate the first tab of the demo Chrome (started with --remote-debugging-port=9333) to a URL.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(import.meta.url)(path.join(root, 'skills/wp2cf/node_modules/playwright'));
const [url, scroll] = process.argv.slice(2);
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const page = browser.contexts()[0].pages()[0];
await page.goto(url, { waitUntil: 'load' });
await page.bringToFront();
if (scroll) { await page.mouse.move(300, 400); await page.mouse.wheel(0, Number(scroll)); }
await browser.close(); // disconnects only; Chrome keeps running
