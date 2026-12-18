# Demo video script (60-90 seconds)

Goal: a viewer with a WordPress site understands in 90 seconds what wp2cf does and that they can try it safely.
Record the screen and terminal only; no face needed. Use the demo site from `examples/demo-wordpress/` unless you own a real site
(never a third party's site).

| Time | Show | Say (plain, no hype) |
|---|---|---|
| 0:00-0:08 | Browser on the demo WordPress homepage | "This is a normal WordPress site. I want it static on Cloudflare, with every URL unchanged." |
| 0:08-0:20 | Agent prompt: `/wp2cf http://127.0.0.1:8089` | "I give my AI agent the public URL. No admin login, no database dump." |
| 0:20-0:45 | Terminal output scrolling: survey, export, build | "It surveys the site, exports every page and asset, and builds a static Astro site." |
| 0:45-1:00 | `migration/verify.json`: coverage 100, brokenInternal 0 | "Then it checks that every old URL still works." |
| 1:00-1:15 | `migration/compare/` image: old, new, diff | "And compares screenshots, so differences are visible, not guessed." |
| 1:15-1:25 | Preview URL in the browser (noindex) | "It deploys a private preview. Going live waits for the owner's OK." |
| 1:25-1:30 | README on GitHub, install lines | "Open source, MIT. Link below. Known limits are listed in the README." |

Rules:
- Show real output only (no mock terminals).
- State the limits once: forms, search and comments need replacements.
- Do not name or show any customer site.
- Captions in English. Upload to the YouTube channel @hexasync and link it from the README, under the before/after image.
- Recording tip: run the demo once beforehand so npm and Chromium are already installed, then record the second run.
