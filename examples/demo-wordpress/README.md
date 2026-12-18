# Demo WordPress: try wp2cf on a site you can throw away

A local WordPress (default block theme, 12 posts, 4 pages, 3 categories) that exists only on your machine. Use it to see wp2cf
work end to end before pointing it at a real site. Needs Docker.

```bash
cd examples/demo-wordpress
docker compose up -d db wordpress && sleep 30   # WordPress on http://127.0.0.1:8089
./seed.sh                                       # install + sample content

# in your agent:  /wp2cf http://127.0.0.1:8089
# or without an agent:
cd ../..
WP2CF_NO_DEPLOY=1 bash skills/wp2cf/scripts/run.sh http://127.0.0.1:8089

docker compose -f examples/demo-wordpress/docker-compose.yml down -v   # clean up
```

The result is written to `wp2cf-sites/127.0.0.1/`: the static site, `migration/verify.json` (URL coverage) and
`migration/compare/*.png` (old, new and diff side by side). `WP2CF_NO_DEPLOY=1` keeps everything local.

The passwords in `seed.sh` are throw-away demo values and the container listens on 127.0.0.1 only. Do not expose it.
