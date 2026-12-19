# Demo video

`wp2cf-demo.mp4` (about 100 s, 1920x1080) is a real screen recording: a Terminal window running wp2cf live on the local demo
WordPress, and a fresh-profile Chrome showing the site before (WordPress) and after (static copy), plus the old/new/diff screenshot.
Nothing is mocked or sped up. The deploy step is skipped (`WP2CF_NO_DEPLOY=1`).

Re-record on macOS (needs Docker, ffmpeg, Google Chrome, Screen Recording permission for your terminal, Automation permission for Terminal;
turn Stage Manager and notifications off first, the recorded region is the whole screen below the menu bar):

```bash
cd examples/demo-wordpress && docker compose up -d db wordpress && sleep 30 && ./seed.sh && cd ../..
bash docs/demo-video/record-screen.sh
```

Files: `record-screen.sh` (launches Chrome + Terminal, records the screen), `live-demo.sh` (the typed steps shown in Terminal),
`chrome-nav.mjs` (drives the demo Chrome over CDP).
