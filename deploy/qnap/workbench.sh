#!/bin/sh
set -eu
umask 077

root=${1:?Specify the persistent Loom runtime directory}
test -x /usr/bin/flock
test -r "$root/secrets/admin.token"
test -r "$root/secrets/tool-config.json"
mkdir -p "$root/data" "$root/logs"

exec 9>"$root/workbench.lock"
/usr/bin/flock -n 9 || exit 0
printf '%s\n' "$$" > "$root/workbench.pid"
exec >>"$root/logs/workbench.log" 2>&1

export LOOM_ADMIN_TOKEN="${LOOM_ADMIN_TOKEN:-${NASHUB_ADMIN_TOKEN:-$(cat "$root/secrets/admin.token")}}"
export LOOM_TOOL_CONFIG_FILE="${LOOM_TOOL_CONFIG_FILE:-${NASHUB_TOOL_CONFIG_FILE:-$root/secrets/tool-config.json}}"
export LOOM_DATA_DIR="${LOOM_DATA_DIR:-${NASHUB_DATA_DIR:-$root/data}}"
export LOOM_HOST="${LOOM_HOST:-${NASHUB_HOST:-0.0.0.0}}"
export LOOM_PORT="${LOOM_PORT:-${NASHUB_PORT:-3090}}"
if [ -r "$root/secrets/edge-ingress.secret" ] && [ -r "$root/secrets/edge-ingress.host" ]; then
  export LOOM_EDGE_SECRET_FILE="${LOOM_EDGE_SECRET_FILE:-$root/secrets/edge-ingress.secret}"
  export LOOM_EDGE_PUBLIC_HOST="${LOOM_EDGE_PUBLIC_HOST:-$(cat "$root/secrets/edge-ingress.host")}"
fi
if [ -r "$root/secrets/github.token" ]; then
  export LOOM_GITHUB_TOKEN_FILE="${LOOM_GITHUB_TOKEN_FILE:-${NASHUB_GITHUB_TOKEN_FILE:-$root/secrets/github.token}}"
fi
if [ -r "$root/secrets/github-deploy.key" ] && [ -r "$root/secrets/github-known-hosts" ] &&
   [ -r "$root/secrets/github-repository" ]; then
  export LOOM_GITHUB_SSH_KEY_FILE="${LOOM_GITHUB_SSH_KEY_FILE:-${NASHUB_GITHUB_SSH_KEY_FILE:-$root/secrets/github-deploy.key}}"
  export LOOM_GITHUB_SSH_KNOWN_HOSTS="${LOOM_GITHUB_SSH_KNOWN_HOSTS:-${NASHUB_GITHUB_SSH_KNOWN_HOSTS:-$root/secrets/github-known-hosts}}"
  export LOOM_GITHUB_SSH_REPOSITORY="${LOOM_GITHUB_SSH_REPOSITORY:-${NASHUB_GITHUB_SSH_REPOSITORY:-$(cat "$root/secrets/github-repository")}}"
fi
export NO_PROXY="${NO_PROXY:+$NO_PROXY,}nas-docker-agent,debian-runtime,127.0.0.1,localhost"
export no_proxy="$NO_PROXY"
child=
tunnel=
stop() {
  trap - TERM INT
  if [ -n "$tunnel" ]; then
    kill -TERM "$tunnel" 2>/dev/null || true
    wait "$tunnel" 2>/dev/null || true
  fi
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  rm -f "$root/workbench.pid"
  exit 0
}
trap stop TERM INT

if [ -x "$root/cloud-tunnel.sh" ]; then
  /bin/sh "$root/cloud-tunnel.sh" "$root" 9>&- &
  tunnel=$!
fi

while :; do
  if [ -r "$root/current/control-plane/dist/index.js" ]; then
    (
      cd "$root/current"
      exec node --disable-warning=ExperimentalWarning control-plane/dist/index.js
    ) &
    child=$!
    if wait "$child"; then status=0; else status=$?; fi
    child=
    printf '%s Workbench exited (%s). Restarting shortly.\n' "$(date -u +%FT%TZ)" "$status"
  else
    printf '%s Workbench release is unavailable. Retrying shortly.\n' "$(date -u +%FT%TZ)"
  fi
  sleep 3 &
  child=$!
  wait "$child" || true
  child=
done
