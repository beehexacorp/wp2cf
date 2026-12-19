# Sourced by run.sh and deploy.sh: Node settings shared by every wp2cf script.
# Not a standalone script; works with `set -u`.
export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"  # avoids hangs on hosts with broken IPv6
# Behind an HTTP(S) proxy: Node's built-in fetch ignores HTTPS_PROXY / HTTP_PROXY unless NODE_USE_ENV_PROXY=1
# (Node >= 22.21), so every request failed with "fetch failed" while curl and npm worked (#12).
if [ -n "${HTTPS_PROXY:-}${https_proxy:-}${HTTP_PROXY:-}${http_proxy:-}" ] && [ -z "${NODE_USE_ENV_PROXY:-}" ]; then
  export NODE_USE_ENV_PROXY=1
  export NODE_OPTIONS="$NODE_OPTIONS --disable-warning=UNDICI-EHPA"  # "EnvHttpProxyAgent is experimental", once per script
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=21)?0:1)' \
    || echo "[wp2cf] warning: a proxy is set but Node $(node -v) ignores it; use Node 22.21+ or the site fetches will fail" >&2
fi

# A port the OS says is free (run.sh used 8800 + RANDOM % 100, which collides with another workspace's wrangler, #42).
wp2cf_free_port() { node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"; }
# Wait for OUR wrangler (pid) to log "Ready on"; fail at once if it died. Anything answering on the port is not enough (#42).
# usage: wp2cf_wait_ready <port> <pid> <log> [seconds]
wp2cf_wait_ready() {
  local pid=$2 log=$3 n=${4:-60} i
  for i in $(seq 1 "$n"); do
    kill -0 "$pid" 2>/dev/null || return 1
    grep -q 'Ready on' "$log" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}
