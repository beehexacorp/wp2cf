# Demo video

`wp2cf-demo.mp4` (45 s, 1280x720, captions burned in) shows a real run of wp2cf on the local demo WordPress:
live site, run output, `verify.json`, old/new/diff screenshots, the static copy. The terminal text is the real
log of the run, replayed with typing/line delays; it is not a mock. The deploy step is skipped (`WP2CF_NO_DEPLOY=1`).

Re-record (needs Docker, ffmpeg, the skill's `npm install`ed Playwright):

```bash
cd examples/demo-wordpress && docker compose up -d db wordpress && sleep 30 && ./seed.sh && cd ../..
WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089 2>&1 | tee /tmp/run.log
node docs/demo-video/record.mjs /tmp/run.log
```
